import { applySocialRoster, parseRoster, readRoster } from "../lib/server/social/roster";

function readEnvironmentRoster() {
  const value = process.env.TITANOS_SOCIAL_ROSTER_JSON;
  if (!value) throw new Error("Set TITANOS_SOCIAL_ROSTER_JSON to the private roster JSON.");
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new Error("TITANOS_SOCIAL_ROSTER_JSON is invalid JSON.");
  }
  return parseRoster(parsed);
}

async function main() {
  const [workspaceId,path] = process.argv.slice(2);
  if (!workspaceId || !path) throw new Error("Usage: npm run roster:apply -- <workspace-id> <roster.json|--env>");
  const roster = path === "--env" ? readEnvironmentRoster() : await readRoster(path);
  process.env.TITANOS_DEDICATED_DB_POOL = "1";
  const {db} = await import("../lib/server/db");
  try {
    await db.$transaction(tx => applySocialRoster(tx,workspaceId,roster));
  } finally {
    await db.$disconnect();
  }
  console.log(`Saved ${roster.length} selected social destinations for the workspace.`);
}

main().catch(error => {
  console.error(error instanceof Error && !("code" in error) ? error.message : "The roster could not be saved. Check the workspace ID and database access.");
  process.exitCode = 1;
});
