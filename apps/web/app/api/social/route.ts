import {NextRequest} from "next/server";
import {Prisma} from "@prisma/client";
import {db} from "@/lib/server/db";
import {manualLink,parseSchedule,selectedAsset,validateTarget,SocialError,type DestinationKind,type Visibility,PROVIDERS} from "@/lib/server/social/contract";
import {readInput,sameOrigin,socialAccess,socialFailure,socialJson} from "@/lib/server/social/access";
import {socialConfigured} from "@/lib/server/social/oauth";
import {assetType,isSocialMediaKey,openMedia} from "@/lib/server/social/storage";
import {getCredential} from "@/lib/server/social/worker";
import {verifyPublished} from "@/lib/server/social/adapters";
import {lockSocialRoster,parseRoster,targetHasId,targetProvider} from "@/lib/server/social/roster";

const idPattern=/^[a-zA-Z0-9_-]{1,100}$/;
function identifier(v:unknown) { return typeof v==="string" && idPattern.test(v) ? v : null; }
function publishingKind(kind:string):kind is DestinationKind {
  return ["youtube","linkedin_member","linkedin_page","facebook_page","facebook_profile","x"].includes(kind);
}
function text(v:unknown,cap:number,label:string) {
  if (v==null) return "";
  if (typeof v!=="string" || v.length>cap) throw new SocialError(label+" is too long or invalid.");
  return v.trim();
}
const stores = { id:true, filename:true, sizeBytes:true, storageKey:true } as const;

export async function GET(req:NextRequest) {
  try {
    const actor=await socialAccess(req);
    const workspaceId=actor.workspaceId;
    const [workspace,destinations,posts,media,scripts]=await Promise.all([
      db.workspace.findUniqueOrThrow({where:{id:workspaceId},select:{socialRoster:true}}),
      db.socialDestination.findMany({where:{workspaceId},orderBy:{label:"asc"},
        select:{id:true,kind:true,provider:true,label:true,disabledAt:true,externalId:true,metrics:true,metricsAt:true,metricsStatus:true}}),
      db.socialPublication.findMany({where:{workspaceId},orderBy:{createdAt:"desc"},take:100,
        select:{id:true,status:true,runAt:true,publishedAt:true,error:true,content:true,publicUrl:true,
          mediaAssetId:true,metrics:true,metricsStatus:true,metricsAt:true,
          destination:{select:{id:true,provider:true,label:true,kind:true,disabledAt:true}}}}),
      actor.owner ? db.mediaAsset.findMany({where:{workspaceId,OR:[
        {storageKey:{startsWith:"titan-os/masters/"}},{storageKey:{startsWith:"local/titan-os/masters/"}}]},
        orderBy:{createdAt:"desc"},take:100,select:stores}) : [],
      actor.owner ? db.script.findMany({where:{workspaceId},orderBy:{updatedAt:"desc"},take:40}) : [],
    ]);
    const roster=workspace.socialRoster === null ? null : parseRoster(workspace.socialRoster);
    const selected=roster?.map(target=>{
      const connected=destinations.find(d=>!d.disabledAt&&targetHasId(target,d.kind,d.externalId));
      return {...target,provider:targetProvider(target),connected:connected??null};
    })??null;
    const profileUrl=roster?.find(t=>t.kind==="facebook_profile")?.profileUrl??null;
    return socialJson({
      owner:actor.owner,aiEnabled:process.env.SOCIAL_AI_DRAFTS_ENABLED==="true",roster:selected,profileUrl,
      destinations:selected ? selected.flatMap(row=>row.connected ? [{...row.connected,label:row.label}] : []) : destinations,
      posts,
      providers:PROVIDERS.filter(p=>socialConfigured(p) && (p!=="x" || process.env.SOCIAL_X_API_ENABLED==="true")),
      media:media.filter(m=>isSocialMediaKey(m.storageKey)).map(m=>({id:m.id,name:m.filename,type:assetType(m)})),
      scripts:scripts.map(s=>({id:s.id,title:s.title,body:s.body,caption:s.caption})),
    });
  } catch(e) { return socialFailure(e); }
}

export async function POST(req:NextRequest) {
  try {
    const actor=await socialAccess(req,true);
    sameOrigin(req);
    const workspaceId=actor.workspaceId;
    const input=await readInput(req);
    if (input.action==="personal") {
      const item=await db.$transaction(async tx=>{
        await lockSocialRoster(tx,workspaceId);
        const {socialRoster}=await tx.workspace.findUniqueOrThrow({where:{id:workspaceId},select:{socialRoster:true}});
        const profile=socialRoster===null ? undefined : parseRoster(socialRoster).find(t=>t.kind==="facebook_profile");
        if (socialRoster!==null && !profile) throw new SocialError("This workspace has no selected Facebook personal profile.");
        const externalId=profile?.externalId??"manual";
        return tx.socialDestination.upsert({
          where:{workspaceId_kind_externalId:{workspaceId,kind:"facebook_profile",externalId}},
          create:{workspaceId,kind:"facebook_profile",provider:"facebook",externalId,label:profile?.label??"Facebook personal profile",metricsStatus:"unsupported"},
          update:{disabledAt:null},select:{id:true},
        });
      });
      return socialJson(item,201);
    }
    if (input.action!=="approve" || input.confirmed!==true) throw new SocialError("Review and approve the destination previews first.");
    const requestKey=identifier(input.requestKey);
    const opts=input.targets;
    if (!requestKey || !Array.isArray(opts) || !opts.length || opts.length>20) throw new SocialError("Select between one and twenty destinations.");
    const ids=opts.map(t=>identifier(t?.id));
    if (ids.some(id=>!id) || new Set(ids).size!==ids.length) throw new SocialError("Select each destination once.");
    const title=text(input.title,100,"Title"), script=text(input.script,30000,"Script");
    const commonAsset=selectedAsset(input.mediaId,null);
    const scheduled=Boolean(input.runAt);
    const visibility=["public","private","unlisted"].find(v=>v===input.visibility) as Visibility|undefined;
    const madeForKids=typeof input.madeForKids==="boolean" ? input.madeForKids : undefined;
    const existing=await db.socialPublication.findMany({where:{workspaceId,requestKey},select:{id:true,destinationId:true}});
    if(existing.length && existing.length===ids.length && existing.every(post=>ids.includes(post.destinationId))) {
      return socialJson({posts:existing},201);
    }
    const choices=new Map<string,string|null>(opts.map(o=>[o.id,selectedAsset(o.mediaId,commonAsset)]));
    const assetIds=[...new Set([...choices.values()].filter((id):id is string=>id!==null))];
    const assets=assetIds.length ? await db.mediaAsset.findMany({where:{id:{in:assetIds},workspaceId},select:stores}) : [];
    if (assets.length!==assetIds.length || assets.some(asset=>!isSocialMediaKey(asset.storageKey))) {
      throw new SocialError("Choose an original media asset from your workspace.");
    }
    const mediaById=new Map(await Promise.all(assets.map(async asset=>[asset.id,await openMedia(asset)] as const)));
    const saved=await db.$transaction(async tx=>{
      await tx.$queryRaw(Prisma.sql(["SELECT pg_advisory_xact_lock(hashtext(", "))::text"],"social-approval:"+workspaceId));
      const previous=await tx.socialPublication.findMany({where:{workspaceId,requestKey},select:{id:true,destinationId:true}});
      if (previous.length) {
        if(previous.length!==ids.length || previous.some(p=>!ids.includes(p.destinationId))) {
          throw new SocialError("This approval has already been saved. Create a new approval for different destinations.");
        }
        return previous;
      }
      const runAt=parseSchedule(input.runAt);
      const destinations=await tx.socialDestination.findMany({where:{workspaceId,id:{in:ids as string[]},disabledAt:null}});
      if (destinations.length!==opts.length) throw new SocialError("One of the selected destinations is unavailable.");
      const creates:Prisma.SocialPublicationCreateManyInput[]=[];
      const xCaptions=new Set<string>();
      for(const dest of destinations) {
        if (!publishingKind(dest.kind) || (dest.kind!=="facebook_profile" && !dest.credential)) throw new SocialError("Connect the destination before approving.");
        const option=opts.find(o=>o.id===dest.id);
        const assetId=choices.get(dest.id)??null;
        const media=assetId ? mediaById.get(assetId) : undefined;
        const caption=text(option.caption,10000,"Caption");
        const targetTitle=typeof option.title==="string" ? text(option.title,100,"Title") : title;
        if (dest.kind==="x") {
          if (process.env.SOCIAL_X_API_ENABLED!=="true") throw new SocialError("X is paused until its API spending limit is confirmed.");
          const normalized=caption.normalize("NFKC").trim().replace(/\s+/g," ").toLowerCase();
          if (xCaptions.has(normalized)) throw new SocialError("Write distinct posts when publishing to multiple X accounts.");
          xCaptions.add(normalized);
          if (normalized && await tx.socialPublication.findFirst({where:{
            workspaceId,destination:{kind:"x"},status:{in:["queued","running","published","uncertain"]},
            createdAt:{gte:new Date(Date.now()-30*86400_000)},content:{path:["captionKey"],equals:normalized},
          },select:{id:true}})) throw new SocialError("A recent X post in this workspace already uses that caption.");
        }
        validateTarget(dest.kind,{title:targetTitle,caption,visibility,madeForKids,scheduled:scheduled && (dest.kind!=="facebook_profile" || opts.length===1),
          media});
        const content={title:targetTitle,caption,script,...(visibility?{visibility}:{}),
          ...(media?{mediaTag:media.etag}:{}),
          ...(madeForKids!==undefined?{madeForKids}:{}),...(dest.kind==="x"?{captionKey:caption.normalize("NFKC").trim().replace(/\s+/g," ").toLowerCase()}:{}),
        };
        creates.push({workspaceId,destinationId:dest.id,requestKey,content,mediaAssetId:assetId,
          hasMedia:Boolean(media),status:dest.kind==="facebook_profile"?"manual":"queued",
          runAt:dest.kind==="facebook_profile"?new Date():runAt,approvedBy:actor.userId});
      }
      await tx.socialPublication.createMany({data:creates});
      return tx.socialPublication.findMany({where:{workspaceId,requestKey},select:{id:true,destinationId:true}});
    });
    return socialJson({posts:saved},201);
  } catch(e) { return socialFailure(e); }
}

export async function PATCH(req:NextRequest) {
  try {
    const actor=await socialAccess(req,true);
    sameOrigin(req);
    const input=await readInput(req);
    const id=identifier(input.id);
    if (!id) throw new SocialError("Select a publication or destination.");
    const workspaceId=actor.workspaceId;
    const where={id,workspaceId};
    if (input.action==="disconnect") {
      const updated=await db.socialDestination.updateMany({where,data:{disabledAt:new Date(),credential:null,metricsDueAt:null,metricsStatus:"reconnect"}});
      if(!updated.count) return socialJson({error:{message:"Destination not found."}},404);
      return socialJson({ok:true});
    }
    if (input.action==="confirm-personal") {
      const updated=await db.socialPublication.updateMany({where:{...where,status:"manual",destination:{kind:"facebook_profile",disabledAt:null}},
        data:{status:"confirmed",publishedAt:new Date(),publicUrl:manualLink(input.url),metricsStatus:"unsupported"}});
      if(!updated.count) return socialJson({error:{message:"This personal post cannot be confirmed."}},409);
      return socialJson({ok:true});
    }
    if (input.action==="verify-post") {
      const job=await db.socialPublication.findFirst({where:{...where,status:"uncertain",destination:{disabledAt:null}},
        include:{destination:true,media:{select:{filename:true}}}});
      const external=text(input.externalId,150,"Provider post ID");
      if(!job || !external || !publishingKind(job.destination.kind) || job.destination.workspaceId!==workspaceId) {
        throw new SocialError("Enter the provider ID for a post awaiting confirmation.");
      }
      const token=await getCredential(job.destination,fetch);
      const result=await verifyPublished(fetch,job.destination.kind,token.access,job.destination.externalId,external,
        job.media?.filename.toLowerCase().endsWith(".mp4"));
      const updated=await db.socialPublication.updateMany({where:{...where,status:"uncertain"},
        data:{status:"published",externalId:result.id,publicUrl:result.url,publishedAt:new Date(),checkpoint:null,error:null,metricsDueAt:new Date()}});
      if(!updated.count) return socialJson({error:{message:"This publication was already updated."}},409);
      return socialJson({ok:true});
    }
    if(input.action==="cancel") {
      const updated=await db.socialPublication.updateMany({where:{...where,status:{in:["queued","failed","reconnect","manual"]}},
        data:{status:"cancelled",checkpoint:null,error:null}});
      if(!updated.count) return socialJson({error:{message:"This publication cannot be cancelled."}},409);
      return socialJson({ok:true});
    }
    if(input.action==="retry") {
      const updated=await db.socialPublication.updateMany({where:{...where,status:{in:["failed","reconnect"]},destination:{disabledAt:null}},
        data:{status:"queued",attempts:0,runAt:new Date(),error:null,checkpoint:null,commitStarted:false,lease:null,leaseUntil:null}});
      if(!updated.count) return socialJson({error:{message:"Reconnect first, or check the platform if delivery was uncertain."}},409);
      return socialJson({ok:true});
    }
    if(input.action==="refresh-metrics") {
      const updated=await db.socialPublication.updateMany({where:{...where,status:"published",destination:{disabledAt:null},
        OR:[{metricsAt:null},{metricsAt:{lt:new Date(Date.now()-15*60_000)}}]},
        data:{metricsDueAt:new Date()}});
      if(!updated.count) return socialJson({error:{message:"Reporting was refreshed recently or is not available for this post."}},409);
      return socialJson({ok:true});
    }
    if(input.action==="refresh-account") {
      const updated=await db.socialDestination.updateMany({where:{...where,disabledAt:null,kind:{not:"facebook_profile"},
        AND:[{OR:[{metricsAt:null},{metricsAt:{lt:new Date(Date.now()-60*60_000)}}]},
          {OR:[{metricsDueAt:null},{metricsDueAt:{gt:new Date(Date.now()+60*60_000)}}]}]},
        data:{metricsDueAt:new Date()}});
      if(!updated.count) return socialJson({error:{message:"Insights were requested recently or are unavailable."}},409);
      return socialJson({ok:true});
    }
    throw new SocialError("Choose a publishing action.");
  } catch(e) { return socialFailure(e); }
}
