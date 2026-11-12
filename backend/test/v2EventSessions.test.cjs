// Phase 3 step 2: browser-session authentication for the V2 WebSocket event
// stream (/api/v2/robots/{robotId}/events).
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { EventEmitter } = require('node:events');
const WebSocket = require('ws');
const { createApplication } = require('../src/app.cjs');
const { loadConfig } = require('../src/config.cjs');
const { createV2CommandStore } = require('../src/services/v2CommandStore.cjs');
const { createV2EventStream } = require('../src/http/v2Events.cjs');
const { createV2SessionStore } = require('../src/services/v2BrowserSessions.cjs');
const { robot, hardware } = require('./fixtures.cjs');

const token = 'phase-three-ws-bearer-token-32-characters';
const secret = 'phase-three-ws-browser-login-secret-01';
const origin = 'https://robot.example.test';
const cookieName = '__Host-rcsa_v2_sid';
const bearer = { Authorization: `Bearer ${token}` };
const settle = (ms = 10) => new Promise(resolve => setTimeout(resolve, ms));

function fakeClock(start = Date.parse('2026-11-12T00:00:00Z')) {
  let value = start;
  const clock = () => value;
  clock.advance = ms => { value += ms; };
  return clock;
}

async function start(t, overrides = {}, { clock } = {}) {
  let executions = 0;
  const app = createApplication({
    config: loadConfig({
      PORT: '0', SCAN_INTERVAL_MS: '0', V2_DB_PATH: ':memory:',
      V2_ENABLED: 'true', V2_API_TOKEN: token,
      V2_BROWSER_SESSIONS_ENABLED: 'true', V2_BROWSER_LOGIN_SECRET: secret, V2_BROWSER_ORIGINS: origin,
      ...overrides
    }),
    ...(clock ? { clock } : {}),
    discover: async () => [robot],
    controlService: { async handle() { executions++; return { stopped: true }; } },
    callRobot: async (_ip, method) => method === 'GetHardwareConfig' ? hardware : [true, {}, method]
  });
  const address = await app.start();
  t.after(() => app.close());
  const port = address.port;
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
  return {
    app, request, executions: () => executions,
    wsUrl: `ws://127.0.0.1:${port}/api/v2/robots/${robot.id}/events`
  };
}

async function loggedIn(request) {
  const response = await request('POST', '/api/v2/auth/login', {
    headers: { 'Content-Type': 'application/json', Origin: origin },
    body: JSON.stringify({ password: secret })
  });
  assert.equal(response.status, 200);
  const line = response.headers['set-cookie'].find(value => value.startsWith(cookieName + '='));
  const id = line.slice(cookieName.length + 1).split(';')[0];
  return { id, cookie: `${cookieName}=${id}`, csrf: response.json.data.csrf_token };
}

// Resolves with { ws, next, closed } after a 101, or { status, headers, body, text }.
function connect(url, headers = {}, protocols) {
  return new Promise((resolve, reject) => {
    const ws = protocols ? new WebSocket(url, protocols, { headers }) : new WebSocket(url, { headers });
    const inbox = [];
    const waiters = [];
    const closed = new Promise(done => ws.once('close', (code, reason) => done({ code, reason: reason.toString() })));
    ws.on('message', raw => {
      const message = JSON.parse(raw.toString());
      const waiter = waiters.shift();
      if (waiter) waiter(message); else inbox.push(message);
    });
    function next(ms = 2000) {
      if (inbox.length) return Promise.resolve(inbox.shift());
      return new Promise((done, fail) => {
        const waiter = message => { clearTimeout(timer); done(message); };
        const timer = setTimeout(() => { waiters.splice(waiters.indexOf(waiter), 1); fail(new Error('no event')); }, ms);
        waiters.push(waiter);
      });
    }
    ws.once('open', () => resolve({ ws, next, closed }));
    ws.once('unexpected-response', (_request, response) => {
      let text = '';
      response.on('data', chunk => { text += chunk; });
      response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, text, body: text ? JSON.parse(text) : null }));
    });
    ws.once('error', reject);
  });
}

async function open(t, url, headers) {
  const stream = await connect(url, headers);
  assert.ok(stream.ws, `handshake refused: ${stream.status} ${stream.text}`);
  t.after(() => stream.ws.terminate());
  return stream;
}

function within(promise, ms, label) {
  return Promise.race([promise, settle(ms).then(() => { throw new Error(label + ' did not happen within ' + ms + ' ms'); })]);
}

function assertNoLeak(refused, secrets) {
  const everything = refused.text + JSON.stringify(refused.headers);
  for (const value of secrets) assert.ok(!everything.includes(value), 'credential leaked in the handshake refusal');
}

// ---- Bearer regression and dark feature ---------------------------------------

test('Bearer WebSocket clients are unchanged with browser sessions enabled', async t => {
  const { wsUrl } = await start(t);
  // No Origin needed, and an Origin a Bearer client happens to send is ignored as before.
  for (const headers of [bearer, { ...bearer, Origin: 'https://elsewhere.example' }]) {
    const stream = await open(t, wsUrl, headers);
    assert.equal((await stream.next()).type, 'robot.state.snapshot');
  }
  const refused = await connect(wsUrl, { Authorization: 'Bearer wrong' });
  assert.equal(refused.status, 401);
  assert.match(refused.headers['www-authenticate'], /^Bearer/);
});

test('with browser sessions disabled cookies are ignored and Bearer is required', async t => {
  const { app, wsUrl } = await start(t, { V2_BROWSER_SESSIONS_ENABLED: 'false' });
  assert.equal(app.v2BrowserSessions, null);
  const cookie = `${cookieName}=${'A'.repeat(43)}`;
  const refused = await connect(wsUrl, { Cookie: cookie, Origin: origin });
  assert.equal(refused.status, 401, 'a cookie alone is not a credential');
  const stream = await open(t, wsUrl, { ...bearer, Cookie: cookie });
  assert.equal((await stream.next()).type, 'robot.state.snapshot', 'Bearer + stray cookie behaves exactly as before');
});

// ---- Cookie + Origin handshake ----------------------------------------------------

test('one valid session cookie with the exact Origin opens the stream', async t => {
  const { app, request, wsUrl } = await start(t);
  const session = await loggedIn(request);
  const stream = await open(t, wsUrl, { Cookie: session.cookie, Origin: origin });
  const snapshot = await stream.next();
  assert.equal(snapshot.type, 'robot.state.snapshot');
  assert.equal(snapshot.data.state.robot.id, robot.id);
  assert.equal(app.v2Events.sessionClientCount, 1);
  assert.ok(!JSON.stringify(snapshot).includes(session.id), 'the session ID is never sent back');
  assert.ok(!JSON.stringify(snapshot).includes(session.csrf));
});

test('cookie handshakes need an exact allowed Origin', async t => {
  const { request, wsUrl } = await start(t);
  const session = await loggedIn(request);
  for (const headers of [
    { Cookie: session.cookie },
    { Cookie: session.cookie, Origin: 'https://evil.example' },
    { Cookie: session.cookie, Origin: origin + '/' },
    { Cookie: session.cookie, Origin: 'http://robot.example.test' },
    { Cookie: session.cookie, Origin: 'null' }
  ]) {
    const refused = await connect(wsUrl, headers);
    assert.equal(refused.status, 403, JSON.stringify(headers.Origin));
    assert.equal(refused.body.code, 'permission_denied');
    assertNoLeak(refused, [session.id, session.csrf, token, secret]);
  }
  // A refused foreign Origin does not revoke the session.
  const stream = await open(t, wsUrl, { Cookie: session.cookie, Origin: origin });
  assert.equal((await stream.next()).type, 'robot.state.snapshot');
});

test('ambiguous, duplicate and invalid credentials are refused', async t => {
  const { request, wsUrl } = await start(t);
  const one = await loggedIn(request);
  const two = await loggedIn(request);
  const cases = [
    [{ Cookie: one.cookie, Origin: origin, ...bearer }, 401, 'Bearer + cookie'],
    [{ Cookie: `${one.cookie}; ${one.cookie}`, Origin: origin }, 401, 'same cookie twice'],
    [{ Cookie: `${one.cookie}; ${two.cookie}`, Origin: origin }, 401, 'two sessions'],
    [{ Cookie: one.cookie, Origin: origin, Authorization: 'Basic eDp5' }, 401, 'any Authorization + cookie']
  ];
  for (const [headers, status, label] of cases) {
    const refused = await connect(wsUrl, headers);
    assert.equal(refused.status, status, label);
    assert.equal(refused.body.code, 'authentication_required', label);
    assertNoLeak(refused, [one.id, two.id, one.csrf, token]);
  }
  const unknown = await connect(wsUrl, { Cookie: `${cookieName}=${'B'.repeat(43)}`, Origin: origin });
  assert.equal(unknown.status, 401);
  assert.ok(unknown.headers['set-cookie'].some(line => line.startsWith(`${cookieName}=;`) && /Max-Age=0/.test(line)), 'an invalid cookie is cleared');
});

test('credentials in the URL or a subprotocol are refused', async t => {
  const { request, wsUrl } = await start(t);
  const session = await loggedIn(request);
  const headers = { Cookie: session.cookie, Origin: origin };
  for (const query of [`?session=${session.id}`, `?token=${token}`, `?since=0&sid=${session.id}`, `?csrf=${session.csrf}`, `?access_token=${token}`]) {
    const refused = await connect(wsUrl + query, headers);
    assert.equal(refused.status, 400, query);
    assertNoLeak(refused, [session.id, session.csrf, token]);
  }
  for (const [hdrs, protocols] of [[headers, ['rcsa', session.id]], [bearer, [token]], [{ Origin: origin }, [`bearer.${token}`]]]) {
    const refused = await connect(wsUrl, hdrs, protocols);
    assert.equal(refused.status, 400);
    assert.equal(refused.body.code, 'invalid_request');
    assertNoLeak(refused, [session.id, token]);
  }
});

// ---- Session lifetime while connected ------------------------------------------------

test('logout closes that session\'s sockets at once (1008); others stay open', async t => {
  const { app, request, wsUrl } = await start(t); // default 15 s heartbeat: closure is not heartbeat-driven
  const one = await loggedIn(request);
  const two = await loggedIn(request);
  const a = await open(t, wsUrl, { Cookie: one.cookie, Origin: origin });
  const b = await open(t, wsUrl, { Cookie: two.cookie, Origin: origin });
  const n = await open(t, wsUrl, bearer);
  await Promise.all([a.next(), b.next(), n.next()]);
  assert.equal(app.v2Events.sessionClientCount, 2);

  const out = await request('POST', '/api/v2/auth/logout', { headers: { Cookie: one.cookie, Origin: origin, 'X-CSRF-Token': one.csrf } });
  assert.equal(out.status, 204);
  const closed = await within(a.closed, 1000, 'logout closure');
  assert.deepEqual(closed, { code: 1008, reason: 'session_revoked' });
  assert.ok(!closed.reason.includes(one.id));
  await settle(30);
  assert.equal(b.ws.readyState, WebSocket.OPEN, 'another session is unaffected');
  assert.equal(n.ws.readyState, WebSocket.OPEN, 'Bearer clients are unaffected');
  assert.equal(app.v2Events.sessionClientCount, 1);
  // The revoked cookie cannot reconnect.
  assert.equal((await connect(wsUrl, { Cookie: one.cookie, Origin: origin })).status, 401);
});

test('login rotation revokes the presented session and closes its socket', async t => {
  const { request, wsUrl } = await start(t);
  const old = await loggedIn(request);
  const stream = await open(t, wsUrl, { Cookie: old.cookie, Origin: origin });
  await stream.next();
  const rotated = await request('POST', '/api/v2/auth/login', {
    headers: { 'Content-Type': 'application/json', Origin: origin, Cookie: old.cookie },
    body: JSON.stringify({ password: secret })
  });
  assert.equal(rotated.status, 200);
  assert.deepEqual(await within(stream.closed, 1000, 'rotation closure'), { code: 1008, reason: 'session_revoked' });
});

test('idle expiry during a connection closes the socket on the next heartbeat', async t => {
  const clock = fakeClock();
  const { app, request, wsUrl } = await start(t, { V2_EVENT_PING_INTERVAL_MS: '50' }, { clock });
  const session = await loggedIn(request);
  const stream = await open(t, wsUrl, { Cookie: session.cookie, Origin: origin });
  await stream.next();
  await settle(120);
  assert.equal(stream.ws.readyState, WebSocket.OPEN);
  clock.advance(1800000 + 1); // past V2_SESSION_IDLE_MS (default 30 min)
  assert.deepEqual(await within(stream.closed, 1000, 'expiry closure'), { code: 1008, reason: 'session_expired' });
  assert.equal(app.v2Events.sessionClientCount, 0);
  assert.equal(app.v2BrowserSessions.sessions.size(), 0, 'the expired session is gone');
});

test('heartbeats keep an answering socket alive but never past the absolute TTL', async t => {
  const clock = fakeClock();
  const { request, wsUrl } = await start(t, {
    V2_EVENT_PING_INTERVAL_MS: '50', V2_SESSION_TTL_MS: '600000', V2_SESSION_IDLE_MS: '300000'
  }, { clock });
  const session = await loggedIn(request);
  const stream = await open(t, wsUrl, { Cookie: session.cookie, Origin: origin });
  await stream.next();
  for (let step = 0; step < 2; step++) {
    clock.advance(200000); // under the idle window each time
    await settle(150);     // at least one heartbeat slides the idle deadline
    assert.equal(stream.ws.readyState, WebSocket.OPEN, 'still within idle and TTL');
  }
  clock.advance(200001); // total > 600000 = TTL, although idle was just slid
  assert.deepEqual(await within(stream.closed, 1000, 'TTL closure'), { code: 1008, reason: 'session_expired' });
});

// ---- Shutdown and V1 ------------------------------------------------------------------

test('clean shutdown closes cookie streams 1001 and revokes sessions', async t => {
  const { app, request, wsUrl } = await start(t);
  const session = await loggedIn(request);
  const stream = await open(t, wsUrl, { Cookie: session.cookie, Origin: origin });
  await stream.next();
  const closing = app.close();
  assert.equal((await stream.closed).code, 1001);
  await closing;
  assert.equal(app.v2Events.sessionClientCount, 0);
  assert.equal(app.v2BrowserSessions.sessions.size(), 0);
});

test('V1 routes are unchanged with session WebSockets enabled', async t => {
  const { request, executions } = await start(t);
  assert.equal((await request('GET', '/api/health')).status, 200);
  assert.equal((await request('GET', '/api/robots')).status, 200);
  assert.equal(executions(), 0, 'nothing reached the robot');
});

// ---- Unit: absolute deadline timer and bounded session index ---------------------------

function fakeWs() {
  const ws = new EventEmitter();
  Object.assign(ws, {
    OPEN: 1, CLOSED: 3, readyState: 1, sent: [], closeCode: null, closeReason: null, terminated: false,
    send(payload, callback) { this.sent.push(JSON.parse(payload)); setImmediate(callback); },
    ping() { setImmediate(() => this.emit('pong')); },
    close(code, reason) { this.closeCode = code; this.closeReason = reason; },
    terminate() { if (this.terminated) return; this.terminated = true; this.readyState = 3; this.emit('close', 1006, Buffer.alloc(0)); }
  });
  return ws;
}

function unitStream(t, sessions, now) {
  const config = loadConfig({ V2_ENABLED: 'true', V2_API_TOKEN: token });
  const store = createV2CommandStore({ databasePath: ':memory:' });
  const robots = [{ id: 'R1', status: 'online', ip: '192.168.0.9', model: 'm', version: '1', last_seen: new Date().toISOString() }];
  const browserSessions = {
    readCookies: request => (request.headers.cookie ? [request.headers.cookie.split('=')[1]] : []),
    originAllowed: value => value === origin,
    clearCookie: () => `${cookieName}=; Max-Age=0`,
    now,
    sessions
  };
  class FakeServer { handleUpgrade(_r, socket, _h, callback) { callback(socket.next()); } close(callback) { callback?.(); } }
  const stream = createV2EventStream({
    config, browserSessions, commandStore: store, closeGraceMs: 20, WebSocketServer: FakeServer,
    repository: { requireRobot: () => robots[0] },
    compatibility: { listRobots: () => ({ data: robots }), getState: () => ({ data: { robot: robots[0], mode: { phase: 'unknown' } } }) }
  });
  t.after(async () => { await stream.close(); await store.close({ waitMs: 0 }); });
  const attach = id => {
    const ws = fakeWs();
    const socket = Object.assign(new EventEmitter(), { writable: true, written: '', next: () => ws, end(data, cb) { this.written += data; cb?.(); }, destroy() {} });
    stream.handleUpgrade({ url: '/api/v2/robots/R1/events', headers: { cookie: `${cookieName}=${id}`, origin } }, socket, Buffer.alloc(0));
    return { ws, socket };
  };
  return { stream, attach };
}

test('a cookie socket is closed at the absolute deadline without waiting for a heartbeat', async t => {
  let at = 1000;
  const store = createV2SessionStore({ ttlMs: 40, idleMs: 40, maxSessions: 4, now: () => at, cleanupIntervalMs: 60000 });
  t.after(() => store.close());
  const created = store.create();
  const { stream, attach } = unitStream(t, store, () => at);
  const { ws } = attach(created.id);
  assert.equal(ws.closeCode, null);
  assert.equal(stream.sessionClientCount, 1);
  // The deadline timer was set for the 40 ms left on the session clock; the
  // heartbeat (15 s default) plays no part here.
  await settle(100);
  assert.equal(ws.closeCode, 1008);
  assert.equal(ws.closeReason, 'session_expired');
  assert.equal(stream.sessionClientCount, 0);
});

test('a session ending notifies only its own sockets; the index holds refs, not IDs', async t => {
  const store = createV2SessionStore({ ttlMs: 600000, idleMs: 600000, maxSessions: 2, cleanupIntervalMs: 60000 });
  t.after(() => store.close());
  const ended = [];
  store.onEnd((ref, reason) => ended.push([ref, reason]));
  const a = store.create();
  const b = store.create();
  assert.notEqual(a.ref, a.id);
  assert.match(a.ref, /^[0-9a-f]{64}$/);
  const { stream, attach } = unitStream(t, store, Date.now);
  const one = attach(a.id).ws;
  const other = attach(b.id).ws;
  assert.equal(stream.sessionClientCount, 2);
  store.revoke(a.id);
  assert.equal(one.closeCode, 1008);
  assert.equal(one.closeReason, 'session_revoked');
  assert.equal(other.closeCode, null);
  // Capacity eviction is a revocation too.
  store.create();
  store.create();
  assert.equal(other.closeCode, 1008);
  assert.ok(ended.every(([ref]) => /^[0-9a-f]{64}$/.test(ref) && ref !== a.id && ref !== b.id));
  assert.deepEqual(ended.slice(0, 2).map(([, reason]) => reason), ['revoked', 'revoked']);
  // refresh never extends the absolute deadline
  const c = store.create();
  const refreshed = store.refresh(c.ref);
  assert.equal(refreshed.expiresMs, c.expiresMs);
  assert.ok(refreshed.idleExpiresMs <= refreshed.expiresMs);
  assert.equal(store.peek('not-a-ref'), null);
});
