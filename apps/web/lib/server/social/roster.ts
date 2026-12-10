import { readFile } from "node:fs/promises";
import { Prisma } from "@prisma/client";
import { type DestinationKind, type Provider, SocialError } from "./contract";
import type { Grant } from "./oauth";

const providerByKind = {
  youtube: "youtube", linkedin_member: "linkedin", linkedin_page: "linkedin",
  facebook_page: "facebook", facebook_profile: "facebook", x: "x",
} as const satisfies Record<DestinationKind, Provider>;

const hosts: Record<Provider, string> = {
  youtube: "www.youtube.com", linkedin: "www.linkedin.com", facebook: "www.facebook.com", x: "x.com",
};
const idPattern = {
  youtube: /^UC[A-Za-z0-9_-]{22}$/,
  linkedin_page: /^urn:li:organization:\d+$/,
  linkedin_member: /^urn:li:person:[A-Za-z0-9_-]+$/,
  facebook_page: /^\d+$/,
  facebook_profile: /^\d+$/,
  x: /^\d+$/,
} satisfies Record<DestinationKind, RegExp>;

export type SocialTarget = {
  kind: DestinationKind;
  label: string;
  profileUrl: string;
  externalId?: string;
  alternateIds?: string[];
};

export function parseRoster(value: unknown): SocialTarget[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 20) throw new Error("Select between one and twenty roster destinations.");
  const seen = new Set<string>();
  return value.map(item => {
    const kind = item?.kind as DestinationKind;
    if (!Object.hasOwn(providerByKind, kind)) throw new Error("Invalid roster destination kind.");
    const { label, profileUrl, externalId, alternateIds } = item;
    if (typeof label !== "string" || !label.trim() || label.length > 180 ||
        typeof profileUrl !== "string" || profileUrl.length > 220 || !URL.canParse(profileUrl)) {
      throw new Error("Each roster destination needs a label and profile URL.");
    }
    const profile = new URL(profileUrl);
    if (profile.origin !== "https://" + hosts[providerByKind[kind]] || profile.username || profile.password ||
        (kind === "x" && !/^\/[A-Za-z0-9_]{1,15}\/?$/.test(profile.pathname))) {
      throw new Error("Use the profile URL on the destination’s platform.");
    }
    if (externalId !== undefined && (typeof externalId !== "string" || externalId.length > 150 || !idPattern[kind].test(externalId))) {
      throw new Error("Invalid roster account ID.");
    }
    if (!externalId && kind !== "x" && kind !== "linkedin_member") throw new Error("This destination needs a provider ID.");
    if (alternateIds !== undefined && (kind !== "facebook_page" || !Array.isArray(alternateIds) ||
        alternateIds.length > 2 || !alternateIds.every(id => typeof id === "string" && idPattern.facebook_page.test(id)))) {
      throw new Error("Invalid alternate Facebook Page ID.");
    }
    const keys = [kind + ":" + profile.href, ...[externalId, ...(alternateIds ?? [])].filter(Boolean).map(id => kind + ":" + id)];
    if (keys.some(key => seen.has(key)) || ((kind === "linkedin_member" || kind === "facebook_profile") && seen.has(kind))) {
      throw new Error("A roster destination appears more than once.");
    }
    keys.forEach(key => seen.add(key));
    seen.add(kind);
    return {kind,label:label.trim(),profileUrl:profile.href,
      ...(externalId ? {externalId} : {}), ...(alternateIds?.length ? {alternateIds} : {})};
  });
}

export async function readRoster(path: string) {
  return parseRoster(JSON.parse(await readFile(path,"utf8")));
}

export function targetProvider(target: SocialTarget) {
  return providerByKind[target.kind];
}

export function targetHasId(target: SocialTarget, kind: string, externalId: string) {
  return target.kind === kind && (target.externalId === externalId || target.alternateIds?.includes(externalId) === true);
}

const identityLabel = (label: string) => label.normalize("NFKC").trim().replace(/\s+/g," ").toLowerCase();

export function selectRosterGrants(roster: SocialTarget[], grants: Grant[]) {
  return roster.flatMap((target,index) => {
    if (target.kind === "facebook_profile") return [];
    const grant = grants.find(g => {
      if (g.kind !== target.kind) return false;
      if (target.externalId) return targetHasId(target,g.kind,g.id);
      if (g.kind === "x") return identityLabel(g.label) === "@" + new URL(target.profileUrl).pathname.replaceAll("/","").toLowerCase();
      if (g.kind === "linkedin_member") {
        const pages = roster.filter(t => t.kind === "linkedin_page");
        return identityLabel(g.label) === identityLabel(target.label) &&
          pages.every(page => grants.some(candidate => targetHasId(page,candidate.kind,candidate.id)));
      }
      return false;
    });
    return grant ? [{index,grant:{...grant,label:target.label}}] : [];
  });
}

export async function lockSocialRoster(tx: Prisma.TransactionClient, workspaceId: string) {
  await tx.$queryRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${"social-roster:"+workspaceId}))::text`);
}

export async function applySocialRoster(tx: Prisma.TransactionClient, workspaceId: string, next: SocialTarget[]) {
  await lockSocialRoster(tx,workspaceId);
  const workspace = await tx.workspace.findUniqueOrThrow({where:{id:workspaceId},select:{socialRoster:true}});
  const previous = workspace.socialRoster === null ? [] : parseRoster(workspace.socialRoster);
  // Preserve IDs captured by OAuth when an unchanged URL is re-imported.
  const roster = next.map(target => {
    const old = previous.find(t => t.kind === target.kind && t.profileUrl === target.profileUrl);
    return !target.externalId && old?.externalId ? {...target,externalId:old.externalId} : target;
  });
  await tx.workspace.update({where:{id:workspaceId},data:{socialRoster:roster}});
  const existing = await tx.socialDestination.findMany({where:{workspaceId},select:{id:true,kind:true,externalId:true,disabledAt:true}});
  const personal = roster.find(t => t.kind === "facebook_profile");
  const matchedPersonal = personal && existing.find(d => targetHasId(personal,d.kind,d.externalId));
  const legacy = personal && !matchedPersonal && existing.find(d => d.kind === "facebook_profile" && d.externalId === "manual");
  const removed = existing.filter(d => !d.disabledAt && d.id !== (legacy && legacy.id) &&
    !roster.some(t => targetHasId(t,d.kind,d.externalId))).map(d => d.id);
  if (removed.length) {
    await tx.socialDestination.updateMany({where:{id:{in:removed}},data:{
      disabledAt:new Date(),credential:null,metricsDueAt:null,metricsStatus:"reconnect",
    }});
  }
  if (personal) {
    const current = matchedPersonal || legacy;
    const data = {externalId:personal.externalId!,label:personal.label,disabledAt:null,metricsStatus:"unsupported"};
    if (current) await tx.socialDestination.update({where:{id:current.id},data});
    else await tx.socialDestination.create({data:{...data,workspaceId,kind:"facebook_profile",provider:"facebook"}});
  }
}

export function requireRosterMatches(roster: SocialTarget[], grants: Grant[]) {
  const matches = selectRosterGrants(roster,grants);
  if (!matches.length) throw new SocialError("This login did not authorize any selected destinations.");
  return matches;
}
