import { SocialError } from "./contract";

export type Transport = typeof fetch;
export function bearer(access: string): Record<string, string> {
  return { Authorization: "Bearer " + access };
}

export function jsonBody(data: unknown, headers: Record<string, string> = {}): RequestInit {
  return { method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify(data) };
}

export async function call(fetcher: Transport, url: string | URL, init: RequestInit = {}, accepted: number[] = []) {
  let response: Response;
  try {
    response = await fetcher(url, { ...init, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(60_000) });
  } catch {
    throw new SocialError("The provider did not respond. Check its status before retrying.", "unknown");
  }
  if (response.ok || accepted.includes(response.status)) return response;
  await response.body?.cancel().catch(() => undefined);
  if (response.status === 401) throw new SocialError("Reconnect this account to continue.", "reconnect");
  if (response.status === 429) throw new SocialError("The provider rate limit has been reached.", "retryable");
  if (response.status >= 500 || response.status === 408) throw new SocialError("The provider could not confirm the request.", "unknown");
  throw new SocialError(response.status === 403
    ? "The provider denied this action. Check the account’s roles and app permissions."
    : "The provider declined this request. Check the media, post settings, or account access.");
}

export async function responseJson<T>(response: Response): Promise<T> {
  try { return await response.json() as T; }
  catch { throw new SocialError("The provider returned an incomplete response.", "unknown"); }
}

export async function json<T>(fetcher: Transport, url: string | URL, init: RequestInit = {}) {
  return responseJson<T>(await call(fetcher, url, init));
}

export function uploadUrl(raw: unknown, expected: string[]) {
  const u = typeof raw === "string" && URL.canParse(raw) ? new URL(raw) : null;
  if (!u || u.protocol !== "https:" || u.port || u.username || u.password ||
    !expected.some(host => host.startsWith(".") ? u.hostname.endsWith(host) : u.hostname === host)) {
    throw new SocialError("The provider did not return a supported upload address.");
  }
  return u.href;
}

export function query(base: string, args: Record<string, string>) {
  const u = new URL(base);
  for (const [key, value] of Object.entries(args)) u.searchParams.set(key, value);
  return u;
}
