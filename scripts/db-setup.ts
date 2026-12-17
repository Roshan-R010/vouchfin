// Prepares the Vouch database: the vouch schema, the vouch_app role the server connects
// as, and VOUCH_DATABASE_URL in .env. Run as the owner (DATABASE_URL).
//
//   node scripts/db-setup.ts
//
// Safe to re-run. It refuses to rebuild a schema that holds any rows, so it can never
// throw away real lender data; the password is regenerated each run and never printed.
import 'dotenv/config';
import { readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import pg from 'pg';

const APP_ROLE = 'vouch_app';
const ownerUrl = process.env.DATABASE_URL;
if (!ownerUrl) throw new Error('DATABASE_URL is not set in .env');

// letters and digits only: a password that survives being pasted into a URL
const newPassword = () => randomBytes(48).toString('base64').replace(/[^A-Za-z0-9]/g, '').slice(0, 40);

const quoteIdent = (name: string) => `"${name.replace(/"/g, '""')}"`;
// Passwords cannot be bound as parameters in DDL. Safe here because newPassword()
// only ever produces letters and digits.
const quoteLiteral = (value: string) => `'${value.replace(/'/g, "''")}'`;

const schemaSql = readFileSync(new URL('../db/vouch-schema.sql', import.meta.url), 'utf8');
const owner = new pg.Client({ connectionString: ownerUrl });

try {
  await owner.connect();
} catch (error) {
  const code = (error as { code?: string }).code;
  console.error(code === '28P01'
    ? 'The database rejected the password in DATABASE_URL. Fix it in .env and run this again.'
    : `Could not connect: ${(error as Error).message}`);
  process.exit(1);
}

async function rowsInSchema(): Promise<number | null> {
  const present = await owner.query("SELECT 1 FROM information_schema.schemata WHERE schema_name = 'vouch'");
  if (!present.rowCount) return null;
  const tables = await owner.query("SELECT table_name FROM information_schema.tables WHERE table_schema = 'vouch'");
  let total = 0;
  for (const { table_name } of tables.rows) {
    const count = await owner.query(`SELECT count(*)::int AS n FROM vouch.${quoteIdent(table_name)}`);
    total += count.rows[0].n;
  }
  return total;
}

try {
  const existingRows = await rowsInSchema();
  if (existingRows !== null && existingRows > 0) {
    console.error(`The vouch schema already holds ${existingRows} rows. Nothing was changed.`);
    console.error('Rebuilding would delete them, so this script stops here.');
    process.exit(1);
  }

  // The server connects as this role. It owns nothing and has no BYPASSRLS, so the
  // row-level-security policies in the schema actually apply to it. Once it exists its
  // password stays as it is: re-running this to change the schema must not lock the
  // server out, and on a managed database we may not be allowed to alter the role anyway.
  const roleExists = (await owner.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [APP_ROLE])).rowCount! > 0;
  const keptUrl = roleExists ? process.env.VOUCH_DATABASE_URL : undefined;
  if (roleExists && !keptUrl) {
    console.error(`The ${APP_ROLE} role exists but VOUCH_DATABASE_URL is missing from .env,`);
    console.error('so its password is unknown. Drop the role as the database owner and run this again.');
    process.exit(1);
  }
  const password = keptUrl ? decodeURIComponent(new URL(keptUrl).password) : newPassword();

  await owner.query('BEGIN');
  if (existingRows !== null) {
    console.log('Rebuilding the empty vouch schema.');
    await owner.query('DROP SCHEMA vouch CASCADE');
  }
  await owner.query(schemaSql);

  if (!roleExists)
    await owner.query(`CREATE ROLE ${APP_ROLE} WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS PASSWORD ${quoteLiteral(password)}`);
  await owner.query(`GRANT CONNECT ON DATABASE ${quoteIdent(decodeURIComponent(new URL(ownerUrl).pathname.slice(1)))} TO ${APP_ROLE}`);
  await owner.query(`GRANT USAGE ON SCHEMA vouch TO ${APP_ROLE}`);
  await owner.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA vouch TO ${APP_ROLE}`);
  // already set when the role was created, and a managed database may refuse to re-set it
  if (!roleExists) await owner.query(`ALTER ROLE ${APP_ROLE} SET search_path = vouch`);
  // no CREATE on the schema: migrations stay with the owner role
  await owner.query('COMMIT');

  const appUrl = (() => {
    const u = new URL(ownerUrl);
    // Supabase's pooler routes on "<role>.<project ref>"
    const ref = decodeURIComponent(u.username).split('.')[1];
    u.username = ref ? `${APP_ROLE}.${ref}` : APP_ROLE;
    u.password = password;
    return u.toString();
  })();

  const check = new pg.Client({ connectionString: appUrl });
  let connected = false;
  try {
    await check.connect();
    const who = await check.query('SELECT current_user, current_setting($1) AS path', ['search_path']);
    const bypass = await check.query('SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user');
    console.log(`Connected as ${who.rows[0].current_user} (search_path ${who.rows[0].path}, bypassrls ${bypass.rows[0].rolbypassrls}).`);
    connected = true;
    await check.end();
  } catch (error) {
    console.error(`The ${APP_ROLE} role was created but could not connect: ${(error as Error).message}`);
    await check.end().catch(() => {});
  }

  const envPath = new URL('../.env', import.meta.url);
  const env = readFileSync(envPath, 'utf8');
  const line = `VOUCH_DATABASE_URL=${appUrl}`;
  writeFileSync(envPath, /^VOUCH_DATABASE_URL=.*$/m.test(env)
    ? env.replace(/^VOUCH_DATABASE_URL=.*$/m, line)
    : `${env.replace(/\s*$/, '')}\n${line}\n`);
  console.log('Wrote VOUCH_DATABASE_URL to .env.');

  const tables = await owner.query("SELECT count(*)::int AS n FROM pg_tables WHERE schemaname = 'vouch'");
  const policies = await owner.query("SELECT count(*)::int AS n FROM pg_policies WHERE schemaname = 'vouch'");
  console.log(`${tables.rows[0].n} tables, ${policies.rows[0].n} policies.`);
  if (!connected) process.exitCode = 1;
} catch (error) {
  await owner.query('ROLLBACK').catch(() => {});
  console.error(`Failed, nothing was changed: ${(error as Error).message}`);
  process.exitCode = 1;
} finally {
  await owner.end();
}
