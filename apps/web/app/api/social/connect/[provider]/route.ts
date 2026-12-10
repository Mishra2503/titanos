import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/server/db";
import { socialAccess, socialFailure } from "@/lib/server/social/access";
import { isProvider, SocialError } from "@/lib/server/social/contract";
import { authorizationUrl, digest, nonce, socialConfigured } from "@/lib/server/social/oauth";

export async function GET(req:NextRequest, {params}:{params:Promise<{provider:string}>}) {
  try {
    const actor=await socialAccess(req,true);
    const {provider}=await params;
    if (!isProvider(provider) || !socialConfigured(provider)) throw new SocialError("This provider is not configured.");
    const state=nonce(), verifier=nonce();
    const url=authorizationUrl(provider,state,verifier);
    await db.$transaction([
      db.socialAuthorization.deleteMany({where:{workspaceId:actor.workspaceId,expiresAt:{lt:new Date()}}}),
      db.socialAuthorization.create({data:{workspaceId:actor.workspaceId,userId:actor.userId,provider,
        digest:digest(state),verifier,expiresAt:new Date(Date.now()+10*60_000)}}),
    ]);
    return NextResponse.redirect(url,303);
  } catch(e) { return socialFailure(e); }
}
