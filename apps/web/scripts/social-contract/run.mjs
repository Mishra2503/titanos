import assert from "node:assert/strict";
import { createRequire } from "node:module";
import ts from "typescript";
import fs from "node:fs";

const require = createRequire(import.meta.url);
require.extensions[".ts"] = (mod, filename) => {
  mod._compile(ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, filename);
};
const { validateTarget, publicationFailure, manualLink, parseSchedule, selectedAsset } =
  require("../../lib/server/social/contract.ts");

const media = { type: "video/mp4", size: 2048 };
assert.doesNotThrow(() => validateTarget("youtube", { title: "Episode", caption: "Summary", media, visibility: "unlisted", madeForKids: false }));
assert.throws(() => validateTarget("youtube", { title: "Episode", caption: "", media, visibility: "public" }), /audience/i);
assert.throws(() => validateTarget("youtube", { title: "Episode", caption: "", visibility: "public", madeForKids: false }), /video/i);
assert.throws(() => validateTarget("x", { title: "", caption: "x".repeat(281) }), /280/);
assert.throws(() => validateTarget("facebook_profile", { title: "", caption: "A draft", scheduled: true }), /manual/i);
assert.equal(manualLink("https://www.facebook.com/reel/123"), "https://www.facebook.com/reel/123");
assert.throws(() => manualLink("https://facebook.com.example.net/1"), /Facebook/);
assert.throws(() => manualLink("https://user:pass@facebook.com/a"), /Facebook/);
assert.throws(() => parseSchedule("2026-12-08T18:30:00"), /time zone/i);
assert.equal(selectedAsset(undefined,"default-id"),"default-id");
assert.equal(selectedAsset(null,"default-id"),null);
assert.equal(selectedAsset("alternate-id","default-id"),"alternate-id");
assert.throws(()=>selectedAsset("../unsafe","default-id"),/library asset/);
assert.equal(publicationFailure("unknown", true, 1), "uncertain");
assert.equal(publicationFailure("retryable", false, 1), "queued");
assert.equal(publicationFailure("retryable", false, 8), "failed");
assert.equal(publicationFailure("rejected", true, 1), "failed");
console.log("Social contract passed");

const {publish,analytics,verifyPublished}=require("../../lib/server/social/adapters.ts");
const {accountMetrics}=require("../../lib/server/social/account-metrics.ts");
const {authorizationUrl,discover}=require("../../lib/server/social/oauth.ts");
const {uploadUrl}=require("../../lib/server/social/http.ts");
const response=(payload,init)=>new Response(JSON.stringify(payload),init);
assert.throws(()=>uploadUrl("https://notlinkedin.com/a",[".linkedin.com"]),/address/);
process.env.NEXT_PUBLIC_APP_URL="https://test.example.com";
process.env.SOCIAL_YOUTUBE_CLIENT_ID="test";
process.env.SOCIAL_YOUTUBE_CLIENT_SECRET="fixture";
const auth=authorizationUrl("youtube","state","example");
assert.equal(auth.searchParams.get("code_challenge_method"),"S256");
assert.equal(auth.searchParams.get("redirect_uri"),"https://test.example.com/api/social/connect/youtube/callback");
process.env.SOCIAL_PUBLIC_ORIGIN="https://stage.example.com";
assert.equal(authorizationUrl("youtube","state","example").searchParams.get("redirect_uri"),"https://stage.example.com/api/social/connect/youtube/callback");
delete process.env.SOCIAL_PUBLIC_ORIGIN;
await assert.rejects(discover(async()=>response({items:[{id:"one"},{id:"two"}]}),"youtube",{access:"fixture"}),/single/);
async function fakePublish(kind,target,routes,media,checkpoint={}) {
  let commits=0, i=0;
  const fetcher=async(url,init={})=>{
    const route=routes[i++];
    assert.ok(route,"Unexpected request: "+String(url));
    assert.match(String(url),route.pattern);
    if(route.commit!==undefined) assert.equal(commits,route.commit);
    if(route.assert) route.assert(init);
    return route.send();
  };
  const result=await publish({kind,target,fetcher,media,checkpoint,access:"fixture",
    content:{title:"A test post",caption:"Test caption",madeForKids:false,visibility:"unlisted"},
    save:async()=>{},beginCommit:async()=>{commits++;},
  });
  assert.equal(commits,1);assert.equal(i,routes.length);
  return result;
}
const file={type:"video/mp4",size:12,read:async(a,b)=>Buffer.alloc(b-a+1),deliveryUrl:async()=>"https://storage.example.com/media"};
const yt=await fakePublish("youtube","test-channel",[
  {pattern:/channels/,commit:0,send:()=>response({items:[{id:"test-channel"}]})},
  {pattern:/upload\/youtube/,commit:0,assert:init=>assert.equal(JSON.parse(init.body).status.privacyStatus,"unlisted"),
    send:()=>new Response(null,{headers:{Location:"https://www.googleapis.com/upload-session"}})},
  {pattern:/upload-session/,commit:1,assert:init=>assert.equal(init.headers["Content-Range"],"bytes 0-11/12"),
    send:()=>response({id:"video1"})},
],file);
assert.equal(yt.id,"video1");
const li=await fakePublish("linkedin_member","urn:li:person:abc",[
  {pattern:/rest\/posts$/,commit:1,assert:init=>assert.equal(JSON.parse(init.body).author,"urn:li:person:abc"),
    send:()=>new Response(null,{status:201,headers:{"x-restli-id":"urn:li:share:123"}})},
]);
assert.equal(li.id,"urn:li:share:123");
const liVideo=await fakePublish("linkedin_page","urn:li:organization:10",[
  {pattern:/videos\?action=initializeUpload/,commit:0,send:()=>response({value:{
    video:"urn:li:video:asset",uploadToken:"fixture",uploadInstructions:[{firstByte:0,lastByte:11,uploadUrl:"https://www.linkedin.com/dms-uploads/uploadedVideo"}],
  }})},
  {pattern:/dms-uploads/,commit:0,assert:init=>assert.equal(init.headers["Content-Type"],"application/octet-stream"),
    send:()=>new Response(null,{headers:{ETag:'"part-1"'}})},
  {pattern:/videos\?action=finalizeUpload/,commit:0,
    assert:init=>assert.deepEqual(JSON.parse(init.body).finalizeUploadRequest.uploadedPartIds,["part-1"]),
    send:()=>new Response(null,{status:200})},
  {pattern:/videos\/urn%3Ali%3Avideo%3Aasset/,commit:0,send:()=>response({status:"AVAILABLE"})},
  {pattern:/rest\/posts$/,commit:1,send:()=>new Response(null,{status:201,headers:{"x-restli-id":"urn:li:ugcPost:456"}})},
],file);
assert.equal(liVideo.id,"urn:li:ugcPost:456");
process.env.SOCIAL_LINKEDIN_MEMBER_ANALYTICS="true";
const liStats=await analytics(async url=>{
  assert.match(String(url),/entity=\(ugc:urn%3Ali%3AugcPost%3A456\)/);
  return response({elements:[{count:0}]});
},"linkedin_member","fixture",liVideo.id,"urn:li:person:abc",new Date());
assert.equal(liStats.length,4);
delete process.env.SOCIAL_LINKEDIN_MEMBER_ANALYTICS;
const fb=await fakePublish("facebook_page","1234",[
  {pattern:/1234\/video_reels/,commit:0,send:()=>response({video_id:"4567",upload_url:"https://rupload.facebook.com/video-upload"})},
  {pattern:/rupload\.facebook\.com/,commit:0,assert:init=>assert.equal(init.headers.file_url,"https://storage.example.com/media"),
    send:()=>response({success:true})},
  {pattern:/1234\/video_reels/,commit:1,assert:init=>assert.equal(init.body.get("upload_phase"),"finish"),send:()=>response({success:true})},
],file);
assert.equal(fb.id,"4567");
const xp=await fakePublish("x","50",[
  {pattern:/\/2\/tweets$/,commit:1,assert:init=>assert.equal(JSON.parse(init.body).text,"Test caption"),send:()=>response({data:{id:"12345"}})},
]);
assert.equal(xp.id,"12345");
await assert.rejects(verifyPublished(async()=>response({data:{author_id:"4"}}),"x","fixture","50","12345"),/destination/);
assert.equal((await verifyPublished(async()=>response({data:{author_id:"50"}}),"x","fixture","50","12345")).id,"12345");
assert.deepEqual(await analytics(async()=>response({columnHeaders:[{name:"views"}],rows:[[0]]}),"youtube","fixture","video1","test-channel",new Date()),
  [{name:"views",value:0,unit:"count",window:new Date().toISOString().slice(0,10)+" to "+new Date().toISOString().slice(0,10)}]);
assert.deepEqual(await accountMetrics(async()=>response({items:[{id:"test-channel",statistics:{hiddenSubscriberCount:true,subscriberCount:"500",viewCount:"10"}}]}),"youtube","test-channel","fixture"),
  [{name:"Channel views",value:10,unit:"count",window:undefined}]);
console.log("Provider transport and native analytics contracts passed");
