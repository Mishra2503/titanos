import { GetObjectCommand, HeadObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { getS3, KEY_RE, s3Bucket } from "../s3";
import { type Media, SocialError } from "./contract";
import { isLocalMediaKey, localMediaInfo, readLocalMedia } from "./local-media";

type Asset = {storageKey:string|null;filename:string;sizeBytes:number|null};
export const isSocialMediaKey = (key: string|null): key is string => !!key && (KEY_RE.test(key) || isLocalMediaKey(key));

export function assetType(asset: Pick<Asset,"filename">) {
  const name = asset.filename.toLowerCase();
  if (name.endsWith(".mp4")) return "video/mp4";
  if (name.endsWith(".jpeg") || name.endsWith(".jpg")) return "image/jpeg";
  if (name.endsWith(".png")) return "image/png";
  return "application/octet-stream";
}

function object(asset: Asset) {
  if (!asset.storageKey || !KEY_RE.test(asset.storageKey)) {
    throw new SocialError("Use an original asset uploaded to the TitanOS Content Library.");
  }
  return {Bucket:s3Bucket(), Key:asset.storageKey};
}

export async function downloadableAsset(asset: Asset) {
  const name = asset.filename.replace(/[^a-z0-9._-]/gi,"_").slice(0,120) || "titanos-media";
  return getSignedUrl(getS3(),new GetObjectCommand({
    ...object(asset),ResponseContentDisposition:'attachment; filename="' + name + '"',
  }),{expiresIn:300});
}

export async function openMedia(asset: Asset, expectedTag?: string): Promise<Media & {etag:string}> {
  if (asset.storageKey && isLocalMediaKey(asset.storageKey)) {
    const local=await localMediaInfo(asset.storageKey);
    if ((expectedTag && expectedTag!==local.etag) || (asset.sizeBytes && asset.sizeBytes!==local.size)) {
      throw new SocialError("The approved media changed. Approve a new post with the updated file.");
    }
    return {
      size:local.size,type:assetType(asset),etag:local.etag,
      async read(start,end) {
        const chunks:Buffer[]=[];
        for await (const chunk of readLocalMedia(local.filename,{start,end})) chunks.push(chunk);
        const bytes=Buffer.concat(chunks);
        if (bytes.length!==end-start+1) throw new SocialError("The stored media is incomplete.");
        return bytes;
      },
      async deliveryUrl() { throw new SocialError("This destination needs media in hosted object storage."); },
    };
  }
  const client = getS3();
  const input = object(asset);
  const head = await client.send(new HeadObjectCommand(input),{abortSignal:AbortSignal.timeout(20_000)});
  const size = head.ContentLength ?? 0;
  const type = assetType(asset);
  if (!Number.isSafeInteger(size) || size <= 0 || !head.ETag) throw new SocialError("The selected media is unavailable.");
  if (expectedTag && head.ETag !== expectedTag) throw new SocialError("The approved media changed. Approve a new post with the updated file.");
  if (head.ContentType && !["application/octet-stream","binary/octet-stream",type].includes(head.ContentType.toLowerCase())) {
    throw new SocialError("The stored media does not match the selected file type.");
  }
  if (asset.sizeBytes && asset.sizeBytes !== size) throw new SocialError("The selected media changed. Upload it again and approve a new post.");
  return {
    size,type,etag:head.ETag,
    async read(start,end) {
      const r = await client.send(new GetObjectCommand({...input,IfMatch:head.ETag,Range:"bytes="+start+"-"+end}),
        {abortSignal:AbortSignal.timeout(45_000)});
      if (!r.Body || r.ContentLength !== end-start+1) throw new SocialError("The stored media is incomplete.");
      return Buffer.from(await r.Body.transformToByteArray());
    },
    deliveryUrl: () => getSignedUrl(client,new GetObjectCommand(input),{expiresIn:900}),
  };
}
