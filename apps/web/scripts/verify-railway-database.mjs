import pg from "pg";
import { fileURLToPath } from "node:url";

const rootCertificate = fileURLToPath(new URL("../prisma/certs/supabase-root-2021.crt", import.meta.url));

const projectRef = process.env.TITANOS_SUPABASE_PROJECT_REF?.trim();
if (!projectRef || !/^[a-z0-9]{20}$/.test(projectRef)) {
  console.error("Set TITANOS_SUPABASE_PROJECT_REF to the existing Supabase project reference.");
  process.exit(1);
}

function verifyTarget(variable) {
  const configured = process.env[variable];
  if (!configured || !URL.canParse(configured)) throw new Error(`Set ${variable} to the existing Supabase PostgreSQL connection.`);
  const url = new URL(configured);
  const direct = url.hostname === `db.${projectRef}.supabase.co`;
  const sharedPooler = url.hostname.endsWith(".pooler.supabase.com") &&
    decodeURIComponent(url.username).endsWith(`.${projectRef}`);
  if (!["postgresql:", "postgres:"].includes(url.protocol) || (!direct && !sharedPooler)) {
    throw new Error(`${variable} does not identify the approved Supabase project.`);
  }
  const sslMode = url.searchParams.get("sslmode");
  if (sslMode && !["require", "verify-ca", "verify-full"].includes(sslMode)) {
    throw new Error(`Use TLS for ${variable}.`);
  }
  url.searchParams.set("sslmode", "verify-full");
  url.searchParams.set("sslrootcert", rootCertificate);
  return url;
}

async function verifyExistingDatabase() {
  if (!process.env.JWT_SECRET || !process.env.FERNET_KEY) {
    throw new Error("Set the existing TitanOS JWT_SECRET and FERNET_KEY before deploying.");
  }
  const database = verifyTarget("DATABASE_URL");
  const direct = process.env.DIRECT_URL ? verifyTarget("DIRECT_URL") : database;
  if (direct.pathname !== database.pathname) throw new Error("The migration and runtime database names differ.");
  const migration = database.hostname.endsWith(".pooler.supabase.com") ? database : direct;
  if (migration.hostname.endsWith(".pooler.supabase.com")) {
    migration.port = "5432";
  }
  const client = new pg.Client({
    connectionString: migration.href,
    connectionTimeoutMillis: 10000,
    query_timeout: 10000,
  });
  let existing;
  try {
    await client.connect();
    const {rows} = await client.query(
      "SELECT to_regclass('public.workspace') IS NOT NULL AND to_regclass('public._prisma_migrations') IS NOT NULL AS existing",
    );
    existing = rows[0]?.existing;
  } catch (error) {
    const code = /^[A-Z0-9_]{3,40}$/.test(error?.code ?? "") ? ` (${error.code})` : "";
    throw new Error(`Could not verify the existing TitanOS database${code}. Check its connection string and network access.`);
  } finally {
    await client.end().catch(() => undefined);
  }
  if (!existing) throw new Error("The destination does not have the existing TitanOS schema and migration history.");
  console.log("Verified the existing Supabase TitanOS database. Applying pending migrations.");
}

try {
  await verifyExistingDatabase();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
