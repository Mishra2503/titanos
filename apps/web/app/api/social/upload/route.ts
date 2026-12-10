import {NextRequest} from "next/server";
import {randomUUID} from "node:crypto";
import {Prisma} from "@prisma/client";
import {HeadObjectCommand,PutObjectCommand} from "@aws-sdk/client-s3";
import {getSignedUrl} from "@aws-sdk/s3-request-presigner";
import {db} from "@/lib/server/db";
import {decryptSecret,encryptSecret} from "@/lib/server/crypto";
import {getS3,KEY_RE,makeObjectKey,publicUrlForKey,s3Bucket} from "@/lib/server/s3";
import {readInput,sameOrigin,socialAccess,socialFailure,socialJson} from "@/lib/server/social/access";
import {SocialError} from "@/lib/server/social/contract";
import {assetType,isSocialMediaKey} from "@/lib/server/social/storage";
import {isLocalMediaKey,localMediaEnabled,localMediaInfo,localMediaKey,localMediaLimit,storeLocalMedia} from "@/lib/server/social/local-media";

type Ticket={userId:string;workspaceId:string;key:string;filename:string;type:string;size:number;expires:number;purpose:"social-upload"};
const limit=1024*1024*1024;

function readTicket(value: unknown, actor: {userId:string;workspaceId:string}) {
  if (typeof value!=="string" || value.length>4096) throw new SocialError("Start a new upload.");
  let ticket:Ticket;
  try {ticket=JSON.parse(decryptSecret(value));} catch {throw new SocialError("Start a new upload.");}
  if(ticket.purpose!=="social-upload" || ticket.expires<Date.now() || ticket.userId!==actor.userId ||
      ticket.workspaceId!==actor.workspaceId || !isSocialMediaKey(ticket.key)) throw new SocialError("The upload authorization expired.");
  return ticket;
}

export async function PUT(req:NextRequest) {
  try {
    const actor=await socialAccess(req,true);
    sameOrigin(req);
    const ticket=readTicket(req.headers.get("x-titan-upload-ticket"),actor);
    if (!isLocalMediaKey(ticket.key) || !req.body || req.headers.get("content-type")!==ticket.type ||
        (req.headers.has("content-length") && Number(req.headers.get("content-length"))!==ticket.size)) {
      throw new SocialError("The uploaded file did not match the original.");
    }
    await storeLocalMedia(ticket.key,req.body,ticket.size,req.signal);
    return new Response(null,{status:204,headers:{"Cache-Control":"no-store"}});
  } catch (e) {return socialFailure(e);}
}

export async function POST(req:NextRequest) {
  try {
    const actor=await socialAccess(req,true);
    sameOrigin(req);
    const input=await readInput(req);
    if(input.action==="start"){
      const local=!process.env.S3_ENDPOINT&&localMediaEnabled();
      if(typeof input.filename!=="string" || input.filename.length>160 || typeof input.size!=="number" ||
        !Number.isSafeInteger(input.size) || input.size<1 || input.size>(local?localMediaLimit:limit)) {
        throw new SocialError(local ? "Local uploads must be 100 MB or less." : "Choose a file of 1 GB or less.");
      }
      const filename=input.filename.replace(/[^a-z0-9 ._-]/gi,"_");
      const type=assetType({filename});
      if(type==="application/octet-stream") throw new SocialError("Use an MP4 video or JPEG/PNG image.");
      if(type.startsWith("image/") && input.size>15*1024*1024) throw new SocialError("Images must be 15 MB or less.");
      const objectKey=makeObjectKey(filename).videoKey;
      const key=local?localMediaKey(objectKey):objectKey;
      const ticket:Ticket={userId:actor.userId,workspaceId:actor.workspaceId,key,filename,type,size:input.size,
        expires:Date.now()+20*60_000,purpose:"social-upload"};
      if (local) return socialJson({url:"/api/social/upload",ticket:encryptSecret(JSON.stringify(ticket)),type,local:true});
      const url=await getSignedUrl(getS3(),new PutObjectCommand({Bucket:s3Bucket(),Key:key,ContentType:type,ContentLength:ticket.size,
        IfNoneMatch:"*"}),{expiresIn:1200,signableHeaders:new Set(["content-type","if-none-match","content-length"])});
      return socialJson({url,ticket:encryptSecret(JSON.stringify(ticket)),type});
    }
    if(input.action!=="complete") throw new SocialError("Start a new upload.");
    const ticket=readTicket(input.ticket,actor);
    const local=isLocalMediaKey(ticket.key);
    if (local) {
      if ((await localMediaInfo(ticket.key)).size!==ticket.size) throw new SocialError("The uploaded file did not match the original.");
    } else {
      if(!KEY_RE.test(ticket.key)) throw new SocialError("Start a new upload.");
      const head=await getS3().send(new HeadObjectCommand({Bucket:s3Bucket(),Key:ticket.key}),{abortSignal:AbortSignal.timeout(20_000)});
      if(head.ContentLength!==ticket.size||head.ContentType!==ticket.type) throw new SocialError("The uploaded file did not match the original.");
    }
    const id=randomUUID();
    const asset=await db.$transaction(async tx=>{
      await tx.$queryRaw(Prisma.sql(["SELECT pg_advisory_xact_lock(hashtext(", "))::text"],"social-upload:"+ticket.key));
      return await tx.mediaAsset.findFirst({where:{workspaceId:actor.workspaceId,storageKey:ticket.key},select:{id:true}})
        ?? await tx.mediaAsset.create({data:{id,workspaceId:actor.workspaceId,filename:ticket.filename,storageKey:ticket.key,
          publicUrl:local?"/api/social/media/"+id:publicUrlForKey(ticket.key),
          format:ticket.type.split("/")[1],sizeBytes:ticket.size,uploadedBy:actor.userId},select:{id:true}});
    });
    return socialJson(asset,201);
  } catch(e) {return socialFailure(e);}
}
