import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";

const globalForPrisma = globalThis as unknown as { prisma: PrismaClient };

function createClient() {
  const pool = new pg.Pool({
    connectionString: process.env.DATABASE_URL,
    max: 10,
    ssl: { rejectUnauthorized: false },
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
