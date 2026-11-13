// Localhost-only automatic browser session (V2_BROWSER_AUTO_LOCALHOST).
// POST /api/v2/auth/auto-session issues the ordinary browser session cookie to
// a same-origin page on this computer. All values below are fictional.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createApplication } = require('../src/app.cjs');
const { loadConfig } = require('../src/config.cjs');
const { isLoopbackPeer } = require('../src/http/v2Routes.cjs');
const { robot, hardware } = require('./fixtures.cjs');

const token = 'auto-session-test-bearer-token-32-chars-min';
const secret = 'auto-session-test-login-secret-000001';
const origin = 'http://localhost:5173';
const host = 'localhost:5173';
const cookieName = 'rcsa_v2_sid';

function env(overrides = {}) {
  return {
    PORT: '0', SCAN_INTERVAL_MS: '0', V2_DB_PATH: ':memory:', HOST: '127.0.0.1',
    V2_ENABLED: 'true', V2_API_TOKEN: token,
    V2_BROWSER_SESSIONS_ENABLED: 'true', V2_BROWSER_LOGIN_SECRET: secret,
    V2_BROWSER_ORIGINS: origin, V2_SESSION_INSECURE_LOCALHOST_DEV: 'true',
    V2_BROWSER_AUTO_LOCALHOST: 'true',
    ...overrides
  };
}

async function start(t, overrides = {}) {
  const app = createApplication({
    config: loadConfig(env(overrides)),
    discover: async () => [robot],
    controlService: { async handle() { return { stopped: true }; } },
    callRobot: async (_ip, method) => method === 'GetHardwareConfig' ? hardware : [true, {}, method]
  });
  // A test-only header makes the gateway see the request as coming from another
  // machine (a real remote peer cannot be created inside one test process).
  app.server.prependListener('request', request => {
    const peer = request.headers['x-test-peer'];
    if (peer) Object.defineProperty(request.socket, 'remoteAddress', { value: peer, configurable: true });
  });
  const address = await app.start();
  t.after(() => app.close());
  function request(method, path, { headers = {}, body } = {}) {
    return new Promise((resolve, reject) => {
      // agent: false = a fresh socket per request, so a faked peer never leaks
      // into the next request through keep-alive.
      const req = http.request({ host: '127.0.0.1', port: address.port, method, path, headers, agent: false }, res => {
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
  return { app, request };
}

// What the dashboard's fetch sends for the bootstrap (same origin).
const browserHeaders = (extra = {}) => ({
  Host: host, Origin: origin, 'Sec-Fetch-Site': 'same-origin', 'X-RCSA-Auto-Session': '1', ...extra
});
const autoSession = (request, headers = browserHeaders(), body) => request('POST', '/api/v2/auth/auto-session', { headers, body });

function sessionCookie(response) {
  const line = (response.headers['set-cookie'] || []).find(value => value.startsWith(cookieName + '='));
  assert.ok(line, 'Set-Cookie for the session');
  return { line, id: line.slice(cookieName.length + 1).split(';')[0] };
}
function assertNoSecrets(response) {
  const all = response.text + JSON.stringify(response.headers);
  assert.ok(!all.includes(token), 'V2_API_TOKEN must never be sent');
  assert.ok(!all.includes(secret), 'V2_BROWSER_LOGIN_SECRET must never be sent');
}
function assertRefused(response, status = 403) {
  assert.equal(response.status, status);
  assert.equal(response.headers['set-cookie'], undefined, 'no session cookie on a refusal');
  assertNoSecrets(response);
}

// ---------- Config guards ----------

test('config: auto-session is off by default and accepted only with every localhost guard', () => {
  assert.equal(loadConfig({}).v2BrowserAutoLocalhost, false);
  assert.equal(loadConfig(env({ V2_BROWSER_AUTO_LOCALHOST: 'false' })).v2BrowserAutoLocalhost, false);
  assert.equal(loadConfig(env()).v2BrowserAutoLocalhost, true);
  for (const value of ['localhost', '::1']) assert.equal(loadConfig(env({ HOST: value })).v2BrowserAutoLocalhost, true);
  const many = 'http://localhost:3000,http://127.0.0.1:3000,http://[::1]:3000';
  assert.equal(loadConfig(env({ V2_BROWSER_ORIGINS: many })).v2BrowserAutoLocalhost, true);
});

test('config: auto-session=true is refused when any guard is missing', () => {
  const cases = [
    [{ V2_ENABLED: 'false', V2_BROWSER_SESSIONS_ENABLED: 'false' }, /V2_ENABLED=true/],
    [{ V2_BROWSER_SESSIONS_ENABLED: 'false' }, /V2_BROWSER_SESSIONS_ENABLED=true/],
    [{ V2_SESSION_INSECURE_LOCALHOST_DEV: 'false', V2_BROWSER_ORIGINS: 'https://robot.example.test' }, /V2_SESSION_INSECURE_LOCALHOST_DEV=true/],
    [{ HOST: '0.0.0.0' }, /HOST/],
    [{ HOST: '192.168.0.50' }, /HOST/],
    [{ NODE_ENV: 'production' }, /production/],
    [{ V2_BROWSER_ORIGINS: 'http://robot.example.test' }, /localhost/],
    [{ V2_BROWSER_ORIGINS: 'http://localhost:5173,http://robot.example.test' }, /localhost/],
    [{ V2_BROWSER_AUTO_LOCALHOST: 'yes' }, /true, false, 1 or 0/]
  ];
  for (const [overrides, message] of cases) {
    assert.throws(() => loadConfig(env(overrides)), message, JSON.stringify(overrides));
  }
});

test('loopback peer check accepts only 127.0.0.0/8, ::1 and mapped 127.x', () => {
  for (const value of ['127.0.0.1', '127.8.9.10', '::1', '::ffff:127.0.0.1', '::FFFF:127.0.0.2']) assert.equal(isLoopbackPeer(value), true, value);
  for (const value of ['192.168.0.20', '10.0.0.1', '::ffff:192.168.0.20', '::', '0.0.0.0', '128.0.0.1', 'localhost', '', undefined, null]) {
    assert.equal(isLoopbackPeer(value), false, String(value));
  }
});

// ---------- Success, reload, rotation ----------

test('a same-origin localhost page gets the ordinary HttpOnly SameSite=Strict session', async t => {
  const { request, app } = await start(t);
  const health = await request('GET', '/api/health', { headers: { Host: host } });
  assert.equal(health.json.v2BrowserAutoSession, true);
  assertNoSecrets(health);

  const response = await autoSession(request);
  assert.equal(response.status, 200);
  assertNoSecrets(response);
  const { line, id } = sessionCookie(response);
  assert.match(line, /; Path=\/; HttpOnly; SameSite=Strict; Max-Age=\d+$/);
  assert.equal(response.json.data.authenticated, true);
  assert.match(response.json.data.csrf_token, /^[A-Za-z0-9_-]{43}$/);
  assert.ok(!response.text.includes(id), 'the session ID is only in the HttpOnly cookie');
  assert.equal(app.v2BrowserSessions.sessions.size(), 1);

  // The session is the existing browser session: V2 reads work with the cookie,
  // writes still need the CSRF token.
  const cookie = `${cookieName}=${id}`;
  const robots = await request('GET', '/api/v2/robots', { headers: { Host: host, Cookie: cookie } });
  assert.equal(robots.status, 200);
  const noCsrf = await request('POST', `/api/v2/robots/${robot.id}/stop`, {
    headers: { Host: host, Origin: origin, Cookie: cookie, 'Content-Type': 'application/json' }, body: '{}'
  });
  assert.equal(noCsrf.status, 403);
});

test('page reload recovers the same session; a second bootstrap rotates it', async t => {
  const { request, app } = await start(t);
  const first = await autoSession(request);
  const cookie = `${cookieName}=${sessionCookie(first).id}`;

  const reload = await request('GET', '/api/v2/auth/session', { headers: { Host: host, Cookie: cookie } });
  assert.equal(reload.status, 200);
  assert.equal(reload.json.data.csrf_token, first.json.data.csrf_token);

  const second = await autoSession(request, browserHeaders({ Cookie: cookie }));
  assert.equal(second.status, 200);
  assert.notEqual(sessionCookie(second).id, sessionCookie(first).id);
  assert.equal(app.v2BrowserSessions.sessions.size(), 1, 'the presented session was revoked');
  const old = await request('GET', '/api/v2/auth/session', { headers: { Host: host, Cookie: cookie } });
  assert.equal(old.status, 401);
});

test('loopback variations: 127.0.0.1 and [::1] origins, no Fetch Metadata, IPv4-mapped peer', async t => {
  const { request } = await start(t, { V2_BROWSER_ORIGINS: 'http://localhost:5173,http://127.0.0.1:5173,http://[::1]:5173' });
  for (const [h, o] of [['127.0.0.1:5173', 'http://127.0.0.1:5173'], ['[::1]:5173', 'http://[::1]:5173'], ['LOCALHOST:5173', origin]]) {
    const response = await autoSession(request, browserHeaders({ Host: h, Origin: o }));
    assert.equal(response.status, 200, h);
  }
  // Older browsers send no Sec-Fetch-Site; the other checks still apply.
  const noMetadata = browserHeaders();
  delete noMetadata['Sec-Fetch-Site'];
  assert.equal((await autoSession(request, noMetadata)).status, 200);
  assert.equal((await autoSession(request, browserHeaders({ 'X-Test-Peer': '::ffff:127.0.0.1' }))).status, 200);
  assert.equal((await autoSession(request, browserHeaders({ 'X-Test-Peer': '::1' }))).status, 200);
});

// ---------- Refusals ----------

test('foreign or mismatched Origin is refused', async t => {
  const { request, app } = await start(t);
  for (const o of ['http://evil.example.test', 'http://127.0.0.1:5173', 'http://localhost:5174', 'null']) {
    assertRefused(await autoSession(request, browserHeaders({ Origin: o })));
  }
  assert.equal(app.v2BrowserSessions.sessions.size(), 0);
});

test('missing or wrong custom header is refused', async t => {
  const { request } = await start(t);
  const missing = browserHeaders();
  delete missing['X-RCSA-Auto-Session'];
  assertRefused(await autoSession(request, missing));
  for (const value of ['0', 'true', '01']) assertRefused(await autoSession(request, browserHeaders({ 'X-RCSA-Auto-Session': value })));
});

test('cross-site, same-site or navigation Fetch Metadata is refused', async t => {
  const { request } = await start(t);
  for (const site of ['cross-site', 'same-site', 'none']) {
    assertRefused(await autoSession(request, browserHeaders({ 'Sec-Fetch-Site': site })));
  }
});

test('a remote peer is refused even with perfect headers', async t => {
  const { request } = await start(t);
  for (const peer of ['192.168.0.20', '::ffff:192.168.0.20', '10.1.2.3']) {
    assertRefused(await autoSession(request, browserHeaders({ 'X-Test-Peer': peer })));
  }
});

test('DNS rebinding: a Host that is not an allowed origin is refused', async t => {
  const { request } = await start(t);
  const noOrigin = browserHeaders({ Host: 'rebind.example.test:5173' });
  delete noOrigin.Origin;
  assertRefused(await autoSession(request, noOrigin));
});

test('bearer requests, bodies, query strings and GET are refused', async t => {
  const { request } = await start(t);
  assertRefused(await autoSession(request, browserHeaders({ Authorization: `Bearer ${token}` })), 400);
  assertRefused(await autoSession(request, browserHeaders({ 'Content-Type': 'application/json' }), '{"password":"x"}'), 400);
  assertRefused(await request('POST', '/api/v2/auth/auto-session?x=1', { headers: browserHeaders() }), 400);
  assertRefused(await request('GET', '/api/v2/auth/auto-session', { headers: browserHeaders() }), 405);
});

test('flag off: the endpoint does not exist and /api/health does not advertise it', async t => {
  const { request } = await start(t, { V2_BROWSER_AUTO_LOCALHOST: 'false' });
  assertRefused(await autoSession(request), 404);
  const health = await request('GET', '/api/health', { headers: { Host: host } });
  assert.equal(Object.hasOwn(health.json, 'v2BrowserAutoSession'), false);
  // Manual login still works.
  const login = await request('POST', '/api/v2/auth/login', {
    headers: { Host: host, Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ password: secret })
  });
  assert.equal(login.status, 200);
});

test('V2 off entirely: no endpoint, no advertisement', async t => {
  const { request } = await start(t, {
    V2_ENABLED: 'false', V2_BROWSER_SESSIONS_ENABLED: 'false', V2_BROWSER_AUTO_LOCALHOST: 'false'
  });
  assert.equal((await autoSession(request)).headers['set-cookie'], undefined);
  const health = await request('GET', '/api/health', { headers: { Host: host } });
  assert.equal(Object.hasOwn(health.json, 'v2BrowserAutoSession'), false);
});
