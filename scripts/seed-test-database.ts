// Baseline every real install has, for the isolated test database only: an owner login + owner party,
// the Ganesh / True Finance manager parties at their configured IDs, and cash tracking started.
// Idempotent. Refuses to run unless DATABASE_URL is the test database (scripts/test-postgres-isolated.ts sets it).
import 'dotenv/config';
import { db, one, run } from '../src/prisma-db.ts';
import { externalManagerRules } from '../src/external-managers.ts';

if (!process.env.TEST_DATABASE_URL || process.env.DATABASE_URL !== process.env.TEST_DATABASE_URL)
  throw new Error('Refusing to seed: DATABASE_URL is not TEST_DATABASE_URL. Run it through npm run test:postgres.');

const stamp = new Date().toISOString(), day = '2020-01-01'; // cash cutover before any test loan
// /api/setup gives the owner's login and party the same id; tests rely on it
const OWNER_USER = '00000000-0000-4000-8000-000000000001', OWNER_PARTY = OWNER_USER;

if (!await one(db, 'SELECT id FROM users WHERE id=?', OWNER_USER))
  await run(db, "INSERT INTO users (id,username,password_hash,created_at,role) VALUES (?,?,?,?,'OWNER')", OWNER_USER, 'test-owner', 'test-only-no-login', stamp);
if (!await one(db, 'SELECT id FROM parties WHERE is_owner=true'))
  await run(db, "INSERT INTO parties (id,name,kind,roles,created_at,is_owner) VALUES (?,?,'PERSON','OWNER,INVESTOR',?,true)", OWNER_PARTY, 'Ayyappan (test)', stamp);
const [ganesh, trueFinance] = externalManagerRules();
for (const [id, name, roles] of [[ganesh.id, 'Ganesh (test)', 'MANAGER,INVESTOR'], [trueFinance.id, 'True Finance (test)', 'MANAGER']])
  if (!await one(db, 'SELECT id FROM parties WHERE id=?', id))
    await run(db, "INSERT INTO parties (id,name,kind,roles,created_at) VALUES (?,?,'PERSON',?,?)", id, name, roles, stamp);
if (!await one(db, 'SELECT id FROM cash_cutover WHERE id=1'))
  await run(db, 'INSERT INTO cash_cutover (id,started_at,effective_date,actor_id) VALUES (1,?,?,?)', stamp, day, OWNER_USER);
console.log('Test database baseline ready.');
await db.$disconnect();
