import test from 'node:test';
import assert from 'node:assert/strict';
import { smoke } from '../cloud-smoke.mjs';

const base = 'https://beta.router.nicx.me';
function fixture(origin, { health = { ok: true, schema_version: 2 }, forbidden = 401,
  identity = { schema_version: 2, environment: origin === 'https://router.nicx.me' ? 'production' : 'beta' },
  legacy = 404, cache = 'no-store', cors = origin, csp = "frame-ancestors 'none'" } = {}) {
  const calls = [];
  const fetcher = async (url, options) => {
    assert.equal(url.origin, origin);
    assert.equal(options.redirect, 'manual');
    assert.ok(options.signal instanceof AbortSignal);
    const requestHeaders = new Headers(options.headers);
    assert.equal(requestHeaders.get('authorization'), null);
    if (url.pathname.startsWith('/api/')) assert.equal(requestHeaders.get('origin'), origin);
    calls.push([url.pathname, options.method ?? 'GET', options.body]);
    const headers = { 'Cache-Control': cache, 'Access-Control-Allow-Origin': cors };
    if (url.pathname === '/api/v2/health') return Response.json(health, { headers });
    if (url.pathname === '/api/v2/environment') return Response.json(identity, { headers });
    if (url.pathname === '/api/v2/credential-check') return new Response('', { status: forbidden, headers });
    if (url.pathname === '/api/v1/health') return new Response('', { status: legacy, headers });
    assert.equal(url.pathname, '/');
    return new Response('fixture', { headers: { 'content-security-policy': csp } });
  };
  return { calls, fetcher };
}
test('checks each approved origin with anonymous no-redirect requests', async () => {
  for (const origin of [base, 'https://router.nicx.me', 'https://beta-nicx-router-monitor.nicx.workers.dev']) {
    const { calls, fetcher } = fixture(origin);
    await smoke(origin, fetcher);
    assert.deepEqual(calls, [
      ['/api/v2/health', 'GET', undefined],
      ['/api/v2/environment', 'GET', undefined],
      ['/api/v2/credential-check', 'POST', '{}'],
      ['/api/v1/health', 'GET', undefined],
      ['/', 'GET', undefined],
    ]);
  }
});
test('rejects missing, noncanonical and foreign origins before requests', async () => {
  for (const value of [undefined, '', 'http://router.nicx.me', base + '/', base + '/api',
    base + '?key=x', 'https://foreign.invalid', 'https://user@router.nicx.me']) {
    await assert.rejects(smoke(value, () => assert.fail('unexpected request')), /exact approved HTTPS/);
  }
});
test('rejects invalid health, auth, legacy, cache, CORS and dashboard responses', async () => {
  for (const options of [
    { health: { ok: true, schema_version: 1 } },
    { health: { ok: true, schema_version: '2' } },
    { health: { ok: true, schema_version: 2, extra: 1 } },
    { health: { ok: false, schema_version: 2 } },
    { identity: { schema_version: 2, environment: 'production' } },
    { identity: { schema_version: 1, environment: 'beta' } },
    { identity: { schema_version: 2, environment: 'beta', extra: true } },
    { forbidden: 200 }, { forbidden: 302 }, { legacy: 200 }, { legacy: 302 }, { cache: 'public' },
    { cors: 'https://router.nicx.me' }, { csp: "frame-ancestors *" },
    { csp: "x-frame-ancestors 'none'" }, { csp: "frame-ancestors 'none' https://example.invalid" },
    { csp: "frame-ancestors *; frame-ancestors 'none'" }, { csp: "report-uri frame-ancestors 'none'" },
  ]) await assert.rejects(smoke(base, fixture(base, options).fetcher));
});
test('propagates failed requests and never falls back', async () => {
  let calls = 0;
  await assert.rejects(smoke(base, async () => {
    calls++;
    throw new Error('fixture network failure');
  }), /fixture network failure/);
  assert.equal(calls, 1);
});
