import { randomBytes } from "node:crypto";
import type { NextRequest } from "next/server";
import { encryptSecret } from "@/lib/server/crypto";
import { authorizationUrl, callbackPath, IntegrationError, integrationConfigured, providerOrigin } from "@/lib/server/integration-providers";
import { getProvider, integrationFailure, integrationJson, requestIdentity, requireBrowserWrite } from "@/lib/server/workspace-integrations";

export async function POST(req: NextRequest, { params }: { params: Promise<{ provider: string }> }) {
  try {
    requireBrowserWrite(req);
    const identity = await requestIdentity(req);
    const provider = getProvider((await params).provider);
    if (!integrationConfigured(provider)) {
      throw new IntegrationError(503, "integration_setup", "Configure the provider OAuth client and encryption key on the server.");
    }
    const state = randomBytes(32).toString("base64url");
    const verifier = randomBytes(32).toString("base64url");
    const ttl = 600;
    const response = integrationJson({ authorization_url: authorizationUrl(provider, state, verifier) });
    response.cookies.set("titan.integration", encryptSecret(JSON.stringify({
      ...identity, provider, state, verifier, expiresAt: Date.now() + ttl * 1000,
    })), {
      path: callbackPath(provider), httpOnly: true, sameSite: "lax", secure: providerOrigin().startsWith("https:"), maxAge: ttl,
    });
    return response;
  } catch (error) {
    return integrationFailure(error);
  }
}
