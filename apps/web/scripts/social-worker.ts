import {setTimeout as delay} from "node:timers/promises";
import {socialEnabled} from "../lib/server/social/oauth";

async function main() {
  if (!socialEnabled()) throw new Error("Set SOCIAL_PUBLISH_ENABLED=true for the social worker.");
  process.env.TITANOS_DEDICATED_DB_POOL="1";
  const {db}=await import("../lib/server/db");
  const {socialTick}=await import("../lib/server/social/worker");
  let stopping=false;
  const sleep=new AbortController();
  const stop=()=>{stopping=true;sleep.abort();};
  process.once("SIGTERM",stop);
  process.once("SIGINT",stop);
  try {
    await db.$connect();
    console.log("[social-worker] polling PostgreSQL");
    while (!stopping) {
      try { await socialTick(); }
      catch { console.error("[social-worker] a tick failed; the worker will retry"); }
      if (!stopping) await delay(4000,undefined,{signal:sleep.signal}).catch(()=>undefined);
    }
  } finally { await db.$disconnect(); }
}

void main().catch(()=>{
  console.error("[social-worker] could not start; check its configuration and database access");
  process.exitCode=1;
});
