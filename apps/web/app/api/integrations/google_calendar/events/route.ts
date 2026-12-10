import type { NextRequest } from "next/server";
import { badRequest } from "@/lib/server/errors";
import { integrationCalendarEvents, integrationFailure, integrationJson, requestIdentity } from "@/lib/server/workspace-integrations";

export async function POST(req: NextRequest) {
  try {
    const identity = await requestIdentity(req);
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return badRequest("integration_calendar", "Send a calendar_id, from, and to.");
    }
    return integrationJson(await integrationCalendarEvents(identity, body, req.headers.has("x-titan-mcp")));
  } catch (error) {
    return integrationFailure(error);
  }
}
