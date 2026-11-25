import 'dotenv/config';
import { db } from '../src/prisma-db.ts';
import { assignRoles } from '../src/assign-roles.ts';

// Usage: node scripts/assign-roles.ts --owner <email> --admin <email> [--apply]
const arg = (name: string) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };
const owner = arg('--owner'), admin = arg('--admin'), apply = process.argv.includes('--apply');
if (!owner || !admin) throw new Error('Usage: node scripts/assign-roles.ts --owner <email> --admin <email> [--apply]');

try {
  const plan = await assignRoles(owner, admin, apply);
  console.log(plan.steps.join('\n'));
  console.log(apply ? 'Applied.' : 'Dry run only. Re-run with --apply to write these changes.');
} finally {
  await db.$disconnect();
}
