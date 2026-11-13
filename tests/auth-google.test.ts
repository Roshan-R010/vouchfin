import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyGoogleIdToken, type IdTokenClient } from '../src/auth/google.ts';

const fakeClient = (payload: any): IdTokenClient => ({
  verifyIdToken: async () => ({ getPayload: () => payload }),
});

test('verifyGoogleIdToken returns the identity for a valid, verified token', async () => {
  const client = fakeClient({ email: 'a@example.com', sub: '123', email_verified: true });
  const identity = await verifyGoogleIdToken('token', 'client-id', client);
  assert.deepEqual(identity, { email: 'a@example.com', sub: '123', emailVerified: true });
});

test('verifyGoogleIdToken rejects when email_verified is false', async () => {
  const client = fakeClient({ email: 'a@example.com', sub: '123', email_verified: false });
  await assert.rejects(verifyGoogleIdToken('token', 'client-id', client), /Could not verify Google sign-in\./);
});

test('verifyGoogleIdToken rejects when the underlying client throws (bad signature/audience/expiry)', async () => {
  const client: IdTokenClient = { verifyIdToken: async () => { throw new Error('Wrong recipient'); } };
  await assert.rejects(verifyGoogleIdToken('token', 'client-id', client), /Could not verify Google sign-in\./);
});

test('verifyGoogleIdToken rejects when email or sub is missing from the payload', async () => {
  const client = fakeClient({ email_verified: true, sub: '123' });
  await assert.rejects(verifyGoogleIdToken('token', 'client-id', client));
});
