import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {randomBytes} from "node:crypto";
import {spawnSync} from "node:child_process";
import pg from "pg";

const require=createRequire(import.meta.url);
const url=new URL(process.env.DATABASE_URL??"");
assert.ok(["127.0.0.1","localhost"].includes(url.hostname),"This suite only runs against a local PostgreSQL server.");
const source=new pg.Client({connectionString:url.href});
const suffix=randomBytes(8).toString("hex");
const name="titan_social_test_"+suffix;
let created=false, db;
await source.connect();
try {
  await source.query('CREATE DATABASE "'+name+'"');
  created=true;
  url.pathname="/"+name;
  Object.assign(process.env,{DATABASE_URL:url.href,DIRECT_URL:url.href,SOCIAL_PUBLISH_ENABLED:"true",SOCIAL_X_API_ENABLED:"true",
    TITANOS_DEDICATED_DB_POOL:"1"});
  const migration=spawnSync(process.execPath,["node_modules/prisma/build/index.js","migrate","deploy"],{env:process.env,stdio:"pipe"});
  assert.equal(migration.status,0,migration.stderr?.toString());
  console.log("All migrations applied to a disposable PostgreSQL database.");
  ({db}=require("../dist-social/lib/server/db.js"));
  const {claimSocial,recoverSocialLeases,socialTick}=require("../dist-social/lib/server/social/worker.js");
  const {encryptSecret}=require("../dist-social/lib/server/crypto.js");
  const {applySocialRoster,parseRoster,selectRosterGrants}=require("../dist-social/lib/server/social/roster.js");
  const workspace=await db.workspace.create({data:{name:"Social contract "+suffix}});
  const destination=await db.socialDestination.create({data:{workspaceId:workspace.id,provider:"linkedin",
    kind:"linkedin_member",externalId:"urn:li:person:fixture",label:"Mock account",credential:encryptSecret(JSON.stringify({access:"fixture"}))}});
  const seed=(key)=>db.socialPublication.create({data:{
    workspaceId:workspace.id,destinationId:destination.id,requestKey:key,content:{title:"Test",caption:"Draft"},
    approvedBy:"fixture",status:"queued",runAt:new Date(Date.now()-1000),
  }});
  const one=await seed("race");
  const claims=await Promise.all([claimSocial(),claimSocial()]);
  assert.equal(claims.filter(Boolean).length,1);
  assert.equal(claims.find(Boolean).id,one.id);
  await db.socialPublication.update({where:{id:one.id},data:{commitStarted:true,leaseUntil:new Date(0)}});
  await recoverSocialLeases(new Date());
  assert.equal((await db.socialPublication.findUnique({where:{id:one.id}})).status,"uncertain");
  assert.equal(await claimSocial(),null);
  const two=await seed("successful");
  let calls=0;
  await socialTick(async input=>{
    assert.match(String(input),/linkedin\.com\/rest\/posts$/);
    calls++;
    return new Response(null,{status:201,headers:{"x-restli-id":"urn:li:share:123"}});
  });
  const stored=await db.socialPublication.findUnique({where:{id:two.id}});
  assert.equal(calls,1);
  assert.equal(stored.status,"published");
  assert.equal(stored.externalId,"urn:li:share:123");
  const three=await seed("unclear");
  await socialTick(async()=>{throw new Error("fixture lost response");});
  assert.equal((await db.socialPublication.findUnique({where:{id:three.id}})).status,"uncertain");
  await socialTick(async()=>{throw new Error("Should not repeat an uncertain publish");});
  assert.equal((await db.socialPublication.findUnique({where:{id:three.id}})).attempts,1);
  const roster=parseRoster([
    {kind:"youtube",label:"Selected channel",profileUrl:"https://www.youtube.com/@fixture",externalId:"UC1234567890123456789012"},
    {kind:"linkedin_member",label:"Expected Member",profileUrl:"https://www.linkedin.com/in/fixture"},
    {kind:"linkedin_page",label:"Selected organization",profileUrl:"https://www.linkedin.com/company/fixture/",externalId:"urn:li:organization:1234"},
    {kind:"facebook_profile",label:"Selected profile",profileUrl:"https://www.facebook.com/fixture",externalId:"555"},
    {kind:"facebook_page",label:"Selected Page",profileUrl:"https://www.facebook.com/profile.php?id=777",externalId:"666",alternateIds:["777"]},
    {kind:"x",label:"@fixture",profileUrl:"https://x.com/fixture"},
  ]);
  const grant=(kind,id,label)=>({kind,id,label,credentials:{access:"fixture"}});
  assert.deepEqual(selectRosterGrants(roster,[grant("linkedin_member","urn:li:person:new","Expected Member")]),[]);
  assert.deepEqual(selectRosterGrants(roster,[
    grant("linkedin_member","urn:li:person:new","Expected Member"),grant("linkedin_page","urn:li:organization:1234","Page"),
    grant("linkedin_page","urn:li:organization:5678","Excluded Page"),grant("youtube","UC9999999999999999999999","Excluded channel"),
    grant("facebook_page","777","Provider Page"),grant("facebook_page","888","Excluded Page"),grant("x","999","@Fixture"),
  ]).map(match=>match.grant.id),["urn:li:person:new","urn:li:organization:1234","777","999"]);
  const legacy=await db.socialDestination.create({data:{workspaceId:workspace.id,provider:"facebook",
    kind:"facebook_profile",externalId:"manual",label:"Legacy manual profile"}});
  await db.$transaction(tx=>applySocialRoster(tx,workspace.id,roster));
  const removed=await db.socialDestination.findUnique({where:{id:destination.id}});
  assert.ok(removed.disabledAt);
  assert.equal(removed.credential,null);
  assert.equal((await db.socialDestination.findUnique({where:{id:legacy.id}})).externalId,"555");
  assert.equal((await db.socialPublication.findUnique({where:{id:two.id}})).externalId,"urn:li:share:123");
  const channel=await db.socialDestination.create({data:{workspaceId:workspace.id,provider:"youtube",
    kind:"youtube",externalId:roster[0].externalId,label:roster[0].label,credential:encryptSecret(JSON.stringify({access:"fixture"})),
    metricsDueAt:new Date(0)}});
  await socialTick(async input=>{
    assert.match(String(input),/youtube\/v3\/channels\?/);
    return Response.json({items:[{id:channel.externalId,statistics:{subscriberCount:"101",hiddenSubscriberCount:false}}]});
  });
  const metrics=await db.socialDestination.findUnique({where:{id:channel.id}});
  assert.equal(metrics.metricsStatus,"available");
  assert.deepEqual(metrics.metrics,[{name:"Subscribers",value:101,unit:"count"}]);
  const importedWorkspace=await db.workspace.create({data:{name:"Railway roster import"}});
  const imported=spawnSync(process.execPath,["dist-social/scripts/apply-social-roster.js",importedWorkspace.id,"--env"],{
    env:{...process.env,TITANOS_SOCIAL_ROSTER_JSON:JSON.stringify(roster)},encoding:"utf8",
  });
  assert.equal(imported.status,0,imported.stderr);
  assert.equal(imported.stdout.trim(),`Saved ${roster.length} selected social destinations for the workspace.`);
  const importedProfile=await db.socialDestination.findFirst({where:{workspaceId:importedWorkspace.id,kind:"facebook_profile"}});
  assert.equal(importedProfile.externalId,"555");
  assert.deepEqual((await db.workspace.findUnique({where:{id:importedWorkspace.id}})).socialRoster,roster);
  console.log("PostgreSQL contracts passed: worker leasing, no duplicate retry, account allowlist, history retention, insights and private roster import.");
} finally {
  if(db) await db.$disconnect();
  if(created) await source.query('DROP DATABASE "'+name+'" WITH (FORCE)');
  await source.end();
}
