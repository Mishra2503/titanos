export const PROVIDERS = ["youtube", "linkedin", "facebook", "x"] as const;
export type Provider = typeof PROVIDERS[number];
export type DestinationKind = "youtube" | "linkedin_member" | "linkedin_page" | "facebook_page" | "facebook_profile" | "x";
export type Visibility = "private" | "unlisted" | "public";
export type Media = { type: string; size: number; read(start: number, end: number): Promise<Buffer>; deliveryUrl?(): Promise<string> };
export type Content = { title: string; caption: string; visibility?: Visibility; madeForKids?: boolean; mediaTag?: string };
export type Payload = Content & { media?: Pick<Media, "type" | "size">; scheduled?: boolean };
export type Metric = { name: string; value: number; unit: string; window?: string };
export type Result = { id: string; url?: string };
export type Failure = "retryable" | "rejected" | "unknown" | "reconnect";

export class SocialError extends Error {
  constructor(message: string, public kind: Failure = "rejected") { super(message); }
}

export function isProvider(value: string): value is Provider {
  return (PROVIDERS as readonly string[]).includes(value);
}

export function selectedAsset(value:unknown,fallback:string|null):string|null {
  if (value===undefined) return fallback;
  if (value===null || value==="") return null;
  if (typeof value!=="string" || !/^[a-zA-Z0-9_-]{1,100}$/.test(value)) {
    throw new SocialError("Select a valid library asset.");
  }
  return value;
}

export function parseSchedule(input: unknown): Date {
  if (input == null || input === "") return new Date();
  if (typeof input !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/i.test(input)) {
    throw new SocialError("Use a scheduled date with an explicit time zone.");
  }
  const date = new Date(input);
  if (!Number.isFinite(+date) || +date < Date.now() - 60_000) throw new SocialError("Choose a valid date in the future.");
  return date;
}

export function validateTarget(target: DestinationKind, data: Payload) {
  const { media, caption, title } = data;
  if (title.length > 100 || caption.length > 10_000) throw new SocialError("The title or caption is too long.");
  if (target !== "youtube" && !caption.trim() && !media) throw new SocialError("Add a caption or media.");
  if (media && (!Number.isSafeInteger(media.size) || media.size <= 0 ||
    !["video/mp4", "image/jpeg", "image/png"].includes(media.type))) {
    throw new SocialError("Use an MP4 video or a JPEG/PNG image.");
  }
  switch (target) {
    case "youtube":
      if (media?.type !== "video/mp4" || !title.trim()) throw new SocialError("YouTube needs an MP4 video and a title.");
      if (caption.length > 5000 || /[<>]/.test(title + caption)) throw new SocialError("Use a YouTube description of up to 5,000 characters without angle brackets.");
      if (!data.visibility || typeof data.madeForKids !== "boolean") throw new SocialError("Choose YouTube visibility and audience before publishing.");
      break;
    case "linkedin_member":
    case "linkedin_page":
      if (caption.length > 3000) throw new SocialError("LinkedIn captions can use up to 3,000 characters.");
      break;
    case "x": {
      // Conservative count for unicode and long links. X is the final authority.
      const chars = Array.from(caption.replace(/https?:\/\/\S+/g, "x".repeat(23)))
        .reduce((n, c) => n + (c.codePointAt(0)! > 0x10ff ? 2 : 1), 0);
      if (chars > 280) throw new SocialError("Keep X posts within 280 weighted characters.");
      if (media?.type === "video/mp4" && media.size > 512 * 1024 * 1024) throw new SocialError("X videos must be 512 MB or less.");
      if (media?.type.startsWith("image/") && media.size > 5 * 1024 * 1024) throw new SocialError("X images must be 5 MB or less.");
      break;
    }
    case "facebook_profile":
      if (data.scheduled) throw new SocialError("Personal Facebook posts use manual sharing.");
      break;
  }
}

export function manualLink(input: unknown) {
  if (input == null || input === "") return null;
  if (typeof input !== "string" || input.length > 2048) throw new SocialError("Use a Facebook post link.");
  const url = URL.canParse(input) ? new URL(input) : null;
  if (!url || url.protocol !== "https:" || !["facebook.com", "www.facebook.com", "m.facebook.com", "fb.watch"].includes(url.hostname) ||
    url.username || url.password || url.port) throw new SocialError("Use a Facebook post link.");
  return url.href;
}

export function publicationFailure(kind: Failure, commitStarted: boolean, attempt: number) {
  if (commitStarted && (kind === "unknown" || kind === "retryable")) return "uncertain";
  if (kind === "reconnect") return "reconnect";
  if ((kind === "retryable" || kind === "unknown") && attempt < 6) return "queued";
  return "failed";
}
