// Phase 3 step 1: browser session authentication for the V2 HTTP API.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createApplication } = require('../src/app.cjs');
const { loadConfig } = require('../src/config.cjs');
const { createLoginRateLimiter, createV2SessionStore } = require('../src/services/v2BrowserSessions.cjs');
const { robot, hardware } = require('./fixtures.cjs');

const token = 'phase-three-bearer-token-32-characters-min';
const secret = 'phase-three-browser-login-secret-0001';
const origin = 'https://robot.example.test';
const devOrigin = 'http://localhost:5173';

function env(overrides = {}) {
  return {
    PORT: '0', SCAN_INTERVAL_MS: '0', V2_DB_PATH: ':memory:',
    V2_ENABLED: 'true', V2_API_TOKEN: token,
    V2_BROWSER_SESSIONS_ENABLED: 'true', V2_BROWSER_LOGIN_SECRET: secret,
    V2_BROWSER_ORIGINS: origin,
    ...overrides
  };
}

function fakeClock(start = Date.parse('2026-11-12T00:00:00Z')) {
  let value = start;
  const clock = () => value;
  clock.advance = ms => { value += ms; };
  return clock;
}

async function start(t, overrides = {}, { clock, controlService } = {}) {
  const stops = [];
  const app = createApplication({
    config: loadConfig(env(overrides)),
    ...(clock ? { clock } : {}),
    discover: async () => [robot],
    controlService: controlService || { async handle(id, body) { stops.push([id, body]); return { stopped: true }; } },
    callRobot: async (_ip, method) => method === 'GetHardwareConfig' ? hardware : [true, {}, method]
  });
  const address = await app.start();
  t.after(() => app.close());
  const port = address.port;
  // Raw node:http so Origin/Cookie headers and every Set-Cookie line are exact.
  function request(method, path, { headers = {}, body } = {}) {
    return new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, method, path, headers }, res => {
        const chunks = [];
        res.on('data', chunk => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json;
          try { json = JSON.parse(text); } catch { json = undefined; }
          resolve({ status: res.statusCode, headers: res.headers, text, json });
        });
      });
      req.on('error', reject);
      if (body !== undefined) req.write(body);
      req.end();
    });
  }
  await request('POST', '/api/discover');
  return { app, request, stops };
}

const cookieName = '__Host-rcsa_v2_sid';
const bearer = { Authorization: `Bearer ${token}` };
const jsonType = { 'Content-Type': 'application/json' };

function sessionCookie(response, name = cookieName) {
  const line = (response.headers['set-cookie'] || []).find(value => value.startsWith(name + '='));
  assert.ok(line, 'Set-Cookie for the session');
  return line.slice(name.length + 1).split(';')[0];
}

async function login(request, { password = secret, headers = {} } = {}) {
  return request('POST', '/api/v2/auth/login', {
    headers: { ...jsonType, Origin: origin, ...headers },
    body: JSON.stringify({ password })
  });
}

async function loggedIn(request) {
  const response = await login(request);
  assert.equal(response.status, 200);
  return { cookie: `${cookieName}=${sessionCookie(response)}`, id: sessionCookie(response), csrf: response.json.data.csrf_token };
}

function stopRequest(request, headers) {
  return request('POST', `/api/v2/robots/${robot.id}/stop`, { headers: { ...jsonType, ...headers }, body: '{}' });
}

function assertNoSecrets(response, extra = []) {
  for (const value of [secret, token, ...extra]) assert.ok(!response.text.includes(value), 'secret leaked in body');
  for (const header of Object.values(response.headers).flat()) {
    for (const value of [secret, token]) assert.ok(!String(header).includes(value), 'secret leaked in header');
  }
}

test('configuration: browser sessions are dark by default and refuse unsafe settings', () => {
  const off = loadConfig({});
  assert.equal(off.v2BrowserSessionsEnabled, false);
  assert.equal(off.v2BrowserLoginSecret, '');
  // Disabled: the secret is not even read into config.
  assert.equal(loadConfig({ V2_BROWSER_LOGIN_SECRET: secret }).v2BrowserLoginSecret, '');
  const on = loadConfig(env());
  assert.equal(on.v2BrowserSessionsEnabled, true);
  assert.deepEqual(on.v2BrowserOrigins, [origin]);
  assert.equal(on.v2SessionInsecureLocalhostDev, false);
  assert.equal(loadConfig(env({ V2_SESSION_INSECURE_LOCALHOST_DEV: 'true', V2_BROWSER_ORIGINS: devOrigin })).v2SessionInsecureLocalhostDev, true);
  for (const bad of [
    { V2_ENABLED: 'false', V2_API_TOKEN: '' },
    { V2_BROWSER_LOGIN_SECRET: '' },
    { V2_BROWSER_LOGIN_SECRET: 'short-secret' },
    { V2_BROWSER_LOGIN_SECRET: token },
    { V2_BROWSER_ORIGINS: '' },
    { V2_BROWSER_ORIGINS: 'https://robot.example.test/path' },
    { V2_BROWSER_ORIGINS: 'not a url' },
    { V2_BROWSER_ORIGINS: 'http://robot.example.test' }, // Secure needs https
    { V2_SESSION_INSECURE_LOCALHOST_DEV: 'true', V2_BROWSER_ORIGINS: 'http://robot.example.test' },
    { V2_SESSION_INSECURE_LOCALHOST_DEV: 'true', V2_BROWSER_ORIGINS: devOrigin, HOST: '0.0.0.0' },
    { V2_SESSION_INSECURE_LOCALHOST_DEV: 'true', V2_BROWSER_ORIGINS: devOrigin, NODE_ENV: 'production' },
    { V2_SESSION_IDLE_MS: '3600000', V2_SESSION_TTL_MS: '600000' },
    { V2_SESSION_MAX: '0' }, { V2_LOGIN_MAX_ATTEMPTS: '0' }
  ]) assert.throws(() => loadConfig(env(bad)), JSON.stringify(bad));
});

test('disabled: auth endpoints stay dark, cookies are ignored and Bearer is unchanged', async t => {
  const { request, app } = await start(t, { V2_BROWSER_SESSIONS_ENABLED: 'false' });
  assert.equal(app.v2BrowserSessions, null);
  const anonymous = await request('POST', '/api/v2/auth/login', { headers: { ...jsonType }, body: JSON.stringify({ password: secret }) });
  // Same as any unknown V2 path: 401 without credentials, 404 with Bearer.
  assert.equal(anonymous.status, 401);
  assert.equal(anonymous.headers['set-cookie'], undefined);
  // While sessions are off the browser origin is not allowed: the outer CORS layer rejects it first.
  const foreign = await request('POST', '/api/v2/auth/login', { headers: { ...jsonType, Origin: origin }, body: JSON.stringify({ password: secret }) });
  assert.equal(foreign.status, 403);
  assert.equal(foreign.headers['set-cookie'], undefined);
  assert.equal((await request('GET', '/api/v2/auth/session', { headers: bearer })).status, 404);
  const cookie = { Cookie: `${cookieName}=${'a'.repeat(43)}` };
  assert.equal((await request('GET', '/api/v2/robots', { headers: cookie })).status, 401);
  assert.equal((await request('GET', '/api/v2/robots', { headers: { ...cookie, ...bearer } })).status, 200);
});

test('V2 disabled entirely: login path is the ordinary V1 not-found', async t => {
  const { request } = await start(t, { V2_ENABLED: 'false', V2_API_TOKEN: '', V2_BROWSER_SESSIONS_ENABLED: 'false' });
  const response = await request('POST', '/api/v2/auth/login', { headers: jsonType, body: JSON.stringify({ password: secret }) });
  assert.equal(response.status, 404);
  assert.equal(response.json.error.code, 'NOT_FOUND');
});

test('login success sets a hardened opaque cookie and never exposes secrets', async t => {
  const { request } = await start(t);
  const response = await login(request);
  assert.equal(response.status, 200);
  assert.equal(response.headers['cache-control'], 'no-store');
  const [line] = response.headers['set-cookie'];
  const id = sessionCookie(response);
  assert.match(id, /^[A-Za-z0-9_-]{43}$/);
  const attributes = line.split(';').slice(1).map(value => value.trim());
  for (const required of ['Path=/', 'HttpOnly', 'SameSite=Strict', 'Secure', 'Max-Age=28800']) {
    assert.ok(attributes.includes(required), required);
  }
  assert.ok(!/domain=/i.test(line), 'no Domain attribute');
  const data = response.json.data;
  assert.equal(data.authenticated, true);
  assert.match(data.csrf_token, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(data.csrf_token, id);
  assert.ok(Date.parse(data.expires_at) > Date.now());
  assertNoSecrets(response, [id]);
});

test('insecure localhost development mode omits Secure and the __Host- prefix only', async t => {
  const { request } = await start(t, { V2_SESSION_INSECURE_LOCALHOST_DEV: 'true', V2_BROWSER_ORIGINS: devOrigin });
  const response = await request('POST', '/api/v2/auth/login', {
    headers: { ...jsonType, Origin: devOrigin }, body: JSON.stringify({ password: secret })
  });
  assert.equal(response.status, 200);
  const [line] = response.headers['set-cookie'];
  assert.match(line, /^rcsa_v2_sid=/);
  assert.match(line, /HttpOnly/);
  assert.match(line, /SameSite=Strict/);
  assert.doesNotMatch(line, /Secure/);
  const cookie = `rcsa_v2_sid=${sessionCookie(response, 'rcsa_v2_sid')}`;
  assert.equal((await request('GET', '/api/v2/robots', { headers: { Cookie: cookie } })).status, 200);
});

test('login failures are generic, set no cookie and never echo input', async t => {
  const { request } = await start(t, { V2_LOGIN_MAX_ATTEMPTS: '100' });
  const wrongPassword = 'definitely-not-the-login-secret';
  const wrong = await login(request, { password: wrongPassword });
  assert.equal(wrong.status, 401);
  assert.equal(wrong.json.code, 'authentication_required');
  assert.equal(wrong.json.title, 'Login failed');
  assert.equal(wrong.headers['set-cookie'], undefined);
  assertNoSecrets(wrong, [wrongPassword]);
  // The Bearer token is not a browser password.
  assert.equal((await login(request, { password: token })).status, 401);

  const cases = [
    [{ headers: { ...jsonType }, body: JSON.stringify({ password: secret }) }, 403], // no Origin
    [{ headers: { ...jsonType, Origin: 'https://evil.example.test' }, body: JSON.stringify({ password: secret }) }, 403],
    [{ headers: { 'Content-Type': 'text/plain', Origin: origin }, body: JSON.stringify({ password: secret }) }, 415],
    [{ headers: { ...jsonType, Origin: origin }, body: JSON.stringify({ password: secret, extra: 1 }) }, 400],
    [{ headers: { ...jsonType, Origin: origin }, body: JSON.stringify({ password: 'x'.repeat(5000) }) }, 413],
    [{ headers: { ...jsonType, Origin: origin, ...bearer }, body: JSON.stringify({ password: secret }) }, 400]
  ];
  for (const [options, status] of cases) {
    const response = await request('POST', '/api/v2/auth/login', options);
    assert.equal(response.status, status, JSON.stringify(options.headers));
    assert.equal(response.headers['set-cookie'], undefined);
    assertNoSecrets(response);
  }
  // Credentials in the URL are refused, and the URL is never echoed.
  const inUrl = await request('POST', `/api/v2/auth/login?password=${secret}`, {
    headers: { ...jsonType, Origin: origin }, body: JSON.stringify({ password: secret })
  });
  assert.equal(inUrl.status, 400);
  assert.equal(inUrl.headers['set-cookie'], undefined);
  assertNoSecrets(inUrl);
  assert.equal((await request('GET', '/api/v2/auth/login')).status, 405);
});

test('V2 reads authenticate with the session cookie; session status returns the CSRF token', async t => {
  const { request } = await start(t);
  const { cookie, csrf, id } = await loggedIn(request);
  const robots = await request('GET', '/api/v2/robots', { headers: { Cookie: cookie } });
  assert.equal(robots.status, 200);
  assert.equal(robots.json.data[0].id, robot.id);
  assert.equal((await request('GET', `/api/v2/robots/${robot.id}/state`, { headers: { Cookie: cookie } })).status, 200);
  const status = await request('GET', '/api/v2/auth/session', { headers: { Cookie: `theme=dark; ${cookie}` } });
  assert.equal(status.status, 200);
  assert.equal(status.json.data.csrf_token, csrf);
  assertNoSecrets(status, [id]);
  // A same-origin read with an allowed Origin also works; a foreign Origin does not.
  assert.equal((await request('GET', '/api/v2/robots', { headers: { Cookie: cookie, Origin: origin } })).status, 200);
  assert.equal((await request('GET', '/api/v2/robots', { headers: { Cookie: cookie, Origin: 'https://evil.example.test' } })).status, 403);
  // Unknown or malformed session IDs: 401 and the cookie is cleared.
  for (const value of ['a'.repeat(43), 'not-a-session', '']) {
    const response = await request('GET', '/api/v2/robots', { headers: { Cookie: `${cookieName}=${value}` } });
    assert.equal(response.status, 401);
    assert.match(response.headers['set-cookie'][0], /Max-Age=0/);
  }
  assert.equal((await request('GET', '/api/v2/auth/session')).status, 401);
});

test('cookie-authenticated writes require exact Origin and the per-session CSRF token', async t => {
  const { request, stops } = await start(t);
  const { cookie, csrf } = await loggedIn(request);
  const other = await loggedIn(request);
  const refused = [
    { Cookie: cookie, Origin: origin },                                          // CSRF missing
    { Cookie: cookie, Origin: origin, 'X-CSRF-Token': 'wrong-token' },           // CSRF wrong
    { Cookie: cookie, Origin: origin, 'X-CSRF-Token': other.csrf },              // another session's token
    { Cookie: cookie, 'X-CSRF-Token': csrf },                                    // Origin missing
    { Cookie: cookie, Origin: 'https://evil.example.test', 'X-CSRF-Token': csrf },// Origin wrong
    { Cookie: cookie, Origin: 'https://robot.example.test:444', 'X-CSRF-Token': csrf } // not exact
  ];
  for (const headers of refused) {
    const response = await stopRequest(request, headers);
    assert.equal(response.status, 403, JSON.stringify(headers));
    assertNoSecrets(response, [csrf]);
  }
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(stops.length, 0, 'no refused request reached the robot');
  // Unknown routes and methods are also behind the CSRF check for cookie writes.
  assert.equal((await request('POST', '/api/v2/robots', { headers: { Cookie: cookie, Origin: origin } })).status, 403);

  const accepted = await stopRequest(request, { Cookie: cookie, Origin: origin, 'X-CSRF-Token': csrf, 'Idempotency-Key': 'browser-stop-key-000001' });
  assert.equal(accepted.status, 202);
  const location = accepted.headers.location;
  assert.match(location, /\/commands\/[0-9a-f-]{36}$/);
  assert.equal((await request('GET', location, { headers: { Cookie: cookie } })).status, 200);
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual(stops, [[robot.id, { action: 'stop' }]]);
});

test('Bearer clients keep current behavior while browser sessions are enabled', async t => {
  const { request, stops } = await start(t);
  const robots = await request('GET', '/api/v2/robots', { headers: bearer });
  assert.equal(robots.status, 200);
  // No Origin, no CSRF token: Bearer writes are unchanged.
  const stop = await stopRequest(request, bearer);
  assert.equal(stop.status, 202);
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(stops.length, 1);
  const wrong = await request('GET', '/api/v2/robots', { headers: { Authorization: 'Bearer wrong' } });
  assert.equal(wrong.status, 401);
  assert.match(wrong.headers['www-authenticate'], /^Bearer/);
  assert.equal((await request('GET', '/api/v2/robots')).status, 401);
  // Bearer idempotency principal is separate from browser sessions.
  const key = { 'Idempotency-Key': 'shared-key-between-principals' };
  const { cookie, csrf } = await loggedIn(request);
  const viaBearer = await stopRequest(request, { ...bearer, ...key });
  const viaCookie = await stopRequest(request, { Cookie: cookie, Origin: origin, 'X-CSRF-Token': csrf, ...key });
  assert.notEqual(viaBearer.json.data.id, viaCookie.json.data.id);
});

test('ambiguous credentials (Bearer + session cookie, or duplicate cookies) are refused', async t => {
  const { request, stops } = await start(t);
  const { cookie, csrf } = await loggedIn(request);
  const both = await request('GET', '/api/v2/robots', { headers: { ...bearer, Cookie: cookie } });
  assert.equal(both.status, 401);
  assert.equal(both.json.title, 'Use exactly one V2 credential');
  const write = await stopRequest(request, { ...bearer, Cookie: cookie, Origin: origin, 'X-CSRF-Token': csrf });
  assert.equal(write.status, 401);
  assert.equal((await request('GET', '/api/v2/robots', { headers: { Authorization: 'Basic abc', Cookie: cookie } })).status, 401);
  const duplicate = await request('GET', '/api/v2/robots', { headers: { Cookie: `${cookie}; ${cookie}` } });
  assert.equal(duplicate.status, 401);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(stops.length, 0);
  // The legitimate session was not disturbed by the refused requests.
  assert.equal((await request('GET', '/api/v2/robots', { headers: { Cookie: cookie } })).status, 200);
});

test('sessions expire by idle timeout and by absolute TTL', async t => {
  const clock = fakeClock();
  const { request, app } = await start(t, { V2_SESSION_TTL_MS: '600000', V2_SESSION_IDLE_MS: '120000' }, { clock });
  const idle = await loggedIn(request);
  clock.advance(119000);
  assert.equal((await request('GET', '/api/v2/robots', { headers: { Cookie: idle.cookie } })).status, 200);
  clock.advance(119000); // activity slid the idle deadline
  assert.equal((await request('GET', '/api/v2/robots', { headers: { Cookie: idle.cookie } })).status, 200);
  clock.advance(121000);
  const expired = await request('GET', '/api/v2/robots', { headers: { Cookie: idle.cookie } });
  assert.equal(expired.status, 401);
  assert.match(expired.headers['set-cookie'][0], /Max-Age=0/);

  const active = await loggedIn(request);
  for (let elapsed = 0; elapsed < 540000; elapsed += 60000) {
    clock.advance(60000);
    assert.equal((await request('GET', '/api/v2/robots', { headers: { Cookie: active.cookie } })).status, 200);
  }
  clock.advance(61000); // past the absolute TTL despite constant activity
  assert.equal((await request('GET', '/api/v2/robots', { headers: { Cookie: active.cookie } })).status, 401);
  assert.equal(app.v2BrowserSessions.sessions.size(), 0);
});

test('login rotates the session: a presented ID is revoked and never reused (fixation)', async t => {
  const { request } = await start(t);
  const first = await loggedIn(request);
  const second = await login(request, { headers: { Cookie: first.cookie } });
  assert.equal(second.status, 200);
  const rotated = sessionCookie(second);
  assert.notEqual(rotated, first.id);
  assert.notEqual(second.json.data.csrf_token, first.csrf);
  assert.equal((await request('GET', '/api/v2/robots', { headers: { Cookie: first.cookie } })).status, 401);
  assert.equal((await request('GET', '/api/v2/robots', { headers: { Cookie: `${cookieName}=${rotated}` } })).status, 200);
  // An attacker-chosen (planted) ID is never adopted.
  const planted = 'P'.repeat(43);
  const fresh = await login(request, { headers: { Cookie: `${cookieName}=${planted}` } });
  assert.notEqual(sessionCookie(fresh), planted);
  assert.equal((await request('GET', '/api/v2/robots', { headers: { Cookie: `${cookieName}=${planted}` } })).status, 401);
});

test('logout is CSRF protected, revokes the session and clears the cookie', async t => {
  const { request, app } = await start(t);
  const { cookie, csrf } = await loggedIn(request);
  for (const headers of [{ Cookie: cookie, Origin: origin }, { Cookie: cookie, 'X-CSRF-Token': csrf },
    { Cookie: cookie, Origin: origin, 'X-CSRF-Token': 'wrong' }]) {
    assert.equal((await request('POST', '/api/v2/auth/logout', { headers })).status, 403);
  }
  assert.equal((await request('GET', '/api/v2/robots', { headers: { Cookie: cookie } })).status, 200, 'still logged in');
  const logout = await request('POST', '/api/v2/auth/logout', { headers: { Cookie: cookie, Origin: origin, 'X-CSRF-Token': csrf } });
  assert.equal(logout.status, 204);
  const cleared = logout.headers['set-cookie'][0];
  assert.match(cleared, new RegExp(`^${cookieName}=;`));
  assert.match(cleared, /Max-Age=0/);
  assert.equal(app.v2BrowserSessions.sessions.size(), 0);
  assert.equal((await request('GET', '/api/v2/robots', { headers: { Cookie: cookie } })).status, 401);
  assert.equal((await request('POST', '/api/v2/auth/logout', { headers: { Cookie: cookie, Origin: origin, 'X-CSRF-Token': csrf } })).status, 401);
  assert.equal((await request('POST', '/api/v2/auth/logout', { headers: { Origin: origin } })).status, 401);
});

test('login attempts are rate limited with Retry-After, also under concurrency', async t => {
  const clock = fakeClock();
  const { request } = await start(t, { V2_LOGIN_MAX_ATTEMPTS: '3', V2_LOGIN_WINDOW_MS: '60000' }, { clock });
  const results = await Promise.all(Array.from({ length: 10 }, () => login(request, { password: 'wrong-password-attempt' })));
  assert.equal(results.filter(response => response.status === 401).length, 3);
  const limited = results.filter(response => response.status === 429);
  assert.equal(limited.length, 7);
  assert.equal(limited[0].json.code, 'too_many_requests');
  assert.equal(limited[0].json.retryable, true);
  assert.equal(limited[0].headers['retry-after'], '60');
  // Even the correct secret is refused while limited, and nothing leaks.
  const correct = await login(request);
  assert.equal(correct.status, 429);
  assert.equal(correct.headers['set-cookie'], undefined);
  clock.advance(30000);
  assert.equal((await login(request)).headers['retry-after'], '30');
  clock.advance(30001);
  assert.equal((await login(request)).status, 200);
});

test('a successful login refunds the window; the global ceiling caps all clients', () => {
  let now = 0;
  const limiter = createLoginRateLimiter({ maxAttempts: 2, globalMaxAttempts: 5, windowMs: 1000, maxClients: 4, now: () => now });
  assert.equal(limiter.admit('a').allowed, true);
  limiter.succeeded('a');
  assert.equal(limiter.admit('a').allowed, true);
  assert.equal(limiter.admit('a').allowed, true);
  assert.equal(limiter.admit('a').allowed, false);
  // Memory stays bounded however many addresses appear.
  for (let index = 0; index < 1000; index++) limiter.admit('client-' + index);
  assert.ok(limiter.trackedClients() <= 4);
  const blocked = limiter.admit('fresh-client');
  assert.equal(blocked.allowed, false, 'global ceiling');
  assert.ok(blocked.retryAfterSeconds >= 1);
  now = 1001;
  assert.equal(limiter.admit('fresh-client').allowed, true, 'window reset');
});

test('session count is bounded: the oldest session is revoked at capacity', async t => {
  const { request, app } = await start(t, { V2_SESSION_MAX: '2' });
  const first = await loggedIn(request);
  const second = await loggedIn(request);
  const third = await loggedIn(request);
  assert.equal(app.v2BrowserSessions.sessions.size(), 2);
  assert.equal((await request('GET', '/api/v2/robots', { headers: { Cookie: first.cookie } })).status, 401);
  assert.equal((await request('GET', '/api/v2/robots', { headers: { Cookie: second.cookie } })).status, 200);
  assert.equal((await request('GET', '/api/v2/robots', { headers: { Cookie: third.cookie } })).status, 200);
});

test('cleanup sweeps expired sessions; the store stores only hashed IDs', () => {
  let now = 0;
  const store = createV2SessionStore({ ttlMs: 1000, idleMs: 500, maxSessions: 10, now: () => now, cleanupIntervalMs: 60000 });
  try {
    const session = store.create();
    store.create();
    assert.equal(store.size(), 2);
    assert.ok(!('id' in store.get(session.id)), 'lookups never return the raw session ID');
    now = 1001;
    store.sweep();
    assert.equal(store.size(), 0);
    assert.equal(store.get(session.id), null);
  } finally { store.close(); }
});

test('clean shutdown revokes all sessions and is idempotent', async t => {
  const { request, app } = await start(t);
  await loggedIn(request);
  assert.equal(app.v2BrowserSessions.sessions.size(), 1);
  await app.close();
  assert.equal(app.v2BrowserSessions.sessions.size(), 0);
  assert.equal(app.v2BrowserSessions.sessions.isClosed(), true);
  assert.throws(() => app.v2BrowserSessions.sessions.create());
  await app.close();
});

test('V1 is unchanged with browser sessions enabled', async t => {
  const { request } = await start(t);
  const { cookie } = await loggedIn(request);
  const health = await request('GET', '/api/health', { headers: { Cookie: cookie } });
  assert.equal(health.status, 200);
  assert.equal(health.json.status, 'ok');
  assert.equal(health.headers['set-cookie'], undefined);
  // V1 writes need no CSRF token and ignore the session cookie.
  assert.equal((await request('POST', '/api/discover', { headers: { Cookie: cookie } })).status, 200);
  // The V2 browser origin is not an allowed origin for V1 routes.
  const v1Foreign = await request('POST', '/api/discover', { headers: { Origin: origin } });
  assert.equal(v1Foreign.status, 403);
  assert.equal(v1Foreign.json.error.code, 'ORIGIN_NOT_ALLOWED');
  const robots = await request('GET', '/api/robots');
  assert.equal(robots.status, 200);
  assert.equal(robots.json.robots[0].id, robot.id);
});
