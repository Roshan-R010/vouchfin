// Baseline every real install has, for the isolated test database only: an owner login + owner party
// and cash tracking started. Through partners are ordinary partners: each test adds its own.
// Idempotent. Refuses to run unless DATABASE_URL is the test database (scripts/test-postgres-isolated.ts sets it).
import 'dotenv/config';
import { db, one, run } from '../src/database.ts';

if (!process.env.TEST_DATABASE_URL || process.env.DATABASE_URL !== process.env.TEST_DATABASE_URL)
  throw new Error('Refusing to seed: DATABASE_URL is not TEST_DATABASE_URL. Run it through npm run test:postgres.');

const stamp = new Date().toISOString(), day = '2020-01-01'; // cash cutover before any test loan
// /api/setup gives the owner's login and party the same id; tests rely on it
const OWNER_USER = '00000000-0000-4000-8000-000000000001', OWNER_PARTY = OWNER_USER;

if (!await one('SELECT id FROM users WHERE id=?', OWNER_USER))
  await run("INSERT INTO users (id,username,password_hash,created_at,role) VALUES (?,?,?,?,'OWNER')", OWNER_USER, 'test-owner', 'test-only-no-login', stamp);
if (!await one('SELECT id FROM parties WHERE is_owner=true'))
  await run("INSERT INTO parties (id,name,kind,roles,created_at,is_owner) VALUES (?,?,'PERSON','OWNER,INVESTOR',?,true)", OWNER_PARTY, 'Owner (test)', stamp);
if (!await one('SELECT id FROM cash_cutovers WHERE id=1'))
  await run('INSERT INTO cash_cutovers (id,started_at,effective_date,user_id) VALUES (1,?,?,?)', stamp, day, OWNER_USER);
console.log('Test database baseline ready.');
await db.$disconnect();
