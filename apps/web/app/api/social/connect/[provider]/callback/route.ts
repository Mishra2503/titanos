import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/server/db";
import { encryptSecret } from "@/lib/server/crypto";
import { socialAccess, socialFailure } from "@/lib/server/social/access";
import { isProvider, SocialError } from "@/lib/server/social/contract";
import { completeOAuth, digest, discover, socialOrigin } from "@/lib/server/social/oauth";
import { lockSocialRoster, parseRoster, requireRosterMatches } from "@/lib/server/social/roster";

export async function GET(req:NextRequest, {params}:{params:Promise<{provider:string}>}) {
  try {
    const actor=await socialAccess(req,true,true);
    const {provider}=await params;
    if (!isProvider(provider)) throw new SocialError("Unknown provider.");
    const target=new URL("/publishing",socialOrigin());
    try {
      const state=req.nextUrl.searchParams.get("state"), code=req.nextUrl.searchParams.get("code");
      if (!state || !/^[A-Za-z0-9_-]{43}$/.test(state)) throw new SocialError("Connection state expired.");
      const saved=await db.socialAuthorization.findFirst({where:{
        digest:digest(state),workspaceId:actor.workspaceId,userId:actor.userId,provider,expiresAt:{gt:new Date()},
      }});
      if (!saved || !(await db.socialAuthorization.deleteMany({where:{digest:saved.digest,expiresAt:{gt:new Date()}}})).count) {
        throw new SocialError("Connection state expired.");
      }
      if (!code || req.nextUrl.searchParams.has("error")) throw new SocialError("Connection was cancelled.");
      const grants=await discover(fetch,provider,await completeOAuth(fetch,provider,code,saved.verifier));
      // Multiple Page destinations may share the member grant. Store a common ciphertext
      // so a refresh can update the same grant for all of those destinations at once.
      await db.$transaction(async tx => {
        const workspaceId=actor.workspaceId;
        await lockSocialRoster(tx,workspaceId);
        const workspace=await tx.workspace.findUniqueOrThrow({where:{id:workspaceId},select:{socialRoster:true}});
        let selected=grants;
        if (workspace.socialRoster !== null) {
          const roster=parseRoster(workspace.socialRoster);
          const matches=requireRosterMatches(roster,grants);
          for (const {index,grant} of matches) {
            const entry=roster[index];
            if (!entry.externalId) roster[index]={...entry,externalId:grant.id};
            const otherIds=[entry.externalId,...(entry.alternateIds??[])].filter((id):id is string=>!!id&&id!==grant.id);
            if (otherIds.length) await tx.socialDestination.updateMany({
              where:{workspaceId,kind:grant.kind,externalId:{in:otherIds},disabledAt:null},
              data:{disabledAt:new Date(),credential:null,metricsDueAt:null,metricsStatus:"reconnect"},
            });
          }
          await tx.workspace.update({where:{id:workspaceId},data:{socialRoster:roster}});
          selected=matches.map(match=>match.grant);
        }
        const credentials=new Map<string,string>();
        for (const grant of selected) {
          const secret=JSON.stringify(grant.credentials);
          let credential=credentials.get(secret);
          if (!credential) {
            credential=encryptSecret(secret);
            credentials.set(secret,credential);
          }
          await tx.socialDestination.upsert({
            where:{workspaceId_kind_externalId:{workspaceId,kind:grant.kind,externalId:grant.id}},
            create:{workspaceId,kind:grant.kind,externalId:grant.id,label:grant.label,provider,credential,metricsDueAt:new Date()},
            update:{label:grant.label,provider,credential,disabledAt:null,connectedAt:new Date(),metricsDueAt:new Date()},
          });
        }
      });
      target.searchParams.set("connection","connected");
    } catch {
      target.searchParams.set("connection","failed");
    }
    const result=NextResponse.redirect(target,303);
    result.headers.set("Cache-Control","no-store");
    result.headers.set("Referrer-Policy","no-referrer");
    return result;
  } catch(e) { return socialFailure(e); }
}
