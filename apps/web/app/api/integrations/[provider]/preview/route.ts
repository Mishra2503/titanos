import type { NextRequest } from "next/server";
import { badRequest } from "@/lib/server/errors";
import { getProvider, integrationFailure, integrationJson, previewIntegration, requestIdentity } from "@/lib/server/workspace-integrations";

export async function POST(req: NextRequest, { params }: { params: Promise<{ provider: string }> }) {
  try {
    const identity = await requestIdentity(req);
    const provider = getProvider((await params).provider);
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body) ||
      (body.resource_id != null && typeof body.resource_id !== "string")) {
      return badRequest("integration_resource", "Send an optional resource_id string.");
    }
    return integrationJson(await previewIntegration(identity, provider, body.resource_id?.trim() || null, req.headers.has("x-titan-mcp")));
  } catch (error) {
    return integrationFailure(error);
  }
}
