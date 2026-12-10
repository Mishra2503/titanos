import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { db } from "@/lib/server/db";
import { getSessionFromRequest } from "@/lib/server/jwt";
import { browserIdentity } from "@/lib/server/workspace-integrations";
import { IntegrationError } from "@/lib/server/integration-providers";
import { SocialError } from "./contract";
import { socialEnabled, socialOrigin } from "./oauth";

class AccessError extends Error {
  constructor(message: string, public status: number) { super(message); }
}
export async function socialAccess(req: NextRequest, owner = false, callback = false) {
  if (!socialEnabled()) throw new AccessError("Multiplatform publishing is disabled.", 404);
  const session = callback ? await browserIdentity(req) : await getSessionFromRequest(req);
  const identity = session && "userId" in session
    ? session
    : session?.type === "access" ? {userId: session.sub, workspaceId: session.ws} : null;
  if (!identity) throw new AccessError("Sign in to use publishing.",401);
  const row = await db.user.findFirst({where:{id:identity.userId,workspaceId:identity.workspaceId,status:"ACTIVE"}, select:{role:true}});
  if (!row) throw new AccessError("Sign in to use publishing.",401);
  if (owner && row.role !== "OWNER") throw new AccessError("Only workspace owners can connect or publish to accounts.",403);
  return {...identity,owner:row.role === "OWNER"};
}

export function sameOrigin(req: NextRequest) {
  if (req.headers.get("origin") !== socialOrigin()) throw new AccessError("Open this action from TitanOS.",403);
}

export function socialJson(data: unknown,status=200) {
  return NextResponse.json(data,{status,headers:{"Cache-Control":"no-store"}});
}
export function socialFailure(err: unknown) {
  if (err instanceof AccessError || err instanceof IntegrationError) return socialJson({error:{message:err.message}},err.status);
  if (err instanceof SocialError) return socialJson({error:{message:err.message}},400);
  return socialJson({error:{message:"TitanOS could not complete the publishing request."}},500);
}

export async function readInput(req: NextRequest): Promise<Record<string,unknown>> {
  if (Number(req.headers.get("content-length")) > 128_000) throw new SocialError("This publishing request is too large.");
  const raw = await req.text();
  if (raw.length > 128_000) throw new SocialError("This publishing request is too large.");
  try {
    const val: unknown = JSON.parse(raw);
    if (val && typeof val === "object" && !Array.isArray(val)) return val as Record<string,unknown>;
  } catch { /* The response must not include user data. */ }
  throw new SocialError("Send a valid publishing request.");
}
