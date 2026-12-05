import 'dotenv/config';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const active = process.env.DATABASE_URL;
const test = process.env.TEST_DATABASE_URL;
if (!active || !test) throw new Error('Set DATABASE_URL and TEST_DATABASE_URL to different PostgreSQL databases.');
const identity = (value: string) => {
  const url = new URL(value);
  if (!['postgres:', 'postgresql:'].includes(url.protocol)) throw new Error('Both URLs must be PostgreSQL connection strings.');
  const username=decodeURIComponent(url.username);
  return { host:url.hostname.toLowerCase(), port:url.port||'5432', database:url.pathname, project:username.startsWith('postgres.')?username.slice('postgres.'.length):'' };
};
const source=identity(active),target=identity(test);
if(source.host===target.host&&source.port===target.port&&source.database===target.database&&(!source.project||!target.project||source.project===target.project))throw new Error('TEST_DATABASE_URL may point to the active database; refusing to run database tests.');

// Same files as test:postgres:current, so the two lists never drift apart.
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const files = String(pkg.scripts['test:postgres:current']).split(/\s+/).filter((part: string) => /^tests\/.+\.test\.ts$/.test(part));
if (!files.length) throw new Error('No database tests found in test:postgres:current.');
const env = { ...process.env, DATABASE_URL: test, FINFAM_ISOLATED_DB_TEST: '1' };
const seed = spawnSync(process.execPath, ['scripts/seed-test-database.ts'], { env, stdio: 'inherit' });
if (seed.error || seed.status) throw seed.error || new Error('Could not prepare the test database.');
const child = spawnSync(process.execPath, ['--test', '--test-concurrency=1', ...files], {
  env,
  stdio: 'inherit'
});
if (child.error) throw child.error;
process.exitCode = child.status ?? 1;
