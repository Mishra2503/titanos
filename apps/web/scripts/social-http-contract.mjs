import assert from "node:assert/strict";
import {randomBytes} from "node:crypto";
import {spawn,spawnSync} from "node:child_process";
import {once} from "node:events";
import {createServer} from "node:net";
import {createServer as createHttpServer} from "node:http";
import {mkdtemp,rm,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {setTimeout as sleep} from "node:timers/promises";
import pg from "pg";

const addr=new URL(process.env.DATABASE_URL??"");
assert.ok(["127.0.0.1","localhost"].includes(addr.hostname),"Use only a local PostgreSQL server.");
const admin=new pg.Client({connectionString:addr.href});
const name="titan_social_http_"+randomBytes(8).toString("hex");
const socket=createServer();
socket.listen(0,"127.0.0.1");
await once(socket,"listening");
const port=socket.address().port;
await new Promise((resolve,reject)=>socket.close(e=>e?reject(e):resolve()));
let created=false, app, stopped, logs="";
let aiRequests=0;
const ai=createHttpServer((req,res)=>{
  if (req.method!=="POST"||req.url!=="/chat/completions") {res.writeHead(404).end();return;}
  aiRequests++;
  req.resume();
  res.writeHead(200,{"Content-Type":"application/json"}).end(JSON.stringify({
    model:"local-fixture",choices:[{message:{content:JSON.stringify({title:"Generated local fixture",body:"Say one useful thing.",caption:"A generated caption."})}}],
  }));
});
ai.listen(0,"127.0.0.1");
await once(ai,"listening");
const temp=await mkdtemp(join(tmpdir(),"titanos-http-"));
const rosterPath=join(temp,"roster.json");
const picture=Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/G8sAAAAASUVORK5CYII=","base64");
await writeFile(rosterPath,JSON.stringify([
  {kind:"youtube",label:"Selected YouTube",profileUrl:"https://www.youtube.com/@fixture",externalId:"UC1234567890123456789012"},
  {kind:"facebook_profile",label:"Selected Facebook profile",profileUrl:"https://www.facebook.com/fixture",externalId:"1234567890"},
]));
await admin.connect();
try {
  await admin.query('CREATE DATABASE "'+name+'"');
  created=true;
  addr.pathname="/"+name;
  const origin="http://127.0.0.1:"+port;
  const env={...process.env,DATABASE_URL:addr.href,DIRECT_URL:addr.href,NEXT_PUBLIC_APP_URL:origin,SOCIAL_PUBLIC_ORIGIN:origin,NODE_ENV:"production",
    TITANOS_SOCIAL_VERIFY_BUILD:"1",SOCIAL_PUBLISH_ENABLED:"true",NEXT_PUBLIC_SOCIAL_PUBLISH_ENABLED:"true",
    ENABLE_PUBLISHER:"false",ENABLE_EXTERNAL_SCHEDULER:"false",ENABLE_VIDEO_ANALYZER:"false",
    SOCIAL_X_API_ENABLED:"false",SOCIAL_AI_DRAFTS_ENABLED:"true",S3_ENDPOINT:"",
    AI_PROVIDER:"openai",OPENAI_API_KEY:"fixture-only",OPENAI_BASE_URL:"http://127.0.0.1:"+ai.address().port,
    SOCIAL_BOOTSTRAP_ROSTER_FILE:rosterPath,SOCIAL_LOCAL_MEDIA_DIR:join(temp,"media")};
  const migration=spawnSync(process.execPath,["node_modules/prisma/build/index.js","migrate","deploy"],{env,encoding:"utf8"});
  assert.equal(migration.status,0,migration.stderr);
  app=spawn(process.execPath,["node_modules/next/dist/bin/next","start","--hostname","127.0.0.1","--port",String(port)],{env,stdio:["ignore","pipe","pipe"]});
  stopped=once(app,"exit");
  for(const stream of [app.stdout,app.stderr]) stream.on("data",chunk=>{logs=(logs+chunk.toString()).slice(-5000);});
  const until=Date.now()+90_000;
  let health;
  while(Date.now()<until){
    if(app.exitCode!==null) throw new Error("Next failed to start: "+logs);
    try {health=await fetch(origin+"/api/healthz",{signal:AbortSignal.timeout(3000)});if(health.ok)break;}catch{}
    await sleep(750);
  }
  assert.ok(health?.ok,"App did not become healthy: "+logs);
  let cookie="";
  const api=(path,method="GET",data,requestOrigin=origin)=>fetch(origin+path,{method,redirect:"manual",signal:AbortSignal.timeout(30000),
    headers:{"Content-Type":"application/json",origin:requestOrigin,...(cookie?{cookie}:{})},
    body:data===undefined?undefined:JSON.stringify(data)});
  assert.equal((await api("/api/social")).status,401);
  const registration=await api("/api/auth/register","POST",{email:"social-fixture@example.invalid",password:randomBytes(24).toString("hex"),workspace_name:"Disposable social contract"});
  assert.equal(registration.status,201,await registration.clone().text());
  cookie=registration.headers.getSetCookie().map(v=>v.split(";")[0]).join("; ");
  assert.ok(cookie.includes("titan.access="));
  assert.equal((await api("/publishing")).status,200);
  let panel=await (await api("/api/social")).json();
  assert.deepEqual(panel.roster.map(t=>t.label),["Selected YouTube","Selected Facebook profile"]);
  assert.equal(panel.roster[0].connected,null);
  assert.equal(panel.destinations.length,1);
  assert.equal(panel.profileUrl,"https://www.facebook.com/fixture");
  assert.equal(panel.aiEnabled,true);
  assert.equal((await api("/api/social","POST",{action:"personal"},"https://not-titanos.invalid")).status,403);
  const added=await api("/api/social","POST",{action:"personal"});
  assert.equal(added.status,201,await added.clone().text());
  const {id}=await added.json();
  const generated=await api("/api/social/draft","POST",{action:"generate",brief:"One practical tip."});
  assert.equal(generated.status,201,await generated.clone().text());
  assert.equal((await generated.json()).title,"Generated local fixture");
  assert.equal(aiRequests,1);
  const draft=await api("/api/social/draft","POST",{action:"save",title:"Social fixture",script:"Start with one idea.",caption:"A test caption."});
  assert.equal(draft.status,201,await draft.clone().text());
  const started=await api("/api/social/upload","POST",{action:"start",filename:"fixture.png",size:picture.length});
  assert.equal(started.status,200,await started.clone().text());
  const ticket=await started.json();
  const put=(uploadTicket)=>fetch(origin+ticket.url,{method:"PUT",headers:{
    cookie,origin,"Content-Type":ticket.type,"X-Titan-Upload-Ticket":uploadTicket,
  },body:picture});
  assert.equal((await put("invalid")).status,400);
  assert.equal((await put(ticket.ticket)).status,204);
  assert.equal((await put(ticket.ticket)).status,400);
  const complete=await api("/api/social/upload","POST",{action:"complete",ticket:ticket.ticket});
  assert.equal(complete.status,201,await complete.clone().text());
  const media=await complete.json();
  assert.equal((await (await api("/api/social/upload","POST",{action:"complete",ticket:ticket.ticket})).json()).id,media.id);
  const download=await api("/api/social/media/"+media.id);
  assert.equal(download.status,200);
  assert.deepEqual(Buffer.from(await download.arrayBuffer()),picture);
  assert.equal((await fetch(origin+"/api/social/media/"+media.id)).status,401);
  const approval={action:"approve",confirmed:true,requestKey:randomBytes(16).toString("hex"),title:"Social fixture",
    script:"Start with one idea.",mediaId:media.id,targets:[{id,caption:"A test caption."}]};
  const a=await api("/api/social","POST",approval);
  assert.equal(a.status,201,await a.clone().text());
  const first=(await a.json()).posts[0].id;
  const repeat=await api("/api/social","POST",approval);
  assert.equal((await repeat.json()).posts[0].id,first);
  assert.equal((await api("/api/social","PATCH",{action:"confirm-personal",id:first,url:"https://www.facebook.com/reel/123"})).status,200);
  const r=await api("/api/social");
  panel=await r.json();
  const {posts,scripts}=panel;
  assert.equal(posts.length,1);
  assert.equal(posts[0].status,"confirmed");
  assert.equal(posts[0].metricsStatus,"unsupported");
  assert.equal(posts[0].mediaAssetId,media.id);
  assert.equal(scripts[0].title,"Social fixture");
  assert.equal(panel.media[0].id,media.id);
  const {workspace_id:workspaceId,id:userId}=await registration.json();
  const reporting=new pg.Client({connectionString:addr.href});
  await reporting.connect();
  try {
    await reporting.query(`insert into social_destination
      (id,workspace_id,provider,kind,external_id,label,metrics,metrics_status,metrics_at)
      values ($1,$2,'youtube','youtube','UC1234567890123456789012','Selected YouTube',$3,'available',now())`,
    ["reporting-fixture",workspaceId,JSON.stringify([{name:"Subscribers",value:101,unit:"count"}])]);
    await reporting.query(`insert into social_publication
      (id,workspace_id,destination_id,request_key,content,status,run_at,approved_by,updated_at,metrics,metrics_status)
      values ($1,$2,$3,$4,$5,'published',now(),$6,now(),$7,'available')`,
    ["post-fixture",workspaceId,"reporting-fixture","fixture-reporting","{}",userId,JSON.stringify([{name:"Views",value:42,unit:"count"}])]);
  } finally {await reporting.end();}
  panel=await (await api("/api/social")).json();
  assert.equal(panel.destinations.find(d=>d.kind==="youtube").metrics[0].value,101);
  assert.equal(panel.posts.find(post=>post.id==="post-fixture").metrics[0].value,42);
  console.log("Production HTTP contracts passed: selected accounts, scripts and mocked AI, private uploads, posting approval, manual Facebook and visible reporting data.");
} finally {
  if(app?.exitCode===null) {
    app.kill();
    await stopped;
  }
  if(created) await admin.query('DROP DATABASE "'+name+'" WITH (FORCE)');
  await admin.end();
  await new Promise(resolve=>ai.close(resolve));
  await rm(temp,{recursive:true,force:true});
}
