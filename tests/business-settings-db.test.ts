import test from 'node:test';
import assert from 'node:assert/strict';
import { db, run, one, all, transaction } from '../src/prisma-db.ts';
import { uuid, now } from '../src/service.prisma.ts';
import { getBusinessSettings, saveBusinessSettings, BUSINESS_SETTINGS_ENTITY_ID } from '../src/business-settings.ts';

// Everything below runs in one transaction that is rolled back, so the database keeps its own settings row (if any).
test('business settings: not set up until saved, then read back and updated in place, audited', async () => {
  const rollback = Error('rollback');
  await assert.rejects(transaction(db, async () => {
    const actor = uuid();
    await run(db, 'INSERT INTO users (id,username,password_hash,created_at) VALUES (?,?,?,?)', actor, 'settings-' + actor, 'test-only', now());
    await run(db, 'DELETE FROM business_settings');
    assert.deepEqual(await getBusinessSettings(), { configured: false, businessName: '', loanTypes: { solo: true, joint: true, through: true } });

    await saveBusinessSettings({ businessName: '  Test Lenders ', loanTypes: { solo: true, joint: true, through: true } }, actor);
    assert.deepEqual(await getBusinessSettings(), { configured: true, businessName: 'Test Lenders', loanTypes: { solo: true, joint: true, through: true } });

    await saveBusinessSettings({ businessName: 'Test Lenders Two', loanTypes: { solo: true, joint: false, through: false } }, actor);
    assert.deepEqual(await getBusinessSettings(), { configured: true, businessName: 'Test Lenders Two', loanTypes: { solo: true, joint: false, through: false } });
    assert.equal((await one(db, 'SELECT COUNT(*) n FROM business_settings')).n, 1, 'still one row');

    await assert.rejects(saveBusinessSettings({ businessName: '', loanTypes: { solo: true } }, actor), /business name/i);
    await assert.rejects(saveBusinessSettings({ businessName: 'X', loanTypes: { solo: false, joint: false, through: false } }, actor), /at least one loan type/i);

    const events = await all(db, "SELECT action,entity_id FROM audit_events WHERE entity='business_settings' AND actor_id=?", actor);
    assert.deepEqual(events.map(e => [e.action, e.entity_id]), [['updated', BUSINESS_SETTINGS_ENTITY_ID], ['updated', BUSINESS_SETTINGS_ENTITY_ID]]);
    // last, because a failed statement aborts the surrounding transaction: the table refuses a second row
    await assert.rejects(run(db, "INSERT INTO business_settings (id,business_name,created_at,updated_at) VALUES (2,'x','t','t')"));
    throw rollback;
  }), (e: any) => e === rollback);
});
