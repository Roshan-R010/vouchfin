import { test } from 'node:test';
import assert from 'node:assert/strict';

function withEnv(vars: Record<string, string>, fn: () => Promise<void>) {
  const saved: Record<string, string | undefined> = {};
  for (const key of Object.keys(vars)) { saved[key] = process.env[key]; process.env[key] = vars[key]; }
  return fn().finally(() => { for (const key of Object.keys(vars)) process.env[key] = saved[key]; });
}

function withFetch(stub: typeof fetch, fn: () => Promise<void>) {
  const original = globalThis.fetch;
  globalThis.fetch = stub;
  return fn().finally(() => { globalThis.fetch = original; });
}

test('deleteDocument throws if SUPABASE_URL is not configured', async () => {
  delete process.env.SUPABASE_URL;
  const { deleteDocument } = await import('../src/document-storage.ts');
  await assert.rejects(() => deleteDocument('a/b.pdf'), /SUPABASE_URL/);
});

test('deleteDocument treats a plain HTTP 404 as success', async () => {
  await withEnv({ SUPABASE_URL: 'https://example.test', SUPABASE_SERVICE_ROLE_KEY: 'key' }, async () => {
    await withFetch(async () => ({ ok: false, status: 404, text: async () => 'not found' } as any), async () => {
      const { deleteDocument } = await import('../src/document-storage.ts');
      await deleteDocument('a/b.pdf');
    });
  });
});

test('deleteDocument treats a 400 with a not_found body as success', async () => {
  await withEnv({ SUPABASE_URL: 'https://example.test', SUPABASE_SERVICE_ROLE_KEY: 'key' }, async () => {
    await withFetch(async () => ({ ok: false, status: 400, text: async () => JSON.stringify({ statusCode: '404', error: 'not_found', message: 'Object not found' }) } as any), async () => {
      const { deleteDocument } = await import('../src/document-storage.ts');
      await deleteDocument('a/b.pdf');
    });
  });
});

test('deleteDocument throws on a genuine failure', async () => {
  await withEnv({ SUPABASE_URL: 'https://example.test', SUPABASE_SERVICE_ROLE_KEY: 'key' }, async () => {
    await withFetch(async () => ({ ok: false, status: 500, text: async () => 'server error' } as any), async () => {
      const { deleteDocument } = await import('../src/document-storage.ts');
      await assert.rejects(() => deleteDocument('a/b.pdf'), /server error/);
    });
  });
});

test('signDocumentUrl appends &download= only when a filename is given', async () => {
  await withEnv({ SUPABASE_URL: 'https://example.test', SUPABASE_SERVICE_ROLE_KEY: 'key' }, async () => {
    await withFetch(async () => ({ ok: true, json: async () => ({ signedURL: '/object/sign/loan-documents/a/b.pdf?token=xyz' }) } as any), async () => {
      const { signDocumentUrl } = await import('../src/document-storage.ts');
      const withName = await signDocumentUrl('a/b.pdf', 60, 'agreement.pdf');
      assert.ok(withName.endsWith('&download=agreement.pdf'));
      const withoutName = await signDocumentUrl('a/b.pdf', 60);
      assert.ok(!withoutName.includes('&download='));
    });
  });
});
