// Explicit operator-run liveness checks after an authorized activation.
// No credentials, device identity, telemetry or database mutation.
import { pathToFileURL } from 'node:url';

const origins = new Set([
  'https://router.nicx.me',
  'https://beta.router.nicx.me',
  'https://beta-nicx-router-monitor.nicx.workers.dev',
]);

export async function smoke(base, fetcher = fetch) {
  if (typeof base !== 'string' || !origins.has(base)) {
    throw new Error('Set the exact approved HTTPS monitor origin.');
  }
  const request = (path, options = {}) => fetcher(new URL(path, base), {
    ...options,
    signal: AbortSignal.timeout(10000),
    redirect: 'manual',
  });
  const apiHeaders = { Origin: base };
  function checkApi(response, status) {
    if (response.status !== status ||
        response.headers.get('Cache-Control') !== 'no-store' ||
        response.headers.get('Access-Control-Allow-Origin') !== base) {
      throw new Error('Unexpected API status, origin or cache policy.');
    }
  }
  const health = await request('/api/v2/health', { headers: apiHeaders });
  checkApi(health, 200);
  const value = await health.json();
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).length !== 2 || value.ok !== true || value.schema_version !== 2) {
    throw new Error('Unexpected V2 protocol liveness response.');
  }
  const environment = await request('/api/v2/environment', { headers: apiHeaders });
  checkApi(environment, 200);
  const identity = await environment.json();
  const expected = base === 'https://router.nicx.me' ? 'production' : 'beta';
  if (!identity || typeof identity !== 'object' || Array.isArray(identity) ||
      Object.keys(identity).length !== 2 || identity.schema_version !== 2 ||
      identity.environment !== expected) {
    throw new Error('Unexpected V2 destination environment.');
  }
  const forbidden = await request('/api/v2/credential-check', {
    method: 'POST',
    headers: { ...apiHeaders, 'Content-Type': 'application/json' },
    body: '{}',
  });
  checkApi(forbidden, 401);
  // A V1 response must never succeed after the coordinated V2-only switch.
  checkApi(await request('/api/v1/health', { headers: apiHeaders }), 404);
  const page = await request('/');
  const policy = page.headers.get('content-security-policy') ?? '';
  // Require the actual directive, not a substring of a different directive.
  const ancestors = policy.split(',').flatMap(value => value.split(';'))
    .map(value => value.trim().split(/\s+/)).filter(parts => parts[0].toLowerCase() === 'frame-ancestors');
  if (!page.ok || ancestors.length !== 1 || ancestors[0].length !== 2 || ancestors[0][1] !== "'none'") {
    throw new Error('Dashboard or security headers missing.');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await smoke(process.env.MONITOR_URL);
  console.log('V2 protocol liveness, destination identity, anonymous rejection, V1 retirement and dashboard headers passed. Database, installed producer readiness and physical checks remain separate.');
}
