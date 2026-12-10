import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { INTEGRATIONS, integrationProvider, type IntegrationProvider } from "@/lib/integrations";
import { decryptSecret, encryptSecret } from "@/lib/server/crypto";
import { db } from "@/lib/server/db";
import { apiError, serverError } from "@/lib/server/errors";
import { getRefreshTokenFromRequest, getSessionFromRequest, verifyToken } from "@/lib/server/jwt";
import {
  IntegrationError, integrationConfigured, readGoogleCalendarEvents, readProviderPreview, refreshAuthorization, type IntegrationCredentials,
} from "@/lib/server/integration-providers";

export type IntegrationIdentity = { workspaceId: string; userId: string };

async function activeIdentity(userId: string | null, workspaceId: string | null): Promise<IntegrationIdentity> {
  if (!userId || !workspaceId || !await db.user.findFirst({ where: { id: userId, workspaceId, status: "ACTIVE" }, select: { id: true } })) {
    throw new IntegrationError(401, "unauthorized", "Sign in to use workspace integrations.");
  }
  return { userId, workspaceId };
}

export function requestIdentity(req: NextRequest) {
  return activeIdentity(req.headers.get("x-user-id"), req.headers.get("x-workspace-id"));
}

export async function browserIdentity(req: NextRequest) {
  const access = await getSessionFromRequest(req);
  if (access?.type === "access") return activeIdentity(access.sub, access.ws);
  const token = getRefreshTokenFromRequest(req);
  const refresh = token ? await verifyToken(token) : null;
  if (refresh?.type === "refresh") return activeIdentity(refresh.sub, refresh.ws);
  throw new IntegrationError(401, "unauthorized", "Sign in again to complete the connection.");
}

export function getProvider(value: string) {
  const provider = integrationProvider(value);
  if (!provider) throw new IntegrationError(404, "integration_provider", "Unknown integration provider.");
  return provider;
}

function recordKey(identity: IntegrationIdentity, provider: IntegrationProvider) {
  return { workspaceId_userId_provider: { ...identity, provider } };
}

export function integrationJson(value: unknown) {
  return NextResponse.json(value, { headers: { "Cache-Control": "private, no-store" } });
}

export function integrationFailure(error: unknown) {
  if (error instanceof IntegrationError) return apiError(error.status, error.code, error.message);
  return serverError("The integration request could not be completed.");
}

export function requireBrowserWrite(req: NextRequest) {
  // Normal browser writes carry Origin. MCP has no route to connection settings.
  const origin = req.headers.get("origin");
  const expected = process.env.NEXT_PUBLIC_APP_URL ? new URL(process.env.NEXT_PUBLIC_APP_URL).origin : req.nextUrl.origin;
  if (origin && origin !== expected) throw new IntegrationError(403, "integration_origin", "Open this action from TitanOS.");
}

export async function listIntegrations(identity: IntegrationIdentity, mcp: boolean) {
  const rows = await db.workspaceIntegration.findMany({
    where: { ...identity, ...(mcp ? { allowMcp: true } : {}) },
    select: { provider: true, accountLabel: true, allowMcp: true },
  });
  return (Object.keys(INTEGRATIONS) as IntegrationProvider[]).flatMap((provider) => {
    const stored = rows.find((row) => row.provider === provider);
    if (mcp && !stored) return [];
    return [{ provider, configured: integrationConfigured(provider), connected: !!stored, account: stored?.accountLabel ?? null, allow_mcp: stored?.allowMcp ?? false }];
  });
}

export async function saveIntegration(
  identity: IntegrationIdentity, provider: IntegrationProvider, credential: IntegrationCredentials, accountLabel: string | null,
) {
  const fields = { credentialsEnc: encryptSecret(JSON.stringify(credential)), accountLabel, allowMcp: false };
  await db.workspaceIntegration.upsert({
    where: recordKey(identity, provider),
    create: { ...identity, provider, ...fields },
    update: fields,
  });
}

export async function setIntegrationMcp(identity: IntegrationIdentity, provider: IntegrationProvider, allowMcp: boolean) {
  const result = await db.workspaceIntegration.updateMany({
    where: { ...identity, provider }, data: { allowMcp },
  });
  if (!result.count) throw new IntegrationError(404, "integration_connection", "Connect the provider before changing access.");
}

export async function disconnectIntegration(identity: IntegrationIdentity, provider: IntegrationProvider) {
  await db.workspaceIntegration.deleteMany({ where: { ...identity, provider } });
}

function checkAccess<T extends { allowMcp: boolean }>(row: T | null, mcp: boolean): T {
  if (!row) throw new IntegrationError(404, "integration_connection", "Connect this provider in Workspace integrations.");
  if (mcp && !row.allowMcp) {
    throw new IntegrationError(403, "integration_mcp_disabled", "Enable MCP access for this connection in Workspace integrations.");
  }
  return row;
}

function decode(row: { credentialsEnc: string }): IntegrationCredentials {
  return JSON.parse(decryptSecret(row.credentialsEnc)) as IntegrationCredentials;
}

function needsRefresh(credentials: IntegrationCredentials) {
  return credentials.expiresAt !== null && credentials.expiresAt <= Date.now() + 60_000;
}

async function accessToken(identity: IntegrationIdentity, provider: IntegrationProvider, mcp: boolean) {
  const where = recordKey(identity, provider);
  const row = checkAccess(await db.workspaceIntegration.findUnique({ where }), mcp);
  const current = decode(row);
  if (!needsRefresh(current)) return current.accessToken;

  // Rotating refresh tokens can be used once. Serialize refreshes for this
  // connection and re-read it after the lock, including its current MCP grant.
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 FROM "workspace_integration"
      WHERE "workspace_id" = ${identity.workspaceId} AND "user_id" = ${identity.userId} AND "provider" = ${provider}
      FOR UPDATE`;
    const locked = checkAccess(await tx.workspaceIntegration.findUnique({ where }), mcp);
    const previous = decode(locked);
    if (!needsRefresh(previous)) return previous.accessToken;
    const refreshed = await refreshAuthorization(provider, previous);
    await tx.workspaceIntegration.update({ where, data: { credentialsEnc: encryptSecret(JSON.stringify(refreshed)) } });
    return refreshed.accessToken;
  }, { timeout: 15_000 });
}

function checkResource(resource: string) {
  if (resource.length > 250 || resource === "." || resource === "..") {
    throw new IntegrationError(400, "integration_resource", "Choose a resource from the provider preview.");
  }
}

export async function previewIntegration(
  identity: IntegrationIdentity, provider: IntegrationProvider, resource: string | null, mcp: boolean,
) {
  if (resource) checkResource(resource);
  return readProviderPreview(provider, await accessToken(identity, provider, mcp), resource);
}

const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

export async function integrationCalendarEvents(
  identity: IntegrationIdentity, input: { calendar_id?: unknown; from?: unknown; to?: unknown }, mcp: boolean,
) {
  const { calendar_id: calendar, from, to } = input;
  if (typeof calendar !== "string" || !calendar.trim()) {
    throw new IntegrationError(400, "integration_calendar", "Choose a Google calendar.");
  }
  checkResource(calendar.trim());
  const start = typeof from === "string" && TIMESTAMP.test(from) ? Date.parse(from) : NaN;
  const end = typeof to === "string" && TIMESTAMP.test(to) ? Date.parse(to) : NaN;
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start || end - start > 43 * 86400_000) {
    throw new IntegrationError(400, "integration_calendar_range", "Choose an ordered date range of at most 43 days with time zone offsets.");
  }
  const token = await accessToken(identity, "google_calendar", mcp);
  return readGoogleCalendarEvents(token, calendar.trim(), new Date(start).toISOString(), new Date(end).toISOString(),
    mcp ? 25 : 100);
}
