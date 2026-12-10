import type { NextRequest } from "next/server";
import { badRequest } from "@/lib/server/errors";
import {
  disconnectIntegration, getProvider, integrationFailure, integrationJson, requestIdentity, requireBrowserWrite, setIntegrationMcp,
} from "@/lib/server/workspace-integrations";

type Context = { params: Promise<{ provider: string }> };

export async function PATCH(req: NextRequest, { params }: Context) {
  try {
    requireBrowserWrite(req);
    const provider = getProvider((await params).provider);
    const identity = await requestIdentity(req);
    const body = await req.json().catch(() => null);
    if (typeof body?.allow_mcp !== "boolean") return badRequest("integration_preferences", "Choose whether to allow MCP access.");
    await setIntegrationMcp(identity, provider, body.allow_mcp);
    return integrationJson({ allow_mcp: body.allow_mcp });
  } catch (error) {
    return integrationFailure(error);
  }
}

export async function DELETE(req: NextRequest, { params }: Context) {
  try {
    requireBrowserWrite(req);
    await disconnectIntegration(await requestIdentity(req), getProvider((await params).provider));
    return new Response(null, { status: 204 });
  } catch (error) {
    return integrationFailure(error);
  }
}
