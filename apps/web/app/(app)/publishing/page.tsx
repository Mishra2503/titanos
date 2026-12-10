"use client";

import Link from "next/link";
import {useEffect,useRef,useState} from "react";
import {ApiError,apiFetch} from "@/lib/api";

type Destination={id:string;kind:string;provider:string;label:string;disabledAt:string|null;
  metrics?:{name:string;value:number;unit:string;window?:string}[]|null;metricsAt?:string|null;metricsStatus?:string};
type Draft={id:string;title:string;body:string;caption:string|null};
type Media={id:string;name:string;type:string};
type Post={id:string;status:string;runAt:string;publishedAt:string|null;publicUrl:string|null;error:string|null;
  mediaAssetId:string|null;content:{title:string;caption:string;script:string};
  destination:Destination;metrics:{name:string;value:number;unit:string;window?:string}[]|null;metricsStatus:string;metricsAt:string|null};
type Panel={owner:boolean;aiEnabled:boolean;destinations:Destination[];posts:Post[];providers:string[];media:Media[];scripts:Draft[];
  profileUrl:string|null;roster:{label:string;kind:string;provider:string;profileUrl:string;connected:Destination|null}[]|null};
type Approval={requestKey:string;title:string;script:string;runAt:string|null;
  visibility:string;madeForKids:boolean|null;targets:{id:string;caption:string;label:string;kind:string;mediaId:string|null;mediaName:string}[]};

const providers:Record<string,string>={youtube:"YouTube",linkedin:"LinkedIn",facebook:"Facebook Pages",x:"X"};
const status:Record<string,string>={queued:"Scheduled",running:"Sending",published:"Sent to provider",uncertain:"Check provider before retrying",
  manual:"Finish on Facebook",confirmed:"Confirmed manually",failed:"Failed",reconnect:"Reconnect required",cancelled:"Cancelled"};
const metricState:Record<string,string>={pending:"Waiting for reporting",reconnect:"Reconnect for reporting",
  unavailable:"Reporting unavailable with current access",unsupported:"Reporting unavailable",delayed:"Reporting delayed"};
const button="inline-flex items-center rounded-lg border border-charcoal-600 px-3 py-2 text-sm font-medium hover:bg-charcoal-700 disabled:opacity-50";
const primary="inline-flex items-center rounded-lg bg-lime px-4 py-2 text-sm font-semibold text-white disabled:opacity-50";
const field="mt-1 block w-full rounded-lg border border-charcoal-600 bg-white px-3 py-2 text-sm";
const section="rounded-xl border border-charcoal-700 bg-charcoal-800 p-5";

function err(e:unknown) { return e instanceof ApiError || e instanceof Error ? e.message : "Try again."; }
function date(value:string) {return new Date(value).toLocaleString([], {dateStyle:"medium",timeStyle:"short"});}
function request<T>(path:string,method:string,payload:unknown,timeout?:number) {
  return apiFetch<T>(path,{method,body:JSON.stringify(payload)},timeout);
}

async function upload(file:File) {
  const grant=await request<{url:string;ticket:string;type:string;local?:boolean}>("/api/social/upload","POST",
    {action:"start",filename:file.name,size:file.size});
  const response=await fetch(grant.url,{method:"PUT",headers:{"Content-Type":grant.type,"If-None-Match":"*",
    ...(grant.local?{"X-Titan-Upload-Ticket":grant.ticket}:{})},body:file,
    signal:AbortSignal.timeout(20*60_000)});
  if (!response.ok) {
    const detail=grant.local ? await response.json().catch(()=>null) : null;
    throw new Error(detail?.error?.message??"Storage rejected the upload. Check the file and try again.");
  }
  return request<{id:string}>("/api/social/upload","POST",{action:"complete",ticket:grant.ticket});
}

export default function Publishing() {
  const [data,setData]=useState<Panel|null>(null);
  const [issue,setIssue]=useState("");
  const [notice,setNotice]=useState("");
  const [busy,setBusy]=useState(false);
  const [title,setTitle]=useState("");
  const [script,setScript]=useState("");
  const [caption,setCaption]=useState("");
  const [brief,setBrief]=useState("");
  const [mediaId,setMediaId]=useState("");
  const [selected,setSelected]=useState<string[]>([]);
  const [variants,setVariants]=useState<Record<string,string>>({});
  const [mediaVariants,setMediaVariants]=useState<Record<string,string>>({});
  const [runAt,setRunAt]=useState("");
  const [visibility,setVisibility]=useState("");
  const [kids,setKids]=useState("");
  const [review,setReview]=useState<Approval|null>(null);
  const [personalLinks,setPersonalLinks]=useState<Record<string,string>>({});
  const [reconciliations,setReconciliations]=useState<Record<string,string>>({});
  const reviewHeading=useRef<HTMLHeadingElement>(null);

  async function load() {setData(await apiFetch<Panel>("/api/social"));}
  useEffect(()=>{
    const param=new URLSearchParams(window.location.search).get("connection");
    if (param==="connected") setNotice("Account connected.");
    if (param==="failed") setIssue("Connection failed. Check provider permissions and try again.");
    if (param) window.history.replaceState(null,"",window.location.pathname);
    void load().catch(e=>setIssue(err(e)));
    const timer=window.setInterval(()=>{void load().catch(()=>undefined);},20000);
    return ()=>window.clearInterval(timer);
  },[]);
  useEffect(()=>{if (review) reviewHeading.current?.focus();},[review]);

  async function act(work:()=>Promise<void>) {
    setBusy(true);setIssue("");setNotice("");
    try {await work();}
    catch(e) {setIssue(err(e));}
    finally {setBusy(false);}
  }

  function action(action:string,id:string,url?:string) {
    return act(async()=>{await request("/api/social","PATCH",{action,id,url});await load();});
  }

  function useScript(draft:Draft) {
    setTitle(draft.title);setScript(draft.body);setCaption(draft.caption??"");setReview(null);
  }

  function draft(action:string) {
    return act(async()=>{
      const value=await request<Draft>("/api/social/draft","POST",{action,title,script,caption,brief},65_000);
      useScript(value);await load();setNotice("Script saved to the workspace.");
    });
  }

  function preview() {
    if (!data) return;
    const targets=data.destinations.filter(d=>!d.disabledAt&&selected.includes(d.id));
    if (!targets.length) {setIssue("Select at least one destination.");return;}
    const scheduled=runAt?new Date(runAt):null;
    if(scheduled && !Number.isFinite(+scheduled)){setIssue("Choose a valid scheduled time.");return;}
    setIssue("");
    setReview({requestKey:crypto.randomUUID(),title,script,
      runAt:scheduled?.toISOString()??null,visibility,madeForKids:kids==="yes"?true:kids==="no"?false:null,
      targets:targets.map(d=>{
        const targetMedia=mediaVariants[d.id]??mediaId;
        return {id:d.id,label:d.label,kind:d.kind,caption:variants[d.id]??caption,mediaId:targetMedia||null,
          mediaName:data.media.find(m=>m.id===targetMedia)?.name??"Text only"};
      })});
  }

  const active=data?.destinations.filter(d=>!d.disabledAt)??[];
  const selectedDestinations=active.filter(d=>selected.includes(d.id));
  const needsAudience=selectedDestinations.some(d=>d.kind==="youtube");
  const manualOnly=selectedDestinations.length>0&&selectedDestinations.every(d=>d.kind==="facebook_profile");
  const replaceReview=()=>setReview(null);

  return <main className="mx-auto max-w-screen-xl space-y-6">
    <header><h1 className="text-2xl font-semibold">Multiplatform publishing</h1>
      <p className="mt-1 text-sm text-ink-muted">Prepare one draft, review each destination, and track it after publishing.</p></header>
    {issue && <p role="alert" className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-800">{issue}</p>}
    {notice && <p role="status" className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800">{notice}</p>}
    {!data&&!issue && <p role="status">Loading publishing workspace…</p>}
    {data && <>
      <section className={section} aria-labelledby="social-accounts">
        <h2 id="social-accounts" className="font-semibold">Accounts</h2>
        {data.owner && <div className="mt-3 flex flex-wrap gap-2">
          {Object.entries(providers).map(([id,label])=>data.providers.includes(id)
            ? <a key={id} href={"/api/social/connect/"+id} className={button}>Connect {label}</a>
            : <span key={id} className="rounded-lg bg-charcoal px-3 py-2 text-sm text-ink-muted">{label} setup required</span>)}
          {(!data.roster||data.profileUrl)&&!active.some(d=>d.kind==="facebook_profile") && <button type="button" className={button} disabled={busy}
            onClick={()=>void act(async()=>{await request("/api/social","POST",{action:"personal"});await load();})}>
            Add Facebook personal profile
          </button>}
        </div>}
        <ul className="mt-3 divide-y divide-charcoal-700">
          {active.map(d=><li key={d.id} className="space-y-2 py-2 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
            <span><strong>{d.label}</strong> <span className="text-ink-muted">· {d.kind==="facebook_profile"?"Manual sharing":providers[d.provider]??d.provider}</span></span>
            {data.owner && <div className="flex flex-wrap gap-2">
              {d.kind!=="facebook_profile"&&<button className={button} disabled={busy||!data.providers.includes(d.provider)} onClick={()=>void action("refresh-account",d.id)}>
                Sync account insights <span className="sr-only">{d.label}</span></button>}
              <button className={button} disabled={busy} onClick={()=>void act(async()=>{
              await request("/api/social","PATCH",{action:"disconnect",id:d.id});
              setSelected(prev=>prev.filter(id=>id!==d.id));setReview(null);await load();
            })}>Disconnect <span className="sr-only">{d.label}</span></button></div>}
            </div>
            {d.metrics?.length ? <dl className="flex flex-wrap gap-2">{d.metrics.map(m=><div key={m.name} className="rounded-lg bg-charcoal p-2">
              <dt className="text-xs text-ink-muted">{m.name}</dt><dd>{m.value.toLocaleString()}{m.window?" · "+m.window:""}</dd>
            </div>)}</dl> : null}
            {d.kind!=="facebook_profile"&&d.metricsStatus!=="available"&&<p className="text-xs text-ink-muted">{metricState[d.metricsStatus??"pending"]}</p>}
            {d.metricsAt&&<p className="text-xs text-ink-muted">Last checked {date(d.metricsAt)}</p>}
          </li>)}
          {data.roster?.filter(d=>!d.connected).map(d=><li key={d.profileUrl} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
            <a href={d.profileUrl} target="_blank" rel="noreferrer" className="font-semibold underline">{d.label}</a>
            <span className="text-ink-muted">{d.kind==="facebook_profile" ? "Manual sharing disabled" :
              data.providers.includes(d.provider) ? "Awaiting account authorization" : "Provider setup required"}</span>
          </li>)}
        </ul>
        {!active.length&&!data.roster&&<p className="mt-2 text-sm text-ink-muted">No destinations connected yet.</p>}
      </section>
      {data.owner && <section className={section} aria-labelledby="social-composer" onChange={replaceReview}>
        <h2 id="social-composer" className="font-semibold">Compose</h2>
        <div className="mt-4 grid gap-4 lg:grid-cols-2">
          <div className="space-y-3">
            <label className="block text-sm font-medium">Start from a saved script
              <select className={field} value="" onChange={e=>{const d=data.scripts.find(s=>s.id===e.target.value);if(d)useScript(d);}}>
                <option value="">Choose a script</option>{data.scripts.map(s=><option key={s.id} value={s.id}>{s.title}</option>)}
              </select>
            </label>
            {data.aiEnabled && <div>
              <label className="block text-sm font-medium">Brief for a new script
                <textarea className={field} rows={2} maxLength={4000} value={brief} onChange={e=>setBrief(e.target.value)} />
              </label>
              <button className={button+" mt-2"} disabled={busy||!brief.trim()} onClick={()=>void draft("generate")}>Draft script with AI</button>
            </div>}
            <label className="block text-sm font-medium">Title<input className={field} value={title} maxLength={100} onChange={e=>setTitle(e.target.value)}/></label>
            <label className="block text-sm font-medium">Script<textarea className={field} rows={5} value={script} maxLength={30000} onChange={e=>setScript(e.target.value)}/></label>
            <button className={button} disabled={busy||!title.trim()||!script.trim()} onClick={()=>void draft("save")}>Save script</button>
            <label className="block text-sm font-medium">Default caption<textarea className={field} rows={3} value={caption} maxLength={10000} onChange={e=>setCaption(e.target.value)}/></label>
          </div>
          <div className="space-y-3">
            <label className="block text-sm font-medium">Content Library media
              <select className={field} value={mediaId} onChange={e=>setMediaId(e.target.value)}>
                <option value="">No media</option>{data.media.map(m=><option key={m.id} value={m.id}>{m.name}</option>)}
              </select>
            </label>
            <label className="block text-sm font-medium">Upload to the library
              <input className={field} type="file" accept="video/mp4,image/jpeg,image/png" disabled={busy}
                onChange={e=>{const f=e.target.files?.[0];e.target.value="";if(f)void act(async()=>{
                  const media=await upload(f);await load();setMediaId(media.id);setReview(null);
                });}}/>
            </label>
            <fieldset>
              <legend className="text-sm font-semibold">Destinations</legend>
              {active.map(d=><div key={d.id} className="mt-2 rounded-lg border border-charcoal-700 p-2">
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={selected.includes(d.id)} onChange={e=>setSelected(prev=>e.target.checked?[...prev,d.id]:prev.filter(id=>id!==d.id))}/>
                  {d.label}
                </label>
                {selected.includes(d.id)&&<>
                <label className="mt-2 block text-xs text-ink-muted">Caption for {d.label}
                  <textarea className={field} rows={2} maxLength={10000} value={variants[d.id]??caption}
                    onChange={e=>setVariants(prev=>({...prev,[d.id]:e.target.value}))}/>
                </label>
                <label className="mt-2 block text-xs text-ink-muted">Media for {d.label}
                  <select className={field} value={mediaVariants[d.id]??"inherit"} onChange={e=>{
                    const next=e.target.value;
                    setMediaVariants(prev=>{
                      const copy={...prev};
                      if(next==="inherit") delete copy[d.id]; else copy[d.id]=next;
                      return copy;
                    });
                  }}>
                    <option value="inherit">Use default media</option><option value="">Text only</option>
                    {data.media.map(m=><option key={m.id} value={m.id}>{m.name}</option>)}
                  </select>
                </label></>}
              </div>)}
            </fieldset>
            {!manualOnly && <label className="block text-sm font-medium">Schedule (your local time, optional)
              <input className={field} type="datetime-local" value={runAt} onChange={e=>setRunAt(e.target.value)}/>
            </label>}
            {needsAudience && <div className="grid grid-cols-2 gap-2">
              <label className="block text-sm font-medium">YouTube visibility<select className={field} value={visibility} onChange={e=>setVisibility(e.target.value)}>
                <option value="">Choose…</option><option value="private">Private</option><option value="unlisted">Unlisted</option><option value="public">Public</option>
              </select></label>
              <label className="block text-sm font-medium">Made for kids<select className={field} value={kids} onChange={e=>setKids(e.target.value)}>
                <option value="">Choose…</option><option value="yes">Yes</option><option value="no">No</option>
              </select></label>
            </div>}
            <button className={primary} disabled={busy||!selected.length} onClick={preview}>Review posts</button>
          </div>
        </div>
      </section>}
      {data.owner&&review&&<section className={section}>
        <h2 ref={reviewHeading} tabIndex={-1} className="font-semibold">Review before approving</h2>
        <p className="mt-2 text-sm">{review.title||"Untitled"}</p>
        <ul className="my-3 space-y-2">
          {review.targets.map(d=><li key={d.id} className="rounded-lg border border-charcoal-700 p-3 text-sm">
            <strong>{d.label}</strong>
            <p className="text-ink-muted">{d.kind==="facebook_profile"?"Finish posting yourself on Facebook.":review.runAt?date(review.runAt):"Send now"}{d.kind==="youtube"?" · "+(review.visibility||"visibility required"):""} · {d.mediaName}</p>
            <p className="mt-1 whitespace-pre-wrap break-words">{d.caption||"No caption"}</p>
          </li>)}
        </ul>
        <button className={primary} disabled={busy} onClick={()=>void act(async()=>{
          await request("/api/social","POST",{action:"approve",confirmed:true,...review});
          setReview(null);await load();setNotice("Approval saved. Follow progress below.");
        })}>Approve selected posts</button>
      </section>}
      <section className={section}>
        <div className="flex items-center justify-between gap-3"><h2 className="font-semibold">Publishing and insights</h2>
          <button className={button} disabled={busy} onClick={()=>void act(load)}>Refresh</button></div>
        {!data.posts.length&&<p className="mt-2 text-sm text-ink-muted">Approved posts will appear here.</p>}
        <ul className="mt-3 divide-y divide-charcoal-700">
          {data.posts.map(post=><li key={post.id} className="space-y-2 py-4 text-sm">
            <p><strong>{post.content.title||post.content.caption?.slice(0,80)||"Media post"}</strong> · {post.destination.label}</p>
            <p className="text-ink-muted">{status[post.status]??post.status}{post.status==="queued"?" · "+date(post.runAt):""}</p>
            {post.error&&<p className="text-red-800">{post.error}</p>}
            {post.publicUrl&&<a className="text-lime underline" href={post.publicUrl} target="_blank" rel="noreferrer">Open platform post</a>}
            {post.status==="published" && <>
              {post.metrics?.length ? <dl className="flex flex-wrap gap-2">{post.metrics.map(m=><div key={m.name} className="rounded-lg bg-charcoal p-2">
                <dt className="text-xs text-ink-muted">{m.name}{m.window?" · "+m.window:""}</dt>
                <dd>{m.value.toLocaleString()}{m.unit==="count"?"":" "+m.unit}</dd>
              </div>)}</dl> : null}
              {post.metricsStatus!=="available"&&<p className="text-ink-muted">{metricState[post.metricsStatus]??post.metricsStatus}</p>}
              {post.metricsAt&&<p className="text-xs text-ink-muted">Last checked {date(post.metricsAt)}</p>}
            </>}
            {data.owner && <div className="flex flex-wrap items-end gap-2">
              {post.status==="manual"&&!post.destination.disabledAt&&<>
                <button className={button} disabled={busy} onClick={()=>void act(async()=>{
                  await navigator.clipboard.writeText(post.content.caption);setNotice("Caption copied.");
                })}>Copy caption</button>
                {post.mediaAssetId&&<a className={button} href={"/api/social/media/"+post.mediaAssetId}>Download media</a>}
                <a className={button} href={data.profileUrl??"https://www.facebook.com/"} target="_blank" rel="noreferrer">Open Facebook profile</a>
                <label className="text-xs font-medium">Public post link (optional)
                  <input className={field} type="url" value={personalLinks[post.id]??""} onChange={e=>setPersonalLinks(prev=>({...prev,[post.id]:e.target.value}))}/>
                </label>
                <button className={button} disabled={busy} onClick={()=>void action("confirm-personal",post.id,personalLinks[post.id])}>Confirm I posted</button>
              </>}
              {["failed","reconnect"].includes(post.status)&&<button className={button} disabled={busy||!!post.destination.disabledAt} onClick={()=>void action("retry",post.id)}>Retry {post.destination.label}</button>}
              {post.status==="uncertain"&&<>
                <label className="text-xs font-medium">Existing provider post ID
                  <input className={field} value={reconciliations[post.id]??""} maxLength={150}
                    onChange={e=>setReconciliations(prev=>({...prev,[post.id]:e.target.value}))}/>
                </label>
                <button className={button} disabled={busy||!reconciliations[post.id]?.trim()} onClick={()=>void act(async()=>{
                  await request("/api/social","PATCH",{action:"verify-post",id:post.id,externalId:reconciliations[post.id]});
                  await load();setNotice("Matched the existing provider post to this destination.");
                })}>Verify existing post</button>
              </>}
              {["queued","manual","failed","reconnect"].includes(post.status)&&<button className={button} disabled={busy} onClick={()=>void action("cancel",post.id)}>Cancel post</button>}
              {post.status==="published"&&<button className={button} disabled={busy||!!post.destination.disabledAt} onClick={()=>void action("refresh-metrics",post.id)}>Request insights sync</button>}
            </div>}
          </li>)}
        </ul>
      </section>
    </>}
    {!data&&issue&&<Link href="/dashboard" className="text-lime underline">Return to dashboard</Link>}
  </main>;
}
