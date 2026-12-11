import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import path from "node:path";

const globalForPrisma = globalThis as unknown as { prisma: PrismaClient };

function createClient() {
  let connectionString = process.env.DATABASE_URL;
  const verifySupabase = Boolean(connectionString && process.env.RAILWAY_ENVIRONMENT_ID);
  if (verifySupabase && connectionString) {
    const url = new URL(connectionString);
    url.searchParams.set("sslmode", "verify-full");
    url.searchParams.set("sslrootcert", path.join(process.cwd(), "prisma", "certs", "supabase-root-2021.crt"));
    connectionString = url.href;
  }
  const pool = new pg.Pool({
    connectionString,
    max: 10,
    ssl: { rejectUnauthorized: verifySupabase },
  });
  // The separate social worker owns its pool and must close it on shutdown.
  const adapter = new PrismaPg(pool, process.env.TITANOS_DEDICATED_DB_POOL === "1" ? {
    disposeExternalPool: true,
    onPoolError: () => console.error("[social-worker] an idle database connection closed"),
  } : undefined);
  return new PrismaClient({ adapter });
}

export const db = globalForPrisma.prisma ?? createClient();

if (process.env.NODE_ENV !== "production") globalForPrisma.prisma = db;
