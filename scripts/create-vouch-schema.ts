// Creates the multi-lender "vouch" schema in DATABASE_URL, in one transaction.
// Refuses to run if the schema already exists; touches nothing outside it.
import 'dotenv/config';
import { readFileSync } from 'node:fs';
import pg from 'pg';

const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL is not set');

const sql = readFileSync(new URL('../db/vouch-schema.sql', import.meta.url), 'utf8');
const client = new pg.Client({ connectionString: url });
try {
  await client.connect();
} catch (error) {
  console.error((error as { code?: string }).code === '28P01'
    ? 'The database rejected the password. Fix DATABASE_URL in .env and run this again.'
    : `Could not connect: ${(error as Error).message}`);
  process.exit(1);
}

try {
  const existing = await client.query("select 1 from information_schema.schemata where schema_name = 'vouch'");
  if (existing.rowCount) {
    console.log('The vouch schema already exists. Nothing was changed.');
  } else {
    await client.query('BEGIN');
    await client.query(sql);
    await client.query('COMMIT');
    const tables = await client.query("select tablename from pg_tables where schemaname = 'vouch' order by 1");
    console.log(`Created ${tables.rowCount} tables:`);
    for (const row of tables.rows) console.log(`  vouch.${row.tablename}`);
  }
} catch (error) {
  await client.query('ROLLBACK').catch(() => {});
  console.error(`Failed, nothing was created: ${(error as Error).message}`);
  process.exitCode = 1;
} finally {
  await client.end();
}
