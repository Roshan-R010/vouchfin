// An in-memory Postgres for the database tests: same schema, same row-level-security
// policies and same type parsing as the hosted one, so the SQL under test is the SQL
// that ships. Queries run as vouch_app, the role that cannot bypass those policies.
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { setDriver, applyTypeParsers, type Driver, type Lease } from '../../src/database.ts';

const schemaSql = readFileSync(new URL('../../db/vouch-schema.sql', import.meta.url), 'utf8');

// the parsers the real driver registers, as an OID -> function map PGlite understands
const parsers: Record<number, (value: string) => unknown> = {};
applyTypeParsers({ setTypeParser: (oid, fn) => { parsers[oid] = fn; } });

/** Tables a lender's records live in, child rows before parents. */
export const LENDER_TABLES = [
  'audit_events', 'request_keys',
  'distributions', 'cheques', 'receipts', 'installment_decisions', 'installments',
  'contributions', 'loan_documents', 'loans', 'party_contacts', 'parties',
];
const ALL_TABLES = [...LENDER_TABLES, 'sessions', 'business_members', 'businesses', 'users'];

export type TestDatabase = {
  /** Direct access as the owning role, bypassing the policies: for fixtures and assertions. */
  raw: PGlite;
  /** Empty every table. */
  reset(): Promise<void>;
  stop(): Promise<void>;
};

export async function startTestDatabase(): Promise<TestDatabase> {
  const pglite = await PGlite.create();
  await pglite.exec(`BEGIN;${schemaSql}COMMIT;`);
  await pglite.exec(`
    CREATE ROLE vouch_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
    GRANT USAGE ON SCHEMA vouch TO vouch_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA vouch TO vouch_app;
  `);

  // PGlite is a single connection, so leases are handed out one at a time: each waits for
  // the one before it to be released, never for itself.
  let lastReleased: Promise<void> = Promise.resolve();

  const driver: Driver = {
    async lease(): Promise<Lease> {
      let release: () => void = () => {};
      const released = new Promise<void>(resolve => { release = resolve; });
      const ourTurn = lastReleased;
      lastReleased = released;
      await ourTurn;
      await pglite.exec('RESET ROLE; SET search_path TO vouch; SET ROLE vouch_app;');
      return {
        async query(sql, params) {
          const result = await pglite.query(sql, params as any[], { parsers });
          // match pg: row count is the rows returned, or the rows a write touched
          return { rows: result.rows as any[], rowCount: result.rows.length || result.affectedRows || 0 };
        },
        release,
      };
    },
    close: async () => { await pglite.close(); },
  };

  setDriver(driver);
  return {
    raw: pglite,
    async reset() {
      await pglite.exec(`RESET ROLE; SET search_path TO vouch;
        TRUNCATE ${ALL_TABLES.map(t => `vouch.${t}`).join(', ')} CASCADE;`);
    },
    async stop() {
      setDriver(null);
      await pglite.close();
    },
  };
}

/** A lender with an owner signed in, ready for fixtures. */
export async function createTestBusiness(db: TestDatabase, name = 'Test Lending', email = `owner+${name.replace(/\W+/g, '').toLowerCase()}@example.com`) {
  await db.raw.exec('RESET ROLE; SET search_path TO vouch;');
  const user = await db.raw.query<{ id: string }>('INSERT INTO users (email, name) VALUES ($1, $2) RETURNING id', [email, 'Owner']);
  const business = await db.raw.query<{ id: string }>('INSERT INTO businesses (name) VALUES ($1) RETURNING id', [name]);
  const userId = user.rows[0].id, businessId = business.rows[0].id;
  await db.raw.query(`INSERT INTO business_members (business_id, user_id, role) VALUES ($1, $2, 'OWNER')`, [businessId, userId]);
  const party = await db.raw.query<{ id: string }>(
    `INSERT INTO parties (business_id, name, kind, roles, is_owner) VALUES ($1, $2, 'PERSON', 'OWNER,INVESTOR', true) RETURNING id`,
    [businessId, 'Owner'],
  );
  return { businessId, userId, ownerPartyId: party.rows[0].id };
}
