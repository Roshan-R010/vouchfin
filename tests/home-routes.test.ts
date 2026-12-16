import test from 'node:test';
import assert from 'node:assert/strict';

// The static pages need no database: point DATABASE_URL at a port nothing listens on, so a stray
// query fails fast instead of touching a real database. dotenv never overrides a variable already set.
process.env.DATABASE_URL = 'postgresql://nobody:nothing@127.0.0.1:9/none';
process.env.NODE_ENV = 'test';
const { startServer } = await import('../server.prisma.ts');

async function withServer(fn: (base: string) => Promise<void>) {
  const server = startServer(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  try { await fn(`http://127.0.0.1:${(server.address() as any).port}`); }
  finally { await new Promise<void>(resolve => server.close(() => resolve())); }
}

test('/ serves the Vouch home page with a Start link to /app', () => withServer(async base => {
  const res = await fetch(base + '/');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') || '', /text\/html/);
  assert.ok(res.headers.get('content-security-policy')?.includes("default-src 'self'"), 'same CSP as the app');
  const html = await res.text();
  assert.match(html, /Vouch/);
  assert.match(html, /href="\/app"/, 'Start / Open my account leads to the app');
  assert.match(html, /href="\/home\.css"/);
  assert.ok(!html.includes('/app.js'), 'the home page does not load the app script');
  assert.ok(!/<script(?![^>]*src=)/.test(html), 'no inline scripts (CSP)');
}));

test('/app and /app/ serve the single-page app with absolute asset paths', () => withServer(async base => {
  for (const path of ['/app', '/app/']) {
    const res = await fetch(base + path);
    assert.equal(res.status, 200, path);
    const html = await res.text();
    assert.ok(html.includes('<div id="app">'), path + ' is the app shell');
    assert.ok(html.includes('src="/app.js"') && html.includes('href="/styles.css"'), path + ' keeps absolute asset paths');
    assert.ok(!html.includes('__GOOGLE_CLIENT_ID__'), 'client id placeholder is filled');
  }
}));

test('/home.css and /settings.css are served as CSS; unknown paths are 404', () => withServer(async base => {
  for (const file of ['/home.css', '/settings.css']) {
    const css = await fetch(base + file);
    assert.equal(css.status, 200, file);
    assert.match(css.headers.get('content-type') || '', /text\/css/);
  }
  assert.ok((await (await fetch(base + '/app')).text()).includes('href="/settings.css"'), 'the app links the settings styles');
  assert.equal((await fetch(base + '/nothing-here')).status, 404);
}));
