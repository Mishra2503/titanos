import { type Content, type DestinationKind, type Media, type Metric, type Result, SocialError } from "./contract";
import { bearer, call, json, jsonBody, query, responseJson, type Transport, uploadUrl } from "./http";
import { facebookGraph, linkedinHeaders } from "./oauth";

const YOUTUBE = "https://www.googleapis.com/youtube/v3";
const LINKEDIN = "https://api.linkedin.com/rest";
const X = "https://api.x.com/2";
const CHUNK = 4 * 1024 * 1024;

type Part = { firstByte: number; lastByte: number; uploadUrl: string };
export type Checkpoint = {
  session?: string; offset?: number; mediaId?: string; partIds?: string[]; parts?: Part[];
  uploadToken?: string; expiration?: number; finalized?: boolean;
};
export type PublishContext = {
  fetcher: Transport; kind: DestinationKind; target: string; access: string;
  content: Content; media?: Media; checkpoint: Checkpoint;
  save(next: Checkpoint): Promise<void>; beginCommit(): Promise<void>;
};

function externalId(id: unknown) {
  if (typeof id !== "string" || !/^[A-Za-z0-9:_-]{1,150}$/.test(id)) {
    throw new SocialError("The provider did not return a usable post identifier.", "unknown");
  }
  return id;
}

function mediaBody(bytes: Buffer): ArrayBuffer {
  return Uint8Array.from(bytes).buffer;
}

async function readChunk(media: Media, start: number, end: number) {
  const bytes = await media.read(start, end);
  if (bytes.byteLength !== end - start + 1) throw new SocialError("The stored media changed or is incomplete.");
  return bytes;
}

async function youtube(c: PublishContext): Promise<Result> {
  const {fetcher, content, access, media} = c;
  if (!media) throw new SocialError("YouTube needs a video.");
  const headers = bearer(access);
  const channels = await json<{items?: {id:string}[]}>(fetcher, query(YOUTUBE + "/channels", {part:"id", mine:"true"}), {headers});
  if (channels.items?.length !== 1 || channels.items[0].id !== c.target) {
    throw new SocialError("This Google authorization is not bound to the selected YouTube channel.", "reconnect");
  }
  let session = c.checkpoint.session;
  let offset = c.checkpoint.offset ?? 0;
  const supported = ["www.googleapis.com", "youtube.googleapis.com", "upload.youtube.com"];
  if (!session) {
    const init = await call(fetcher, query("https://www.googleapis.com/upload/youtube/v3/videos", {uploadType:"resumable", part:"snippet,status"}), jsonBody({
      snippet: {title:content.title, description:content.caption, categoryId:"22"},
      status: {privacyStatus:content.visibility, selfDeclaredMadeForKids:content.madeForKids},
    }, { ...headers, "X-Upload-Content-Length":String(media.size), "X-Upload-Content-Type":media.type }));
    session = uploadUrl(init.headers.get("Location"), supported);
    await c.save({session, offset:0});
    await init.body?.cancel().catch(() => undefined);
  } else {
    session = uploadUrl(session, supported);
    const status = await call(fetcher, session, {method:"PUT", headers:{...headers, "Content-Range":"bytes */" + media.size}, body:new Uint8Array()}, [308]);
    if (status.ok) return youtubeResult(await responseJson(status));
    offset = acceptedBytes(status, 0, media.size);
  }
  while (offset < media.size) {
    const end = Math.min(offset + CHUNK, media.size) - 1;
    const bytes = await readChunk(media, offset, end);
    if (end + 1 === media.size) await c.beginCommit();
    const r = await call(fetcher, session, {method:"PUT", headers:{
      ...headers, "Content-Type":media.type, "Content-Range":"bytes " + offset + "-" + end + "/" + media.size,
    }, body:mediaBody(bytes)}, [308]);
    if (r.ok) return youtubeResult(await responseJson(r));
    const next = acceptedBytes(r, offset, media.size);
    if (next <= offset) throw new SocialError("YouTube has not acknowledged the upload chunk yet.", "retryable");
    offset = next;
    await c.save({session, offset});
  }
  throw new SocialError("YouTube did not return a video identifier.", "unknown");
}

function acceptedBytes(r: Response, fallback: number, size: number) {
  const match = /^bytes=0-(\d+)$/.exec(r.headers.get("Range") ?? "");
  const offset = match ? Number(match[1]) + 1 : fallback;
  if (!Number.isSafeInteger(offset) || offset > size) throw new SocialError("YouTube returned an invalid upload range.", "unknown");
  return offset;
}

function youtubeResult(row: {id?:string}): Result {
  const id = externalId(row.id);
  return {id, url:"https://www.youtube.com/watch?v=" + encodeURIComponent(id)};
}

async function linkedinMedia(c: PublishContext, headers: Record<string,string>) {
  const m = c.media!;
  const video = m.type === "video/mp4";
  const root = LINKEDIN + (video ? "/videos" : "/images");
  let cp = c.checkpoint;
  if (!cp.mediaId || (cp.expiration && cp.expiration < Date.now() + 30_000)) {
    const value = (await json<{value:{
      image?:string;video?:string;uploadUrl?:string;uploadInstructions?:Part[];uploadToken?:string;uploadUrlsExpireAt?:number;
    }}>(c.fetcher, root + "?action=initializeUpload", jsonBody({
      initializeUploadRequest: {owner:c.target, ...(video ? {fileSizeBytes:m.size,uploadCaptions:false,uploadThumbnail:false} : {})},
    },headers))).value;
    const mediaId = externalId(video ? value.video : value.image);
    cp = {mediaId, parts:video ? value.uploadInstructions : [{firstByte:0,lastByte:m.size-1,uploadUrl:value.uploadUrl!}],
      partIds:[],uploadToken:value.uploadToken,expiration:value.uploadUrlsExpireAt};
    await c.save(cp);
  }
  if (!cp.finalized) {
    if (!cp.parts?.length || cp.parts.length > 2000) throw new SocialError("LinkedIn did not return upload parts.");
    const partIds = cp.partIds ?? [];
    let expected = 0;
    for (let i = 0; i < cp.parts.length; i++) {
      const part = cp.parts[i];
      if (!Number.isSafeInteger(part.firstByte) || !Number.isSafeInteger(part.lastByte) ||
        part.firstByte !== expected || part.lastByte < expected || part.lastByte >= m.size || part.lastByte - expected >= 16 * 1024 * 1024) {
        throw new SocialError("LinkedIn returned an unsupported upload range.");
      }
      expected = part.lastByte + 1;
      if (i < partIds.length) continue;
      const url = uploadUrl(part.uploadUrl, [".linkedin.com", ".licdn.com"]);
      const r = await call(c.fetcher, url, {method:"PUT", headers:{"Content-Type":video?"application/octet-stream":m.type}, body:mediaBody(await readChunk(m,part.firstByte,part.lastByte))});
      const tag = r.headers.get("ETag")?.replace(/^"(.*)"$/, "$1");
      if (video && !tag) throw new SocialError("LinkedIn did not acknowledge an upload part.", "unknown");
      partIds.push(tag ?? "complete");
      await c.save({...cp,partIds:[...partIds]});
    }
    if (expected !== m.size) throw new SocialError("LinkedIn returned incomplete upload instructions.");
    if (video) await call(c.fetcher, root + "?action=finalizeUpload", jsonBody({
      finalizeUploadRequest:{video:cp.mediaId,uploadToken:cp.uploadToken ?? "",uploadedPartIds:partIds},
    },headers));
    cp = {mediaId:cp.mediaId,finalized:true};
    await c.save(cp);
  }
  const info=await call(c.fetcher,root+"/"+encodeURIComponent(cp.mediaId!),{headers},c.kind==="linkedin_member"&&!video?[403]:[]);
  // LinkedIn's member write scope can upload images without permission to read them.
  if (info.status===403) return cp.mediaId!;
  const r=await responseJson<{status?:string}>(info);
  if (r.status === "PROCESSING_FAILED") throw new SocialError("LinkedIn could not process this media.");
  if (r.status !== "AVAILABLE") throw new SocialError("LinkedIn is processing the media.", "retryable");
  return cp.mediaId!;
}

async function linkedin(c: PublishContext) {
  const headers = linkedinHeaders(c.access);
  const id = c.media ? await linkedinMedia(c,headers) : null;
  await c.beginCommit();
  const response = await call(c.fetcher, LINKEDIN + "/posts", jsonBody({
    author:c.target,commentary:c.content.caption,visibility:"PUBLIC",
    distribution:{feedDistribution:"MAIN_FEED",targetEntities:[],thirdPartyDistributionChannels:[]},
    lifecycleState:"PUBLISHED",isReshareDisabledByAuthor:false,
    ...(id ? {content:{media:{id, ...(c.content.title ? {title:c.content.title} : {})}}} : {}),
  },headers));
  const postId = externalId(response.headers.get("x-restli-id"));
  return {id:postId,url:"https://www.linkedin.com/feed/update/" + encodeURIComponent(postId) + "/"};
}

async function facebook(c: PublishContext) {
  const headers = bearer(c.access);
  const page = facebookGraph + "/" + encodeURIComponent(c.target);
  const m = c.media;
  const form = (fields:Record<string,string>):RequestInit => ({method:"POST",headers,body:new URLSearchParams(fields)});
  if (m?.type === "video/mp4") {
    let cp = c.checkpoint;
    if (!cp.mediaId) {
      const r = await json<{video_id?:string;upload_url?:string}>(c.fetcher,page+"/video_reels",form({upload_phase:"start"}));
      cp = {mediaId:externalId(r.video_id),session:uploadUrl(r.upload_url,["rupload.facebook.com"])};
      await c.save(cp);
    }
    if (!cp.finalized) {
      if (!m.deliveryUrl) throw new SocialError("Facebook needs a provider-readable video upload URL.");
      const uploaded = await json<{success?:boolean}>(c.fetcher,uploadUrl(cp.session,["rupload.facebook.com"]),{
        method:"POST",headers:{Authorization:"OAuth " + c.access,file_url:await m.deliveryUrl()},
      });
      if (!uploaded.success) throw new SocialError("Facebook has not confirmed the video upload.", "retryable");
      cp = {...cp,finalized:true};
      await c.save(cp);
    }
    await c.beginCommit();
    const r = await json<{success?:boolean;post_id?:string}>(c.fetcher,page+"/video_reels",form({
      upload_phase:"finish",video_id:cp.mediaId!,video_state:"PUBLISHED",description:c.content.caption,
      ...(c.content.title ? {title:c.content.title} : {}),
    }));
    if (!r.success) throw new SocialError("Facebook did not confirm publication.", "unknown");
    return {id:externalId(cp.mediaId),url:"https://www.facebook.com/reel/" + cp.mediaId};
  }
  const fields:Record<string,string> = m
    ? {url:await m.deliveryUrl!(),caption:c.content.caption}
    : {message:c.content.caption};
  await c.beginCommit();
  const r = await json<{id?:string;post_id?:string}>(c.fetcher,page+(m ? "/photos" : "/feed"),form(fields));
  const id = externalId(r.post_id ?? r.id);
  return {id,url:"https://www.facebook.com/" + id};
}

type XMediaResponse = {data?:{id?:string;expires_after_secs?:number;processing_info?:{state?:string}}};
async function xMedia(c: PublishContext, headers: Record<string,string>) {
  const m = c.media!;
  const root = X + "/media/upload";
  if (m.type !== "video/mp4") {
    const form = new FormData();
    form.set("media", new Blob([mediaBody(await readChunk(m,0,m.size-1))],{type:m.type}), m.type === "image/png" ? "image.png" : "image.jpg");
    form.set("media_category","tweet_image");
    const r = await json<XMediaResponse>(c.fetcher,root,{method:"POST",headers,body:form});
    return externalId(r.data?.id);
  }
  let cp = c.checkpoint;
  if (!cp.mediaId || (cp.expiration && cp.expiration < Date.now()+30_000)) {
    const r = await json<XMediaResponse>(c.fetcher,root+"/initialize",jsonBody({
      media_type:m.type,total_bytes:m.size,media_category:"tweet_video",
    },headers));
    cp = {mediaId:externalId(r.data?.id),offset:0,expiration:Date.now()+(r.data?.expires_after_secs ?? 3600)*1000};
    await c.save(cp);
  }
  const native = root + "/" + cp.mediaId;
  let state: string | undefined;
  if (!cp.finalized) {
    for (let offset = cp.offset ?? 0; offset < m.size; offset += CHUNK) {
      const end = Math.min(m.size,offset+CHUNK)-1;
      const form = new FormData();
      form.set("segment_index",String(Math.floor(offset/CHUNK)));
      form.set("media",new Blob([mediaBody(await readChunk(m,offset,end))],{type:m.type}),"video.mp4");
      await call(c.fetcher,native+"/append",{method:"POST",headers,body:form});
      await c.save({...cp,offset:end+1});
    }
    const r = await json<XMediaResponse>(c.fetcher,native+"/finalize",{method:"POST",headers});
    state = r.data?.processing_info?.state;
    cp = {...cp,offset:m.size,finalized:true};
    await c.save(cp);
  } else {
    const r = await json<XMediaResponse>(c.fetcher,query(root,{command:"STATUS",media_id:cp.mediaId!}),{headers});
    state = r.data?.processing_info?.state;
  }
  if (state === "failed") throw new SocialError("X could not process the video.");
  if (state && state !== "succeeded") throw new SocialError("X is processing the video.", "retryable");
  return cp.mediaId!;
}

async function x(c: PublishContext) {
  const headers = bearer(c.access);
  const mediaId = c.media ? await xMedia(c,headers) : undefined;
  await c.beginCommit();
  const out = await json<{data?:{id:string}}>(c.fetcher,X+"/tweets",jsonBody({
    ...(c.content.caption ? {text:c.content.caption} : {}), ...(mediaId ? {media:{media_ids:[mediaId]}} : {}),
  },headers));
  const id = externalId(out.data?.id);
  return {id,url:"https://x.com/i/web/status/"+id};
}

export function publish(c: PublishContext): Promise<Result> {
  switch(c.kind) {
    case "youtube": return youtube(c);
    case "linkedin_member": case "linkedin_page": return linkedin(c);
    case "facebook_page": return facebook(c);
    case "x": return x(c);
    case "facebook_profile": throw new SocialError("Personal Facebook profiles are handled manually.");
  }
}

export async function verifyPublished(fetcher:Transport,kind:DestinationKind,access:string,target:string,reportedId:string,reel=false):Promise<Result> {
  const id=externalId(reportedId);
  const key=encodeURIComponent(id);
  const headers=bearer(access);
  let author:string|undefined;
  let url:string;
  switch (kind) {
    case "youtube": {
      const r=await json<{items?:{id:string;snippet?:{channelId:string}}[]}>(fetcher,
        query(YOUTUBE+"/videos",{part:"snippet",id}),{headers});
      author=r.items?.find(v=>v.id===id)?.snippet?.channelId;
      url="https://www.youtube.com/watch?v="+key;
      break;
    }
    case "linkedin_member": case "linkedin_page": {
      const r=await json<{author?:string}>(fetcher,LINKEDIN+"/posts/"+key,{headers:linkedinHeaders(access)});
      author=r.author;url="https://www.linkedin.com/feed/update/"+key+"/";break;
    }
    case "facebook_page": {
      const r=await json<{from?:{id:string}}>(fetcher,query(facebookGraph+"/"+key,{fields:"from"}),{headers});
      author=r.from?.id;url="https://www.facebook.com/"+(reel?"reel/":"")+key;break;
    }
    case "x": {
      const r=await json<{data?:{author_id:string}}>(fetcher,query(X+"/tweets/"+key,{"tweet.fields":"author_id"}),{headers});
      author=r.data?.author_id;url="https://x.com/i/web/status/"+key;break;
    }
    case "facebook_profile": throw new SocialError("Confirm personal Facebook posts manually.");
  }
  if (author!==target) throw new SocialError("The provider did not confirm that this post belongs to the selected destination.");
  return {id,url};
}

function metric(metrics: Metric[], name:string, value:unknown, unit="count", window?:string) {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) metrics.push({name,value,unit,window});
}

export async function analytics(fetcher:Transport, kind:DestinationKind, access:string, id:string, target:string,
  publishedAt:Date, reel = false): Promise<Metric[]> {
  const m:Metric[] = [];
  const headers = bearer(access);
  const key = encodeURIComponent(id);
  switch(kind) {
    case "youtube": {
      const end = new Date().toISOString().slice(0,10);
      const start = publishedAt.toISOString().slice(0,10);
      const resp = await json<{columnHeaders?:{name:string}[];rows?:number[][]}>(fetcher,
        query("https://youtubeanalytics.googleapis.com/v2/reports",{ids:"channel=="+target,startDate:start,endDate:end,
          metrics:"views,estimatedMinutesWatched,likes,comments",filters:"video=="+id}),{headers});
      const row = resp.rows?.[0];
      for (const [i,col] of (resp.columnHeaders ?? []).entries()) metric(m,col.name,row?.[i],col.name === "estimatedMinutesWatched" ? "minutes" : "count",start+" to "+end);
      break;
    }
    case "linkedin_member": {
      if (process.env.SOCIAL_LINKEDIN_MEMBER_ANALYTICS !== "true") throw new SocialError("LinkedIn member analytics access is not enabled.");
      const fields = ["IMPRESSION","REACTION","COMMENT","RESHARE"];
      const entity=id.startsWith("urn:li:ugcPost:")?"ugc":"share";
      for (const type of fields) {
        const r = await json<{elements?:{count:number}[]}>(fetcher,
          LINKEDIN+"/memberCreatorPostAnalytics?q=entity&entity=("+entity+":"+key+")&queryType="+type+"&aggregation=TOTAL",
          {headers:linkedinHeaders(access)});
        metric(m,type,r.elements?.[0]?.count);
      }
      break;
    }
    case "linkedin_page": {
      const field = id.startsWith("urn:li:ugcPost:") ? "ugcPosts" : "shares";
      const r = await json<{elements?:{totalShareStatistics?: Record<string,number>}[]}>(fetcher,
        query(LINKEDIN+"/organizationalEntityShareStatistics",{q:"organizationalEntity",organizationalEntity:target,
          [field+"[0]"]:id}),{headers:linkedinHeaders(access)});
      const native = r.elements?.[0]?.totalShareStatistics ?? {};
      for (const name of ["impressionCount","uniqueImpressionsCount","clickCount","likeCount","commentCount","shareCount"]) metric(m,name,native[name]);
      break;
    }
    case "facebook_page": {
      if (reel) {
        const r = await json<{data?:{name:string; values?:{value:number}[]}[]}>(fetcher,
          query(facebookGraph+"/"+key+"/video_insights",{metric:"total_video_views,total_video_view_total_time"}),{headers});
        for (const item of r.data ?? []) metric(m,item.name,item.values?.[0]?.value,item.name === "total_video_view_total_time" ? "milliseconds" : "count");
      } else {
        const r = await json<{reactions?:{summary?:{total_count:number}};comments?:{summary?:{total_count:number}};shares?:{count:number}}>(
          fetcher,query(facebookGraph+"/"+key,{fields:"reactions.limit(0).summary(true),comments.limit(0).summary(true),shares"}),{headers});
        metric(m,"reactions",r.reactions?.summary?.total_count); metric(m,"comments",r.comments?.summary?.total_count);
        metric(m,"shares",r.shares?.count);
      }
      break;
    }
    case "x": {
      if (process.env.SOCIAL_X_ANALYTICS_ENABLED !== "true") throw new SocialError("X reporting is disabled until an API spending limit is set.");
      const recent = +publishedAt > Date.now()-30*86400_000;
      const r = await json<{data?:{public_metrics?:Record<string,number>;non_public_metrics?:Record<string,number>}}>(fetcher,
        query(X+"/tweets/"+key,{"tweet.fields":recent?"public_metrics,non_public_metrics":"public_metrics"}),{headers});
      for (const [name,v] of Object.entries({...r.data?.public_metrics,...r.data?.non_public_metrics})) metric(m,name,v);
      break;
    }
    case "facebook_profile": break;
  }
  return m;
}
