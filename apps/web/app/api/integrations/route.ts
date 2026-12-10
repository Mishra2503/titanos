import type { NextRequest } from "next/server";
import { integrationFailure, integrationJson, listIntegrations, requestIdentity } from "@/lib/server/workspace-integrations";

export async function GET(req: NextRequest) {
  try {
    const integrations = await listIntegrations(await requestIdentity(req), req.headers.has("x-titan-mcp"));
    return integrationJson({ integrations });
  } catch (error) {
    return integrationFailure(error);
  }
}
