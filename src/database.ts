// Data access for Vouch.
//
// Every query runs on a connection that has been told which lender it is acting for.
// That setting drives the row-level-security policies in db/vouch-schema.sql, so a query
// which forgets to filter by business sees nothing rather than another lender's records.
//
//   await withBusiness({ businessId, userId }, async () => { ... })   // inside a lender
//   await withoutBusiness(async () => { ... })                        // sign-in, picking a business
//
// Queries outside either wrapper throw, so there is no path that silently runs
// unscoped. Placeholders are '?' and are rewritten to $1, $2, ... here.
//
// The driver is swappable so the tests can run the same SQL against an in-memory
// Postgres (see tests/helpers/test-db.ts) instead of a hosted one.
import 'dotenv/config';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createRequire } from 'node:module';

export type QueryResult = { rows: any[]; rowCount: number };
/** A connection held for the length of one request, so its settings stay put. */
export interface Lease {
  query(sql: string, params: unknown[]): Promise<QueryResult>;
  release(): void | Promise<void>;
}
export interface Driver {
  lease(): Promise<Lease>;
  close(): Promise<void>;
}

let driver: Driver | null = null;
/** Point the data layer at another database, for tests. Returns the previous driver. */
export function setDriver(next: Driver | null): Driver | null {
  const previous = driver;
  driver = next;
  return previous;
}

function activeDriver(): Driver {
  if (!driver) driver = postgresDriver();
  return driver;
}

// The real database --------------------------------------------------------

function postgresDriver(): Driver {
  const url = process.env.VOUCH_DATABASE_URL;
  if (!url) throw new Error('VOUCH_DATABASE_URL is required. Run: node scripts/db-setup.ts');
  if (!/^postgres(ql)?:\/\//.test(url)) throw new Error('VOUCH_DATABASE_URL must be a PostgreSQL connection string.');
  // loaded lazily: a test driver must not need the pg types registered or a live server
  const pg = createRequire(import.meta.url)('pg');
  applyTypeParsers(pg.types);
  const pool = new pg.Pool({ connectionString: url, max: 10, idleTimeoutMillis: 30_000 });
  pool.on('error', (error: Error) => console.error('Idle database connection failed:', error.message));
  return {
    async lease() {
      const client = await pool.connect();
      return {
        query: (sql, params) => client.query(sql, params),
        release: () => client.release(),
      };
    },
    close: () => pool.end(),
  };
}

const SAFE = 'Database amount exceeds the safe integer range.';
export const toNumber = (value: string) => {
  const n = Number(value);
  if (!Number.isFinite(n)) throw new Error(SAFE);
  if (Number.isInteger(n) && !Number.isSafeInteger(n)) throw new Error(SAFE);
  return n;
};
/**
 * The app works in integer paise, 'YYYY-MM-DD' dates and ISO timestamps. Without these
 * the driver hands back BigInt, strings for SUM(), and Date objects shifted into the
 * machine's own timezone.
 */
export function applyTypeParsers(types: { setTypeParser(oid: number, fn: (v: string) => unknown): void }) {
  types.setTypeParser(20, toNumber);                                          // bigint
  types.setTypeParser(1700, toNumber);                                        // numeric, e.g. SUM(bigint)
  types.setTypeParser(1082, value => value);                                  // date, already YYYY-MM-DD
  types.setTypeParser(1114, value => new Date(`${value}Z`).toISOString());    // timestamp
  types.setTypeParser(1184, value => new Date(value).toISOString());          // timestamptz
}

// Per-request lender context -----------------------------------------------

type Context = { lease: Lease; businessId: string | null; userId: string | null; inTransaction: boolean };
const store = new AsyncLocalStorage<Context>();

function context(): Context {
  const current = store.getStore();
  if (!current) throw new Error('Database access outside a business context. Wrap it in withBusiness() or withoutBusiness().');
  return current;
}

export const currentBusinessId = () => context().businessId;
export const currentUserId = () => context().userId;
export const inBusinessContext = () => store.getStore() !== undefined;

async function enter<T>(businessId: string | null, userId: string | null, fn: () => Promise<T>): Promise<T> {
  const open = store.getStore();
  if (open) {
    // A nested wrapper must not quietly change which lender the surrounding work is for.
    if (businessId !== open.businessId) throw new Error('Cannot switch business inside an open database context.');
    return fn();
  }
  const lease = await activeDriver().lease();
  try {
    await lease.query(
      "SELECT set_config('app.business_id', $1, false), set_config('app.user_id', $2, false)",
      [businessId ?? '', userId ?? ''],
    );
    return await store.run({ lease, businessId, userId, inTransaction: false }, fn);
  } finally {
    // an aborted transaction would otherwise go back to the pool still open
    await lease.query('ROLLBACK', []).catch(() => {});
    await lease.release();
  }
}

/** Run fn with every query scoped to one lender. */
export function withBusiness<T>(who: { businessId: string; userId?: string | null }, fn: () => Promise<T>): Promise<T> {
  if (!who.businessId) throw new Error('withBusiness needs a business id.');
  return enter(who.businessId, who.userId ?? null, fn);
}

/** Run fn with no lender chosen: sign-in, and listing or creating businesses. Lender tables read as empty. */
export function withoutBusiness<T>(fn: () => Promise<T>, userId: string | null = null): Promise<T> {
  return enter(null, userId, fn);
}

/**
 * Act as a business created earlier in this same transaction, so its first rows (the
 * owner's party, say) can be written. Transaction-scoped: if the transaction rolls back,
 * so does this, and the context goes back to having no business chosen.
 */
export async function adoptBusiness(businessId: string): Promise<void> {
  const ctx = context();
  if (!ctx.inTransaction) throw new Error('adoptBusiness must run inside a transaction.');
  if (ctx.businessId) throw new Error('This context already has a business.');
  if (!businessId) throw new Error('adoptBusiness needs a business id.');
  await ctx.lease.query("SELECT set_config('app.business_id', $1, true)", [businessId]);
  ctx.businessId = businessId;
}

const bind = (sql: string) => { let i = 0; return sql.replace(/\?/g, () => `$${++i}`); };

export async function all(sql: string, ...params: unknown[]): Promise<any[]> {
  return (await context().lease.query(bind(sql), params)).rows;
}

export async function one(sql: string, ...params: unknown[]): Promise<any> {
  return (await all(sql, ...params))[0];
}

export async function run(sql: string, ...params: unknown[]): Promise<{ changes: number }> {
  return { changes: (await context().lease.query(bind(sql), params)).rowCount ?? 0 };
}

/**
 * Serializable transaction on the context's own connection. Nested calls join the open
 * one, so a service can call transaction() without knowing whether its caller already did.
 */
export async function transaction<T>(fn: () => Promise<T>, timeoutMs = 30_000): Promise<T> {
  const ctx = context();
  if (ctx.inTransaction) return fn();
  const businessBefore = ctx.businessId; // adoptBusiness only lasts as long as the transaction
  await ctx.lease.query('BEGIN ISOLATION LEVEL SERIALIZABLE', []);
  ctx.inTransaction = true;
  try {
    await ctx.lease.query(`SET LOCAL statement_timeout = ${Number(timeoutMs) || 30_000}`, []);
    const result = await fn();
    await ctx.lease.query('COMMIT', []);
    return result;
  } catch (error) {
    await ctx.lease.query('ROLLBACK', []).catch(() => {});
    throw error;
  } finally {
    ctx.inTransaction = false;
    ctx.businessId = businessBefore;
  }
}

export const closeDatabase = async () => { const d = driver; driver = null; if (d) await d.close(); };
