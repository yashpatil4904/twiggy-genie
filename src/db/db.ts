import { mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import pg from "pg";
import { config } from "../config.ts";

export interface Queryable {
  query<T = any>(sql: string, params?: unknown[]): Promise<T[]>;
}

export interface Db extends Queryable {
  tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T>;
  exec(sql: string): Promise<void>;
  close(): Promise<void>;
}

/** Real Postgres when DATABASE_URL is set, otherwise embedded Postgres (PGlite). Same SQL for both. */
export async function openDb(opts: { url?: string; dir?: string } = {}): Promise<Db> {
  const url = opts.url ?? config.databaseUrl;
  const db = url ? openPg(url) : await openPglite(opts.dir ?? config.dataDir);
  await db.exec(readFileSync(new URL("./schema.sql", import.meta.url), "utf8"));
  return db;
}

async function openPglite(dir: string): Promise<Db> {
  if (!dir.startsWith("memory://")) mkdirSync(dirname(dir), { recursive: true });
  const lite = await PGlite.create(dir);
  return {
    async query(sql, params) {
      return (await lite.query(sql, params as any[])).rows as any[];
    },
    tx(fn) {
      return lite.transaction((t) =>
        fn({ query: async (sql, params) => (await t.query(sql, params as any[])).rows as any[] }),
      ) as Promise<any>;
    },
    async exec(sql) {
      await lite.exec(sql);
    },
    close: () => lite.close(),
  };
}

function openPg(url: string): Db {
  const pool = new pg.Pool({ connectionString: url, max: 10 });
  return {
    async query(sql, params) {
      return (await pool.query(sql, params as any[])).rows;
    },
    async tx(fn) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const result = await fn({ query: async (sql, params) => (await client.query(sql, params as any[])).rows });
        await client.query("COMMIT");
        return result;
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    },
    async exec(sql) {
      await pool.query(sql);
    },
    close: () => pool.end(),
  };
}
