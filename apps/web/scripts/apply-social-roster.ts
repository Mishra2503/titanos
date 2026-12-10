import { applySocialRoster, readRoster } from "../lib/server/social/roster";

async function main() {
  const [workspaceId,path] = process.argv.slice(2);
  if (!workspaceId || !path) throw new Error("Usage: node dist-social/scripts/apply-social-roster.js <workspace-id> <roster.json>");
  const roster = await readRoster(path);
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
  console.error(error instanceof Error ? error.message : "The roster could not be saved.");
  process.exitCode = 1;
});
