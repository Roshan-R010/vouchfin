import test from 'node:test';
import assert from 'node:assert/strict';
import { requiredPermission, isAuthorized } from '../src/auth/permissions.ts';

test('saving part payments is gated by the Record payments page', () => {
  const req = requiredPermission('POST', '/api/installments/aaaa1111-2222-3333-4444-555566667777/part-payments');
  assert.deepEqual(req, { kind: 'gated', page: 'receipts' });
  if (req.kind !== 'gated') return;
  assert.equal(isAuthorized(req, { role: 'EMPLOYEE', allowed_pages: ['receipts'], allowed_actions: [] }), true);
  assert.equal(isAuthorized(req, { role: 'EMPLOYEE', allowed_pages: ['loans'], allowed_actions: [] }), false);
});
