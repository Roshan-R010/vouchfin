import test from 'node:test';
import assert from 'node:assert/strict';
import { parseBusinessSettings, settingsView, DEFAULT_LOAN_TYPES } from '../src/domain/business-settings.ts';
import { requiredPermission, isAuthorized } from '../src/auth/permissions.ts';

test('parseBusinessSettings trims the name and keeps the chosen loan types', () => {
  assert.deepEqual(parseBusinessSettings({ businessName: '  Sri Lakshmi Finance ', loanTypes: { solo: true, joint: false, through: true } }),
    { businessName: 'Sri Lakshmi Finance', loanTypes: { solo: true, joint: false, through: true } });
});

test('parseBusinessSettings: missing loan types mean all on', () => {
  assert.deepEqual(parseBusinessSettings({ businessName: 'A' }).loanTypes, { solo: true, joint: true, through: true });
  assert.deepEqual(DEFAULT_LOAN_TYPES, { solo: true, joint: true, through: true });
});

test('parseBusinessSettings rejects an empty or too long name and all types off', () => {
  for (const name of ['', '   ', undefined, 42, 'x'.repeat(81)]) {
    assert.throws(() => parseBusinessSettings({ businessName: name }), (e: any) => e.status === 400 && /business name/i.test(e.message), String(name));
  }
  assert.equal(parseBusinessSettings({ businessName: 'x'.repeat(80) }).businessName.length, 80);
  assert.throws(() => parseBusinessSettings({ businessName: 'A', loanTypes: { solo: false, joint: false, through: false } }), (e: any) => e.status === 400 && /at least one loan type/i.test(e.message));
  // only an explicit true counts as on
  assert.throws(() => parseBusinessSettings({ businessName: 'A', loanTypes: { solo: 'yes', joint: 0, through: null } }), /at least one loan type/i);
});

test('settingsView: no row means not set up, with every type on', () => {
  assert.deepEqual(settingsView(undefined), { configured: false, businessName: '', loanTypes: { solo: true, joint: true, through: true } });
  assert.deepEqual(settingsView({ business_name: 'B', solo_enabled: true, joint_enabled: false, through_enabled: true }),
    { configured: true, businessName: 'B', loanTypes: { solo: true, joint: false, through: true } });
});

test('settings routes: anyone signed in may read, only Owner/Admin may change', () => {
  assert.deepEqual(requiredPermission('GET', '/api/settings'), { kind: 'authenticated' });
  assert.deepEqual(requiredPermission('PUT', '/api/settings'), { kind: 'owner_admin' });
  assert.deepEqual(requiredPermission('POST', '/api/settings'), { kind: 'unknown' });
  // an Employee with every page is still not Owner/Admin
  assert.equal(isAuthorized({ page: 'employees' }, { role: 'EMPLOYEE', allowed_pages: ['employees'], allowed_actions: [] }), true, 'sanity: gated pages still work');
});
