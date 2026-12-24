/**
 * One tiny database interface, two drivers:
 *   - `pg`      for Postgres (local dev with a real server, Neon in production)
 *   - PGlite    for tests and for running the app with no external service
 *
 * Everything above this file talks SQL and nothing else, so the two drivers are
 * interchangeable and the test suite never needs a database server.
 */
import { config } from '../config.ts';

export interface QueryResult<T> {
  rows: T[];
  rowCount: number;
}

export interface Database {
  readonly kind: 'pg' | 'pglite';
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<QueryResult<T>>;
  /** Run a multi-statement script (used by the migration). */
  exec(sql: string): Promise<void>;
  close(): Promise<void>;
}

export class PgDatabase implements Database {
  readonly kind = 'pg' as const;
  #pool: import('pg').Pool | null = null;

  async #getPool(): Promise<import('pg').Pool> {
    if (!this.#pool) {
      const { Pool } = await import('pg');
      this.#pool = new Pool({
        connectionString: config.databaseUrl,
        max: 5,
        ssl: config.databaseUrl.includes('sslmode=require') || config.databaseUrl.includes('neon.tech')
          ? { rejectUnauthorized: false }
          : undefined,
      });
    }
    return this.#pool;
  }

  async query<T>(sql: string, params: unknown[] = []): Promise<QueryResult<T>> {
    const pool = await this.#getPool();
    const result = await pool.query(sql, params);
    return { rows: result.rows as T[], rowCount: result.rowCount ?? 0 };
  }

  async exec(sql: string): Promise<void> {
    const pool = await this.#getPool();
    await pool.query(sql);
  }

  async close(): Promise<void> {
    await this.#pool?.end();
    this.#pool = null;
  }
}

export class PgliteDatabase implements Database {
  readonly kind = 'pglite' as const;
  #db: import('@electric-sql/pglite').PGlite | null = null;
  #target: string | null | undefined;

  /** `null` forces an in-memory database (used by tests); omit to follow DATABASE_URL. */
  constructor(target?: string | null) {
    this.#target = target;
  }

  async #get(): Promise<import('@electric-sql/pglite').PGlite> {
    if (!this.#db) {
      // Loaded through a variable so a bundler does not pull the WASM build into
      // the serverless bundle: production never takes this branch.
      const moduleName = '@electric-sql/pglite';
      const { PGlite } = (await import(moduleName)) as typeof import('@electric-sql/pglite');
      const target =
        this.#target === null
          ? undefined
          : (this.#target ?? (config.databaseUrl.startsWith('pglite://') ? config.databaseUrl.slice('pglite://'.length) : undefined));
      this.#db = new PGlite(target);
      await this.#db.waitReady;
    }
    return this.#db;
  }

  async query<T>(sql: string, params: unknown[] = []): Promise<QueryResult<T>> {
    const db = await this.#get();
    const result = await db.query<T>(sql, params);
    return { rows: result.rows, rowCount: result.affectedRows ?? result.rows.length };
  }

  async exec(sql: string): Promise<void> {
    const db = await this.#get();
    await db.exec(sql);
  }

  async close(): Promise<void> {
    await this.#db?.close();
    this.#db = null;
  }
}

let instance: Database | null = null;

export function usePglite(url: string): boolean {
  return url.startsWith('pglite://') || url === 'pglite' || url === '' || process.env.DB_DRIVER === 'pglite';
}

export function getDatabase(): Database {
  if (!instance) {
    instance = usePglite(config.databaseUrl) ? new PgliteDatabase() : new PgDatabase();
  }
  return instance;
}

/** Inject a database (used by tests and by scripts that build their own). */
export function setDatabase(db: Database): void {
  instance = db;
}

export async function closeDatabase(): Promise<void> {
  await instance?.close();
  instance = null;
}
