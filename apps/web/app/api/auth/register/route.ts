/**
 * POST /api/auth/register
 * Bootstrap endpoint - creates the first OWNER and workspace.
 * Fails if any workspace already exists (one-time setup only).
 */
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/server/db";
import { hashPassword, createAccessToken, createRefreshToken, setAuthCookies } from "@/lib/server/auth";
import { badRequest, serverError } from "@/lib/server/errors";
import { applySocialRoster, readRoster } from "@/lib/server/social/roster";

export async function POST(req: NextRequest) {
  try {
    const { email, password, workspace_name } = await req.json();

    if (typeof email!=="string" || !email.trim() || typeof password!=="string" ||
        (workspace_name!=null && typeof workspace_name!=="string")) {
      return badRequest("missing_fields", "email and password are required");
    }
    if (password.length < 8) return badRequest("weak_password", "Password must be at least 8 characters");
    if (await db.workspace.findFirst({select:{id:true}})) {
      return badRequest("already_setup", "This instance is already set up. Use the invite flow to add users.");
    }

    const ownerEmail = email.toLowerCase().trim();
    const passwordHash = await hashPassword(password);
    const rosterPath = process.env.SOCIAL_BOOTSTRAP_ROSTER_FILE;
    const user = await db.$transaction(async tx => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext('titanos-first-workspace'))::text`;
      if (await tx.workspace.findFirst({select:{id:true}})) return null;
      const roster = rosterPath ? await readRoster(rosterPath) : null;
      const workspace = await tx.workspace.create({
        data: { name: workspace_name?.trim() || "Aifluencee Content Hub" },
      });
      if (roster) await applySocialRoster(tx,workspace.id,roster);
      return tx.user.create({data:{
        workspaceId:workspace.id,email:ownerEmail,passwordHash,role:"OWNER",status:"ACTIVE",
      }});
    });
    if (!user) return badRequest("already_setup", "This instance is already set up. Use the invite flow to add users.");

    const tokenPayload = { sub: user.id, ws: user.workspaceId, role: user.role };
    const [access, refresh] = await Promise.all([
      createAccessToken(tokenPayload),
      createRefreshToken(tokenPayload),
    ]);

    await setAuthCookies(access, refresh);
    return NextResponse.json({ id: user.id, email: user.email, role: user.role, workspace_id: user.workspaceId }, { status: 201 });
  } catch (e) {
    console.error("[register]", e);
    return serverError();
  }
}
