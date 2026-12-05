// One-time: Active loans that already have everything received become Completed (same rule as completeIfSettled).
// Lists only; pass --apply to change them. Recorded in Activity as the owner.
import 'dotenv/config';
import { db, all, one, transaction } from '../src/prisma-db.ts';
import { completeIfSettled } from '../src/service.prisma.ts';

const apply = process.argv.includes('--apply');
const owner = await one(db, "SELECT id FROM users WHERE role='OWNER' AND revoked_at IS NULL ORDER BY created_at LIMIT 1");
if (!owner) throw new Error('No owner login found.');
const loans = await all(db, `SELECT a.id,a.reference FROM accounts a WHERE a.status='ACTIVE'
  AND COALESCE((SELECT SUM(CASE WHEN r.reversal_of IS NULL THEN r.amount_paise ELSE -r.amount_paise END) FROM receipts r WHERE r.account_id=a.id),0)
   >= a.face_paise-COALESCE((SELECT SUM(i.amount_paise) FROM installments i JOIN installment_decisions d ON d.installment_id=i.id AND d.decision='CANCELLED' WHERE i.account_id=a.id),0)
  ORDER BY a.reference`);
console.log(`${loans.length} fully paid loan(s) still Active: ${loans.map((l: any) => l.reference).join(', ') || 'none'}`);
if (apply && loans.length) {
  let done = 0;
  await transaction(db, async () => { for (const loan of loans) if (await completeIfSettled(loan.id, owner.id)) done++; }, 60000);
  console.log(`Completed ${done}.`);
} else if (loans.length) console.log('Nothing changed. Run again with --apply to complete them.');
await db.$disconnect();
