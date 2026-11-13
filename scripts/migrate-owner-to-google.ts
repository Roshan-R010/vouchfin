import 'dotenv/config';
import { db } from '../src/prisma-db.ts';
import { migrateOwnerAccount } from '../src/migrate-owner.ts';

const OWNER_EMAIL = process.env.OWNER_EMAIL;
if (!OWNER_EMAIL) throw new Error('OWNER_EMAIL is required. Set it in your environment before running this script.');

async function main() {
  try {
    const { userId } = await migrateOwnerAccount(OWNER_EMAIL!);
    console.log(userId);
  } finally {
    await db.$disconnect();
  }
}

main().then(() => process.exit(0));
