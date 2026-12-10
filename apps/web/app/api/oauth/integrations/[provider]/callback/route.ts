import { timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { decryptSecret } from "@/lib/server/crypto";
import { callbackPath, completeAuthorization, IntegrationError, providerOrigin } from "@/lib/server/integration-providers";
import { browserIdentity, getProvider, integrationFailure, saveIntegration } from "@/lib/server/workspace-integrations";

export async function GET(req: NextRequest, { params }: { params: Promise<{ provider: string }> }) {
  try {
    const provider = getProvider((await params).provider);
    const origin = providerOrigin();
    const target = new URL("/settings/integrations", origin);
    target.searchParams.set("provider", provider);

    try {
      const cookie = req.cookies.get("titan.integration")?.value;
      const query = req.nextUrl.searchParams;
      const state = query.get("state") ?? "";
      const code = query.get("code");
      if (!cookie || !/^[A-Za-z0-9_-]{43}$/.test(state)) throw new Error("invalid state");
      const saved = JSON.parse(decryptSecret(cookie));
      const identity = await browserIdentity(req);
      if (saved.provider !== provider || saved.userId !== identity.userId || saved.workspaceId !== identity.workspaceId ||
        typeof saved.expiresAt !== "number" || saved.expiresAt < Date.now() || typeof saved.verifier !== "string" ||
        typeof saved.state !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(saved.state) ||
        !timingSafeEqual(Buffer.from(saved.state), Buffer.from(state))) throw new Error("invalid state");

      if (query.has("error") || !code) {
        target.searchParams.set("status", "denied");
      } else {
        const { grant, account } = await completeAuthorization(provider, code, saved.verifier);
        await saveIntegration(identity, provider, grant, account);
        target.searchParams.set("status", "connected");
      }
    } catch (error) {
      target.searchParams.set("status", error instanceof IntegrationError ? error.code : "failed");
    }

    const response = NextResponse.redirect(target, 303);
    response.headers.set("Cache-Control", "no-store");
    response.headers.set("Referrer-Policy", "no-referrer");
    response.cookies.set("titan.integration", "", {
      path: callbackPath(provider), httpOnly: true, sameSite: "lax", secure: origin.startsWith("https:"), maxAge: 0,
    });
    return response;
  } catch (error) {
    return integrationFailure(error);
  }
}
