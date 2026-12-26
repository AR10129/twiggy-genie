import { readFile } from "node:fs/promises";
import path from "node:path";
import { seedCatalogue, seedTestLogin } from "./seed";

/** The only database surface the app uses, so Postgres and PGlite are interchangeable. */
export interface Queryable {
  query<T>(sql: string, params?: unknown[]): Promise<T[]>;
}
export interface Db extends Queryable {
  tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T>;
  /** Runs a multi-statement script. */
  exec(sql: string): Promise<void>;
}

/** Hosted Postgres (Neon in production). */
export async function openPostgres(connectionString: string): Promise<Db> {
  const { default: pg } = await import("pg");
  const pool = new pg.Pool({ connectionString, max: 5, connectionTimeoutMillis: 10_000, idleTimeoutMillis: 30_000, query_timeout: 15_000 });
  // Neon closes idle connections. Without a listener that error would crash the server; the pool replaces the connection by itself.
  pool.on("error", (error) => console.warn("Idle database connection lost:", error.message));
  return {
    query: async <T>(sql: string, params?: unknown[]) => (await pool.query(sql, params)).rows as T[],
    exec: async (sql) => void (await pool.query(sql)),
    async tx(fn) {
      const client = await pool.connect();
      let broken: Error | undefined;
      try {
        await client.query("BEGIN");
        const result = await fn({
          query: async <T>(sql: string, params?: unknown[]) => (await client.query(sql, params)).rows as T[],
        });
        await client.query("COMMIT");
        return result;
      } catch (error) {
        // If the rollback fails too, the connection is unusable. Drop it, and report the first error.
        await client.query("ROLLBACK").catch((failure: Error) => (broken = failure));
        throw error;
      } finally {
        client.release(broken);
      }
    },
  };
}

/** Embedded Postgres for local development and tests: no install, same SQL. */
export async function openPglite(dir?: string): Promise<Db> {
  const { PGlite } = await import("@electric-sql/pglite");
  const lite = await PGlite.create(dir);
  return {
    query: async <T>(sql: string, params?: unknown[]) => (await lite.query<T>(sql, params)).rows,
    exec: async (sql) => void (await lite.exec(sql)),
    tx: (fn) =>
      lite.transaction((t) =>
        fn({ query: async <T>(sql: string, params?: unknown[]) => (await t.query<T>(sql, params)).rows }),
      ),
  };
}

export async function migrateAndSeed(db: Db): Promise<void> {
  await db.exec(await readFile(path.join(process.cwd(), "src/db/schema.sql"), "utf8"));
  await seedCatalogue(db);
  await seedTestLogin(db);
}

// Cached on globalThis so Next.js hot reloads do not open a second database.
const cache = globalThis as unknown as { twiggyDb?: Promise<Db> };

export function getDb(): Promise<Db> {
  cache.twiggyDb ??= connect().catch((error) => {
    cache.twiggyDb = undefined;
    throw error;
  });
  return cache.twiggyDb;
}

async function connect(): Promise<Db> {
  const url = process.env.DATABASE_URL;
  if (url) return openPostgres(url); // production is migrated by `npm run db:setup`
  if (process.env.VERCEL) throw new Error("DATABASE_URL is not set");
  const db = await openPglite(path.join(process.cwd(), ".pglite"));
  await migrateAndSeed(db);
  return db;
}
