import { createHash } from "node:crypto";
import type { GoogleCalendarEvents, IntegrationItem, IntegrationPreview, IntegrationProvider } from "@/lib/integrations";

const googleScopes = [
  "https://www.googleapis.com/auth/calendar.calendarlist.readonly",
  "https://www.googleapis.com/auth/calendar.events.readonly",
];
const slackScopes = ["channels:read", "channels:history"];
const NOTION_VERSION = "2026-12-01";

const providers = {
  google_calendar: { env: "GOOGLE_CALENDAR", authorize: "https://accounts.google.com/o/oauth2/v2/auth", token: "https://oauth2.googleapis.com/token" },
  slack: { env: "SLACK", authorize: "https://slack.com/oauth/v2/authorize", token: "https://slack.com/api/oauth.v2.access" },
  notion: { env: "NOTION", authorize: "https://api.notion.com/v1/oauth/authorize", token: "https://api.notion.com/v1/oauth/token" },
} as const;

type RecordData = Record<string, unknown>;
export type IntegrationCredentials = { accessToken: string; refreshToken: string | null; expiresAt: number | null };

export class IntegrationError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

function obj(value: unknown): RecordData {
  return value && typeof value === "object" && !Array.isArray(value) ? value as RecordData : {};
}

function rows(value: unknown): RecordData[] {
  return Array.isArray(value) ? value.map(obj) : [];
}

function string(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export function providerOrigin() {
  const value = process.env.NEXT_PUBLIC_APP_URL || (process.env.NODE_ENV !== "production" ? "http://localhost:3000" : "");
  try {
    const url = new URL(value);
    const allowed = url.protocol === "https:" ||
      (process.env.NODE_ENV !== "production" && url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname));
    if (allowed && !url.username && !url.password && url.pathname === "/" && !url.search && !url.hash) return url.origin;
  } catch { /* an invalid origin leaves provider OAuth disabled */ }
  throw new IntegrationError(503, "integration_origin", "Set a valid NEXT_PUBLIC_APP_URL before connecting a provider.");
}

function config(provider: IntegrationProvider) {
  const settings = providers[provider];
  const clientId = process.env[`${settings.env}_CLIENT_ID`]?.trim();
  const clientSecret = process.env[`${settings.env}_CLIENT_SECRET`]?.trim();
  if (!clientId || !clientSecret) {
    throw new IntegrationError(503, "integration_setup", "The provider OAuth client has not been configured.");
  }
  return { ...settings, clientId, clientSecret };
}

export function integrationConfigured(provider: IntegrationProvider) {
  try {
    providerOrigin();
    config(provider);
    return Buffer.from(process.env.FERNET_KEY ?? "", "base64url").length === 32;
  } catch {
    return false;
  }
}

export function callbackPath(provider: IntegrationProvider) {
  return `/api/oauth/integrations/${provider}/callback`;
}

function redirectUri(provider: IntegrationProvider) {
  return new URL(callbackPath(provider), providerOrigin()).href;
}

export function authorizationUrl(provider: IntegrationProvider, state: string, verifier: string) {
  const { authorize, clientId } = config(provider);
  const url = new URL(authorize);
  url.search = new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri(provider), response_type: "code", state }).toString();
  if (provider === "google_calendar") {
    url.searchParams.set("scope", googleScopes.join(" "));
    url.searchParams.set("access_type", "offline");
    url.searchParams.set("prompt", "consent select_account");
    url.searchParams.set("code_challenge_method", "S256");
    url.searchParams.set("code_challenge", createHash("sha256").update(verifier).digest("base64url"));
  }
  if (provider === "slack") url.searchParams.set("scope", slackScopes.join(","));
  if (provider === "notion") url.searchParams.set("owner", "user");
  return url.href;
}

async function providerJson(url: URL | string, init: RequestInit, isToken = false): Promise<RecordData> {
  let response: Response;
  try {
    response = await fetch(url, { ...init, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(8_000) });
  } catch {
    throw new IntegrationError(502, "integration_unavailable", "The provider could not be reached. Try again shortly.");
  }
  if (response.status === 429) {
    throw new IntegrationError(429, "integration_rate_limit", "The provider rate limit was reached. Try again later.");
  }
  const data = obj(await response.json().catch(() => null));
  if (response.ok && data.ok !== false && !data.error) return data;

  if (response.status === 401 || ["invalid_auth", "token_revoked", "token_expired", "invalid_grant", "invalid_refresh_token"].includes(string(data.error))) {
    throw new IntegrationError(409, "integration_reconnect", "The provider authorization expired or was revoked. Reconnect this account.");
  }
  if (!isToken && (response.status === 403 || response.status === 404 || ["not_in_channel", "channel_not_found", "missing_scope"].includes(string(data.error)))) {
    throw new IntegrationError(403, "integration_resource_access", "The connected account cannot read this resource. Check the provider's sharing settings.");
  }
  throw new IntegrationError(502, "integration_provider_error", "The provider rejected the request. Check the connection and app settings.");
}

async function tokenRequest(provider: IntegrationProvider, fields: Record<string, string>) {
  const { token, clientId, clientSecret } = config(provider);
  if (provider === "notion") {
    const basic = Buffer.from(`${clientId}:${clientSecret}`).toString("base64");
    return providerJson(token, {
      method: "POST",
      headers: { Authorization: `Basic ${basic}`, "Content-Type": "application/json", "Notion-Version": NOTION_VERSION },
      body: JSON.stringify(fields),
    }, true);
  }
  return providerJson(token, {
    method: "POST",
    body: new URLSearchParams({ ...fields, client_id: clientId, client_secret: clientSecret }),
  }, true);
}

function credentials(data: RecordData, previousRefresh: string | null = null): IntegrationCredentials {
  const accessToken = string(data.access_token);
  const refreshToken = string(data.refresh_token) || previousRefresh;
  const seconds = Number(data.expires_in);
  if (!accessToken) throw new IntegrationError(502, "integration_token", "The provider did not return an access token.");
  return { accessToken, refreshToken, expiresAt: Number.isFinite(seconds) && seconds > 0 ? Date.now() + seconds * 1000 : null };
}

export async function completeAuthorization(provider: IntegrationProvider, code: string, verifier: string) {
  const fields: Record<string, string> = { grant_type: "authorization_code", code, redirect_uri: redirectUri(provider) };
  if (provider === "google_calendar") fields.code_verifier = verifier;
  if (provider === "slack") delete fields.grant_type;
  const data = await tokenRequest(provider, fields);
  const grant = credentials(data);
  const required = provider === "google_calendar" ? googleScopes : provider === "slack" ? slackScopes : [];
  const granted = string(data.scope).split(/[\s,]+/);
  if (required.some((scope) => !granted.includes(scope))) {
    throw new IntegrationError(403, "integration_scope", "Grant the requested read access to complete the connection.");
  }
  if (provider === "google_calendar" && !grant.refreshToken) {
    throw new IntegrationError(409, "integration_reconnect", "Google did not grant offline access. Reconnect and approve the consent screen.");
  }
  if (provider === "slack" && !string(obj(data.team).id)) {
    throw new IntegrationError(400, "integration_slack_team", "Install the Slack app into a specific workspace.");
  }
  const account = string(provider === "slack" ? obj(data.team).name : data.workspace_name).slice(0, 180) || null;
  return { grant, account };
}

export async function refreshAuthorization(provider: IntegrationProvider, previous: IntegrationCredentials) {
  if (!previous.refreshToken) {
    throw new IntegrationError(409, "integration_reconnect", "Reconnect this account to renew access.");
  }
  const data = await tokenRequest(provider, { grant_type: "refresh_token", refresh_token: previous.refreshToken });
  return credentials(data, previous.refreshToken);
}

function resourceUrl(base: string, params: Record<string, string> = {}) {
  const url = new URL(base);
  url.search = new URLSearchParams(params).toString();
  return url;
}

function officialLink(value: unknown, host: string, path?: RegExp) {
  try {
    const url = new URL(string(value));
    if (url.protocol === "https:" && url.hostname === host && !url.port && !url.username && !url.password &&
      (!path || path.test(url.pathname))) return url.href;
  } catch { /* missing or invalid URL */ }
  return null;
}

function item(id: string, title: string, options: Partial<IntegrationItem> = {}): IntegrationItem {
  return { id, title: title.slice(0, 240), text: null, starts_at: null, url: null, browse: false, ...options };
}

function preview(provider: IntegrationProvider, items: IntegrationItem[], more: unknown): IntegrationPreview {
  return { provider, items, has_more: Boolean(more) };
}

const calendarApi = "https://www.googleapis.com/calendar/v3";

export async function readGoogleCalendarEvents(
  accessToken: string, calendar: string, from: string, to: string, limit = 100,
): Promise<GoogleCalendarEvents> {
  const data = await providerJson(resourceUrl(`${calendarApi}/calendars/${encodeURIComponent(calendar)}/events`, {
    timeMin: from, timeMax: to, maxResults: String(limit), singleEvents: "true", orderBy: "startTime",
    fields: "nextPageToken,items(id,summary,start(date,dateTime),end(date,dateTime),htmlLink)",
  }), { headers: { Authorization: `Bearer ${accessToken}` } });

  return {
    events: rows(data.items).flatMap((row) => {
      const id = string(row.id);
      const start = obj(row.start);
      const end = obj(row.end);
      const allDay = typeof start.date === "string";
      const startsAt = string(allDay ? start.date : start.dateTime);
      const endsAt = string(allDay ? end.date : end.dateTime) || startsAt;
      if (!id || !Number.isFinite(Date.parse(startsAt)) || !Number.isFinite(Date.parse(endsAt))) return [];
      return [{
        id, title: (string(row.summary) || "Busy").slice(0, 240),
        starts_at: startsAt, ends_at: endsAt, all_day: allDay,
        url: officialLink(row.htmlLink, "calendar.google.com") ??
          officialLink(row.htmlLink, "www.google.com", /^\/calendar\/(?:u\/\d+\/)?event\/?$/),
      }];
    }),
    has_more: Boolean(data.nextPageToken),
  };
}

async function calendarPreview(accessToken: string, resource: string | null) {
  const headers = { Authorization: `Bearer ${accessToken}` };
  if (!resource) {
    const calendars = await providerJson(resourceUrl(`${calendarApi}/users/me/calendarList`, {
      minAccessRole: "reader", maxResults: "25", fields: "nextPageToken,items(id,summary,summaryOverride)",
    }), { headers });
    return preview("google_calendar", rows(calendars.items).map((row) =>
      item(string(row.id), string(row.summaryOverride || row.summary) || "Calendar", { browse: true }),
    ), calendars.nextPageToken);
  }

  const now = new Date();
  const until = new Date(now.getTime() + 30 * 86400_000);
  const data = await readGoogleCalendarEvents(accessToken, resource, now.toISOString(), until.toISOString(), 15);
  return preview("google_calendar", data.events.map((event) =>
    item(event.id, event.title, { starts_at: event.starts_at, url: event.url }),
  ), data.has_more);
}

async function slackPreview(accessToken: string, resource: string | null) {
  const headers = { Authorization: `Bearer ${accessToken}` };
  if (!resource) {
    const data = await providerJson(resourceUrl("https://slack.com/api/conversations.list", {
      types: "public_channel", exclude_archived: "true", limit: "200",
    }), { headers });
    const channels = rows(data.channels).filter((row) => row.is_member === true);
    return preview("slack", channels.slice(0, 25).map((row) =>
      item(string(row.id), `#${string(row.name)}`, { browse: true }),
    ), channels.length > 25 || obj(data.response_metadata).next_cursor);
  }

  if (!/^C[A-Z0-9]{2,30}$/.test(resource)) {
    throw new IntegrationError(400, "integration_resource", "Use a public Slack channel ID from the preview.");
  }
  const info = await providerJson(resourceUrl("https://slack.com/api/conversations.info", { channel: resource }), { headers });
  const channel = obj(info.channel);
  if (channel.is_private !== false || channel.is_member !== true || channel.is_archived === true) {
    throw new IntegrationError(403, "integration_resource_access", "Add the app to an active public channel to read its messages.");
  }
  const data = await providerJson(resourceUrl("https://slack.com/api/conversations.history", { channel: resource, limit: "10" }), { headers });
  return preview("slack", rows(data.messages).map((row) => {
    const ts = string(row.ts);
    const clock = /^\d{1,10}\.\d{1,9}$/.test(ts) ? new Date(Number(ts) * 1000) : null;
    return item(ts, "Message", {
      text: string(row.text).slice(0, 700) || null,
      starts_at: clock?.toISOString() ?? null,
      url: clock ? `https://app.slack.com/archives/${resource}/p${ts.replace(".", "")}` : null,
    });
  }), data.has_more);
}

function richText(value: unknown) {
  return rows(value).map((row) => string(row.plain_text)).join("").slice(0, 700);
}

async function notionPreview(accessToken: string, resource: string | null) {
  const headers = { Authorization: `Bearer ${accessToken}`, "Notion-Version": NOTION_VERSION };
  if (!resource) {
    const data = await providerJson("https://api.notion.com/v1/search", {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ page_size: 25, filter: { value: "page", property: "object" } }),
    });
    return preview("notion", rows(data.results).map((row) => {
      const title = Object.values(obj(row.properties)).map(obj).find((prop) => prop.type === "title");
      return item(string(row.id), richText(title?.title) || "Untitled page", {
        url: officialLink(row.url, "www.notion.so") ?? officialLink(row.url, "notion.so"),
        browse: true,
      });
    }), data.has_more);
  }

  if (!/^[0-9a-f]{32}$|^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(resource)) {
    throw new IntegrationError(400, "integration_resource", "Use a Notion page ID from the preview.");
  }
  const data = await providerJson(resourceUrl(`https://api.notion.com/v1/blocks/${resource}/children`, { page_size: "25" }), { headers });
  return preview("notion", rows(data.results).flatMap((row) => {
    const text = richText(obj(row[string(row.type)]).rich_text);
    return text ? [item(string(row.id), "Page text", { text })] : [];
  }), data.has_more);
}

export function readProviderPreview(provider: IntegrationProvider, accessToken: string, resource: string | null) {
  switch (provider) {
    case "google_calendar": return calendarPreview(accessToken, resource);
    case "slack": return slackPreview(accessToken, resource);
    case "notion": return notionPreview(accessToken, resource);
  }
}
