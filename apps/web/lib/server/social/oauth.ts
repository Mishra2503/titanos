import { createHash, randomBytes } from "node:crypto";
import { type DestinationKind, type Provider, SocialError } from "./contract";
import { bearer, json, query, type Transport } from "./http";

export type Credentials = { access: string; refresh?: string; expiresAt?: number; scopes?: string[] };
export type Grant = {
  kind: DestinationKind; id: string; label: string; credentials: Credentials;
};
const configs = {
  youtube: {
    auth: "https://accounts.google.com/o/oauth2/v2/auth",
    token: "https://oauth2.googleapis.com/token",
    scopes: ["https://www.googleapis.com/auth/youtube.upload", "https://www.googleapis.com/auth/youtube.readonly", "https://www.googleapis.com/auth/yt-analytics.readonly"],
  },
  linkedin: {
    auth: "https://www.linkedin.com/oauth/v2/authorization",
    token: "https://www.linkedin.com/oauth/v2/accessToken",
    scopes: ["openid", "profile", "w_member_social"],
  },
  facebook: {
    auth: "https://www.facebook.com/v27.0/dialog/oauth",
    token: "https://graph.facebook.com/v27.0/oauth/access_token",
    scopes: ["pages_show_list", "pages_read_engagement", "pages_manage_posts", "read_insights"],
  },
  x: {
    auth: "https://x.com/i/oauth2/authorize",
    token: "https://api.x.com/2/oauth2/token",
    scopes: ["tweet.read", "tweet.write", "users.read", "media.write", "offline.access"],
  },
};
export const facebookGraph = "https://graph.facebook.com/v27.0";
export function socialEnabled() {
  return process.env.SOCIAL_PUBLISH_ENABLED === "true" && Boolean(process.env.JWT_SECRET && process.env.FERNET_KEY);
}

function env(provider: Provider) {
  return {
    id: process.env["SOCIAL_" + provider.toUpperCase() + "_CLIENT_ID"]?.trim(),
    secret: process.env["SOCIAL_" + provider.toUpperCase() + "_CLIENT_SECRET"]?.trim(),
  };
}

export function socialConfigured(provider: Provider) {
  const { id, secret } = env(provider);
  if (!id || !secret || (provider==="x" && process.env.SOCIAL_X_API_ENABLED!=="true")) return false;
  try { socialOrigin(); return true; } catch { return false; }
}

export function socialOrigin() {
  // Keep callback routing and write protection tied to the running service.
  // Next.js can bake NEXT_PUBLIC_APP_URL into a build promoted to another origin.
  const url = process.env.SOCIAL_PUBLIC_ORIGIN?.trim() || process.env.NEXT_PUBLIC_APP_URL;
  const parsed = url && URL.canParse(url) ? new URL(url) : null;
  if (!parsed || parsed.username || parsed.password ||
    !(parsed.protocol === "https:" || (parsed.protocol === "http:" && ["localhost", "127.0.0.1"].includes(parsed.hostname)))) {
    throw new SocialError("Configure the TitanOS public URL before connecting accounts.");
  }
  return parsed.origin;
}

function callback(provider: Provider) {
  return socialOrigin() + "/api/social/connect/" + provider + "/callback";
}

export const nonce = () => randomBytes(32).toString("base64url");
export const digest = (s: string) => createHash("sha256").update(s).digest("base64url");

function scopes(provider: Provider) {
  const s = [...configs[provider].scopes];
  if (provider === "linkedin") {
    if (process.env.SOCIAL_LINKEDIN_PAGES === "true") s.push("w_organization_social", "r_organization_social", "rw_organization_admin");
    if (process.env.SOCIAL_LINKEDIN_MEMBER_ANALYTICS === "true") s.push("r_member_postAnalytics");
  }
  return s;
}

export function authorizationUrl(provider: Provider, state: string, verifier: string) {
  const { id, secret } = env(provider);
  if (!id || !secret) throw new SocialError("This provider is not configured.");
  const p: Record<string, string> = {
    response_type: "code", client_id: id, redirect_uri: callback(provider),
    scope: scopes(provider).join(provider === "facebook" || provider === "linkedin" ? "," : " "), state,
  };
  if (provider === "linkedin") p.scope = scopes(provider).join(" ");
  if (provider === "youtube" || provider === "x") {
    p.code_challenge = digest(verifier);
    p.code_challenge_method = "S256";
  }
  if (provider === "youtube") {
    p.access_type = "offline";
    p.prompt = "consent select_account";
  }
  return query(configs[provider].auth, p);
}

type OauthData = { access_token?: string; refresh_token?: string; scope?: string; expires_in?: number };

async function token(fetcher: Transport, provider: Provider, fields: Record<string, string>, prior?: Credentials) {
  const { id, secret } = env(provider);
  if (!id || !secret) throw new SocialError("This provider is not configured.", "reconnect");
  const headers: Record<string, string> = { "Content-Type": "application/x-www-form-urlencoded" };
  if (provider === "x") headers.Authorization = "Basic " + Buffer.from(id + ":" + secret).toString("base64");
  else Object.assign(fields, { client_id: id, client_secret: secret });
  const out = await json<OauthData>(fetcher, configs[provider].token, {
    method: "POST", headers, body: new URLSearchParams(fields),
  });
  if (!out.access_token) throw new SocialError("The provider returned no account authorization.", "reconnect");
  return {
    access: out.access_token,
    refresh: out.refresh_token ?? prior?.refresh,
    expiresAt: out.expires_in ? Date.now() + out.expires_in * 1000 : undefined,
    scopes: out.scope?.split(/[ ,]+/) ?? prior?.scopes,
  };
}

export async function completeOAuth(fetcher: Transport, provider: Provider, code: string, verifier: string) {
  const fields = { grant_type: "authorization_code", code, redirect_uri: callback(provider), ...(
    provider === "youtube" || provider === "x" ? { code_verifier: verifier } : {}
  ) };
  return token(fetcher, provider, fields);
}

export async function refreshOAuth(fetcher: Transport, provider: Provider, prior: Credentials) {
  if (!prior.expiresAt || prior.expiresAt > Date.now() + 90_000) return prior;
  if (!prior.refresh) throw new SocialError("The authorization expired. Reconnect the account.", "reconnect");
  try { return await token(fetcher, provider, { grant_type: "refresh_token", refresh_token: prior.refresh }, prior); }
  catch (e) {
    if (e instanceof SocialError && e.kind === "rejected") throw new SocialError("The authorization expired. Reconnect the account.", "reconnect");
    throw e;
  }
}

export function linkedinHeaders(access: string) {
  const version = process.env.SOCIAL_LINKEDIN_API_VERSION ?? "202611";
  if (!/^\d{6}$/.test(version)) throw new SocialError("Set a valid LinkedIn API version.");
  return { ...bearer(access), "LinkedIn-Version": version, "X-Restli-Protocol-Version": "2.0.0" };
}

export async function discover(fetcher: Transport, provider: Provider, credential: Credentials): Promise<Grant[]> {
  const headers = bearer(credential.access);
  const targets: Grant[] = [];
  function add(kind: DestinationKind, id?: string, label?: string, credentials = credential) {
    if (id && /^[A-Za-z0-9_:-]{1,150}$/.test(id)) targets.push({ kind, id, label: (label || id).slice(0, 180), credentials });
  }
  switch (provider) {
    case "youtube": {
      const r = await json<{items?: {id: string;snippet?: {title: string}}[]; nextPageToken?: string}>(fetcher,
        query("https://www.googleapis.com/youtube/v3/channels", { part: "snippet", mine: "true", maxResults: "2" }), { headers });
      if (r.items?.length!==1 || r.nextPageToken) throw new SocialError("Authorize a single YouTube channel at a time.");
      add("youtube",r.items[0].id,r.items[0].snippet?.title);
      break;
    }
    case "linkedin": {
      const r = await json<{sub?: string; name?: string}>(fetcher, "https://api.linkedin.com/v2/userinfo", { headers });
      if (r.sub) add("linkedin_member", "urn:li:person:" + r.sub, r.name);
      if (process.env.SOCIAL_LINKEDIN_PAGES === "true") {
        const orgHeaders = linkedinHeaders(credential.access);
        for (let start = 0; start < 100; start += 25) {
          const org = await json<{ elements?: { organization?: string; organizationTarget?: string }[] }>(
            fetcher, query("https://api.linkedin.com/rest/organizationAcls", { q: "roleAssignee", role: "ADMINISTRATOR", state: "APPROVED", count: "25", start: String(start) }), { headers: orgHeaders });
          for (const a of org.elements ?? []) {
            const id = a.organization ?? a.organizationTarget ?? "";
            const match = /^urn:li:organization:(\d+)$/.exec(id);
            if (!match) continue;
            const info = await json<{localizedName?:string}>(fetcher, "https://api.linkedin.com/rest/organizations/" + match[1], { headers: orgHeaders });
            add("linkedin_page", id, info.localizedName ?? "LinkedIn Page " + match[1]);
          }
          if ((org.elements?.length ?? 0) < 25) break;
        }
      }
      break;
    }
    case "facebook": {
      // Use a long-lived user token to obtain the Page credentials.
      const { id, secret } = env(provider);
      if (!id || !secret) throw new SocialError("Facebook is not configured.");
      const long = await json<OauthData>(fetcher, query(facebookGraph + "/oauth/access_token", {
        grant_type: "fb_exchange_token", client_id: id, client_secret: secret, fb_exchange_token: credential.access,
      }));
      if (!long.access_token) throw new SocialError("Facebook did not return a long-lived authorization.", "reconnect");
      let after: string | undefined;
      for (let i = 0; i < 10; i++) {
        const r: { data?: { id: string; name: string; access_token?: string; tasks?: string[] }[]; paging?: {next?: string; cursors?: {after?:string}} } = await json(fetcher,
          query(facebookGraph + "/me/accounts", {fields: "id,name,access_token,tasks", limit: "50", ...(after ? {after} : {})}), {headers: bearer(long.access_token)});
        for (const account of r.data ?? []) {
          if (account.access_token && account.tasks?.some(t => ["CREATE_CONTENT", "MANAGE", "PROFILE_PLUS_CREATE_CONTENT", "PROFILE_PLUS_FULL_CONTROL"].includes(t))) {
            add("facebook_page", account.id, account.name, { access: account.access_token, scopes: credential.scopes });
          }
        }
        const next = r.paging?.next ? r.paging.cursors?.after : undefined;
        if (!next || next === after) break;
        after = next;
      }
      break;
    }
    case "x": {
      const r = await json<{data?:{id:string; username:string}}>(fetcher, "https://api.x.com/2/users/me", {headers});
      if (r.data) add("x", r.data.id, "@" + r.data.username);
      break;
    }
  }
  if (!targets.length) throw new SocialError("No eligible publishing accounts were found.");
  return targets;
}
