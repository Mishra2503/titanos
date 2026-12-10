import {randomUUID} from "node:crypto";
import {Prisma, type SocialDestination, type SocialPublication} from "@prisma/client";
import {db} from "../db";
import {decryptSecret,encryptSecret} from "../crypto";
import {analytics,publish,type Checkpoint} from "./adapters";
import {accountMetrics} from "./account-metrics";
import {isProvider,publicationFailure,SocialError,type Content,type DestinationKind} from "./contract";
import {refreshOAuth,socialEnabled,type Credentials} from "./oauth";
import {openMedia} from "./storage";
import type { Transport } from "./http";

const MINUTE=60_000;
const leaseTime=3*MINUTE;
const analyticsInterval=6*60*MINUTE;

export async function getCredential(destination:SocialDestination, fetcher:Transport) {
  const provider=destination.provider;
  if (!isProvider(provider) || destination.disabledAt || !destination.credential) {
    throw new SocialError("Reconnect the destination to continue.","reconnect");
  }
  if (destination.kind==="x" && process.env.SOCIAL_X_API_ENABLED!=="true") {
    throw new SocialError("X is paused until its API spending limit is confirmed.","reconnect");
  }
  return db.$transaction(async tx=>{
    await tx.$queryRaw(Prisma.sql(["SELECT pg_advisory_xact_lock(hashtext(", "))::text"],"social-token:"+destination.workspaceId+":"+provider));
    const row=await tx.socialDestination.findUnique({where:{id:destination.id}});
    if (!row?.credential || row.disabledAt) throw new SocialError("Reconnect the destination to continue.","reconnect");
    const before:Credentials=JSON.parse(decryptSecret(row.credential));
    const after=await refreshOAuth(fetcher,provider,before);
    if (after!==before) {
      await tx.socialDestination.updateMany({where:{workspaceId:row.workspaceId,provider,credential:row.credential,disabledAt:null},
        data:{credential:encryptSecret(JSON.stringify(after))}});
    }
    return after;
  },{timeout:65_000,maxWait:5_000});
}

export async function recoverSocialLeases(now:Date) {
  await db.socialPublication.updateMany({where:{status:"running",leaseUntil:{lt:now},commitStarted:true},data:{
    status:"uncertain",error:"An earlier publish may have reached the platform. Check the destination before posting again.",lease:null,leaseUntil:null,
  }});
  await db.socialPublication.updateMany({where:{status:"running",leaseUntil:{lt:now},commitStarted:false,attempts:{lt:6}},data:{
    status:"queued",lease:null,leaseUntil:null,
  }});
  await db.socialPublication.updateMany({where:{status:"running",leaseUntil:{lt:now},commitStarted:false,attempts:{gte:6}},data:{
    status:"failed",error:"The worker stopped repeatedly before publication. Review the post before retrying.",lease:null,leaseUntil:null,
  }});
}

export async function claimSocial(now=new Date()) {
  const lease=randomUUID();
  const until=new Date(+now+leaseTime);
  const results=await db.$queryRaw<{id:string}[]>(Prisma.sql([
    "WITH job AS (SELECT id FROM social_publication WHERE status = 'queued' AND run_at <= ",
    " ORDER BY run_at, created_at, id FOR UPDATE SKIP LOCKED LIMIT 1) UPDATE social_publication p SET status = 'running', attempts = attempts + 1, lease = ",
    ", lease_until = ", ", updated_at = ", " FROM job WHERE p.id = job.id RETURNING p.id",
  ],now,lease,until,now));
  if (!results[0]) return null;
  return db.socialPublication.findFirst({where:{id:results[0].id,lease},include:{destination:true,media:true}});
}

type Job=NonNullable<Awaited<ReturnType<typeof claimSocial>>>;

async function runJob(job:Job,fetcher:Transport) {
  const where={id:job.id,lease:job.lease,status:"running"};
  let committed=false;
  const update=async(data:Prisma.SocialPublicationUpdateManyMutationInput)=>{
    if (!(await db.socialPublication.updateMany({where,data})).count) {
      throw new SocialError("Another worker now owns this job.", "unknown");
    }
  };
  const heartbeat=setInterval(()=> {
    void db.socialPublication.updateMany({where,data:{leaseUntil:new Date(Date.now()+leaseTime)}}).catch(()=>undefined);
  },30_000);
  heartbeat.unref();
  try {
    if (job.destination.workspaceId!==job.workspaceId ||
      (job.hasMedia && (!job.media || job.media.workspaceId!==job.workspaceId))) {
      throw new SocialError("The approved media or destination is no longer available.");
    }
    const token=await getCredential(job.destination,fetcher);
    const content=job.content as Content;
    const media=job.media ? await openMedia(job.media,content.mediaTag) : undefined;
    const checkpoint:Checkpoint=job.checkpoint ? JSON.parse(decryptSecret(job.checkpoint)) : {};
    const result=await publish({fetcher,kind:job.destination.kind as DestinationKind,target:job.destination.externalId,
      access:token.access,content,media,checkpoint,
      save:async value=>{ await update({checkpoint:encryptSecret(JSON.stringify(value)),leaseUntil:new Date(Date.now()+leaseTime)}); },
      beginCommit:async()=>{
        const destination=await db.socialDestination.findFirst({where:{id:job.destinationId,workspaceId:job.workspaceId,disabledAt:null}});
        if (!destination?.credential) throw new SocialError("The destination was disconnected.","reconnect");
        await update({commitStarted:true,leaseUntil:new Date(Date.now()+leaseTime)});
        committed=true;
      },
    });
    await update({
      status:"published",externalId:result.id,publicUrl:result.url,error:null,
      publishedAt:new Date(),checkpoint:null,lease:null,leaseUntil:null,metricsDueAt:new Date(Date.now()+15*MINUTE),
    });
  } catch(e) {
    const err=e instanceof SocialError ? e : new SocialError("The job stopped unexpectedly.", "unknown");
    const current=await db.socialPublication.findFirst({where,select:{commitStarted:true}});
    if (!current) return;
    const status=publicationFailure(err.kind,committed||current.commitStarted,job.attempts);
    const error=status==="uncertain" ? "The provider may have received this post. Check the destination before posting again." : err.message;
    await db.socialPublication.updateMany({where,data:{status,error,lease:null,leaseUntil:null,
      ...(status==="queued" ? {runAt:new Date(Date.now()+Math.min(30_000*2**job.attempts,15*MINUTE))} : {}),
    }});
  } finally { clearInterval(heartbeat); }
}

async function claimMetrics(now:Date) {
  const rows=await db.$queryRaw<{id:string}[]>(Prisma.sql([
    "WITH job AS (SELECT id FROM social_publication WHERE status = 'published' AND metrics_due_at <= ",
    " ORDER BY metrics_due_at, id FOR UPDATE SKIP LOCKED LIMIT 1) UPDATE social_publication p SET metrics_due_at = ",
    " FROM job WHERE p.id = job.id RETURNING p.id",
  ],now,new Date(+now+15*MINUTE)));
  return rows[0] ? db.socialPublication.findUnique({where:{id:rows[0].id},include:{destination:true}}) : null;
}

async function refreshMetrics(job:SocialPublication & {destination:SocialDestination}, fetcher:Transport) {
  if (!job.externalId || !job.publishedAt || job.destination.workspaceId!==job.workspaceId) return;
  const where={id:job.id,status:"published",metricsDueAt:job.metricsDueAt};
  if (job.destination.kind==="x" && process.env.SOCIAL_X_ANALYTICS_ENABLED!=="true") {
    await db.socialPublication.updateMany({where,data:{metricsStatus:"unavailable",metricsAt:new Date(),metricsDueAt:null}});
    return;
  }
  try {
    const token=await getCredential(job.destination,fetcher);
    const kind=job.destination.kind as DestinationKind;
    const data=await analytics(fetcher,kind,token.access,job.externalId,job.destination.externalId,job.publishedAt,
      job.publicUrl?.includes("/reel/") ?? false);
    const stop=Date.now()-+job.publishedAt>90*86400_000;
    await db.socialPublication.updateMany({where,data:{metrics:data as Prisma.InputJsonValue,metricsStatus:data.length?"available":"pending",
      metricsAt:new Date(),metricsDueAt:stop?null:new Date(Date.now()+analyticsInterval)}});
  } catch(e) {
    const kind=e instanceof SocialError ? e.kind : "unknown";
    await db.socialPublication.updateMany({where,data:{metricsStatus:kind==="reconnect"?"reconnect":kind==="rejected"?"unavailable":"delayed",
      metricsAt:new Date(),
      metricsDueAt:kind==="reconnect"||kind==="rejected"?null:new Date(Date.now()+analyticsInterval)}});
  }
}

async function refreshNextAccount(now:Date,fetcher:Transport) {
  const rows=await db.$queryRaw<{id:string}[]>(Prisma.sql([
    "WITH target AS (SELECT id FROM social_destination WHERE disabled_at IS NULL AND metrics_due_at <= ",
    " ORDER BY metrics_due_at, id FOR UPDATE SKIP LOCKED LIMIT 1) UPDATE social_destination d SET metrics_due_at = ",
    " FROM target WHERE d.id = target.id RETURNING d.id",
  ],now,new Date(+now+15*MINUTE)));
  if (!rows[0]) return;
  const target=await db.socialDestination.findUnique({where:{id:rows[0].id}});
  if (!target || target.disabledAt) return;
  const where={id:target.id,disabledAt:null,metricsDueAt:target.metricsDueAt};
  try {
    if (target.kind==="x" && process.env.SOCIAL_X_ANALYTICS_ENABLED!=="true") throw new SocialError("X reporting is disabled.");
    const token=await getCredential(target,fetcher);
    const data=await accountMetrics(fetcher,target.kind as DestinationKind,target.externalId,token.access);
    await db.socialDestination.updateMany({where,data:{metrics:data as Prisma.InputJsonValue,metricsStatus:data.length?"available":"pending",
      metricsAt:new Date(),metricsDueAt:new Date(Date.now()+24*60*MINUTE)}});
  } catch(e) {
    const kind=e instanceof SocialError?e.kind:"unknown";
    await db.socialDestination.updateMany({where,data:{metricsStatus:kind==="reconnect"?"reconnect":kind==="rejected"?"unavailable":"delayed",
      metricsAt:new Date(),metricsDueAt:kind==="reconnect"||kind==="rejected"?null:new Date(Date.now()+analyticsInterval)}});
  }
}

export async function socialTick(fetcher:Transport=fetch) {
  if (!socialEnabled()) return;
  const now=new Date();
  await recoverSocialLeases(now);
  const job=await claimSocial(now);
  if (job) await runJob(job,fetcher);
  const reports=await claimMetrics(now);
  if (reports) await refreshMetrics(reports,fetcher);
  await refreshNextAccount(now,fetcher);
}
