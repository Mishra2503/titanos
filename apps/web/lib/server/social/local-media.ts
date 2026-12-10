import { randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { link, mkdir, stat, unlink } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { KEY_RE } from "../s3";
import { SocialError } from "./contract";
import { socialOrigin } from "./oauth";

export const localMediaLimit = 100 * 1024 * 1024;
const prefix = "local/";

export const isLocalMediaKey = (key: string) => key.startsWith(prefix) && KEY_RE.test(key.slice(prefix.length));
export const localMediaKey = (key: string) => prefix + key;

export function localMediaEnabled() {
  return !!process.env.SOCIAL_LOCAL_MEDIA_DIR &&
    ["localhost","127.0.0.1"].includes(new URL(socialOrigin()).hostname);
}

function localPath(key: string) {
  if (!isLocalMediaKey(key) || !localMediaEnabled()) throw new SocialError("This local upload is unavailable on this host.");
  return resolve(process.env.SOCIAL_LOCAL_MEDIA_DIR!,basename(key));
}

export async function storeLocalMedia(key: string, body: ReadableStream<Uint8Array>, size: number, signal: AbortSignal) {
  const filename = localPath(key);
  if (size < 1 || size > localMediaLimit) throw new SocialError("Local uploads must be 100 MB or less.");
  const temporary = filename + "." + randomUUID() + ".part";
  await mkdir(resolve(filename,".."),{recursive:true});
  let received = 0;
  const measure = new Transform({
    transform(chunk: Buffer,_encoding,callback) {
      received += chunk.length;
      callback(received > size ? new SocialError("The file exceeded its declared size.") : null,chunk);
    },
  });
  try {
    await pipeline(Readable.fromWeb(body as import("node:stream/web").ReadableStream),measure,
      createWriteStream(temporary,{flags:"wx"}),{signal});
    if (received !== size) throw new SocialError("The uploaded file did not match the original size.");
    try {
      await link(temporary,filename);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new SocialError("This upload has already been received.");
      throw error;
    }
  } finally {
    await unlink(temporary).catch(()=>undefined);
  }
}

export async function localMediaInfo(key: string) {
  const filename = localPath(key);
  const info = await stat(filename).catch(error => {
    if (error.code === "ENOENT") throw new SocialError("The uploaded file is unavailable.");
    throw error;
  });
  if (!info.isFile()) throw new SocialError("The uploaded file is unavailable.");
  return {filename,size:info.size,etag:`local-${info.ino}-${info.size}-${info.mtimeMs}`};
}

export function readLocalMedia(filename: string, range?: {start:number;end:number}) {
  return createReadStream(filename,range);
}
