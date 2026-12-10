import {NextRequest,NextResponse} from "next/server";
import {Readable} from "node:stream";
import {db} from "@/lib/server/db";
import {socialAccess,socialFailure,socialJson} from "@/lib/server/social/access";
import {assetType,downloadableAsset} from "@/lib/server/social/storage";
import {isLocalMediaKey,localMediaInfo,readLocalMedia} from "@/lib/server/social/local-media";

export async function GET(req:NextRequest,{params}:{params:Promise<{id:string}>}) {
  try {
    const {workspaceId}=await socialAccess(req,true);
    const asset=await db.mediaAsset.findFirst({where:{workspaceId,id:(await params).id},
      select:{filename:true,storageKey:true,sizeBytes:true}});
    if (!asset) return socialJson({error:{message:"Media not found."}},404);
    if (asset.storageKey && isLocalMediaKey(asset.storageKey)) {
      const local=await localMediaInfo(asset.storageKey);
      const name=asset.filename.replace(/[^a-z0-9._-]/gi,"_").slice(0,120)||"titanos-media";
      const stream=Readable.toWeb(readLocalMedia(local.filename)) as ReadableStream<Uint8Array>;
      return new NextResponse(stream,{headers:{
        "Content-Type":assetType(asset),"Content-Length":String(local.size),"Content-Disposition":'attachment; filename="'+name+'"',
        "Cache-Control":"no-store","X-Content-Type-Options":"nosniff",
      }});
    }
    const response=NextResponse.redirect(await downloadableAsset(asset),303);
    response.headers.set("Cache-Control","no-store");
    response.headers.set("Referrer-Policy","no-referrer");
    return response;
  } catch(e) { return socialFailure(e); }
}
