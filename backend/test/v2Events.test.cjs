// V2 WebSocket event stream (/api/v2/robots/{robotId}/events).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const WebSocket = require('ws');
const { createApplication } = require('../src/app.cjs');
const { loadConfig } = require('../src/config.cjs');
const { createRobotRepository } = require('../src/repositories/robotRepository.cjs');
const { createV2CommandStore } = require('../src/services/v2CommandStore.cjs');
const { createV2EventStream } = require('../src/http/v2Events.cjs');
const { robot, hardware } = require('./fixtures.cjs');

const token = 'phase-one-test-token-32-characters-minimum';
const auth = { Authorization: `Bearer ${token}` };
const settle = (ms = 10) => new Promise(resolve => setTimeout(resolve, ms));

async function start(t, { enabled = true, env = {}, controlService, repository, discover, clock } = {}) {
  const calls = [];
  const app = createApplication({
    config: loadConfig({
      PORT: '0', SCAN_INTERVAL_MS: '0',
      V2_ENABLED: enabled ? 'true' : 'false',
      V2_API_TOKEN: enabled ? token : '',
      V2_DB_PATH: ':memory:',
      ...env
    }),
    ...(repository ? { repository } : {}),
    ...(clock ? { clock } : {}),
    discover: discover || (async () => [robot]),
    ...(controlService ? { controlService } : {}),
    callRobot: async (_ip, method) => {
      calls.push(method);
      if (method === 'GetHardwareConfig') return hardware;
      return [true, {}, method];
    }
  });
  const address = await app.start();
  t.after(() => app.close());
  return {
    app, calls,
    base: `http://127.0.0.1:${address.port}`,
    wsBase: `ws://127.0.0.1:${address.port}`
  };
}

// Resolves with { ws, next, closed } after a 101, or { status, headers, body }
// when the handshake is refused.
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
        const timer = setTimeout(() => {
          waiters.splice(waiters.indexOf(waiter), 1);
          fail(new Error('no event within ' + ms + ' ms'));
        }, ms);
        waiters.push(waiter);
      });
    }
    async function nextOfType(type, ms) {
      for (;;) {
        const message = await next(ms);
        if (message.type === type) return message;
      }
    }
    ws.once('open', () => resolve({ ws, next, nextOfType, closed, pending: () => inbox.length }));
    ws.once('unexpected-response', (_request, response) => {
      let body = '';
      response.on('data', chunk => { body += chunk; });
      response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, text: body, body: body ? JSON.parse(body) : null }));
    });
    ws.once('error', reject);
  });
}

async function openStream(t, wsBase, query = '') {
  const stream = await connect(`${wsBase}/api/v2/robots/${robot.id}/events${query}`, auth);
  assert.ok(stream.ws, `handshake refused: ${stream.status}`);
  t.after(() => stream.ws.terminate());
  return stream;
}

function stop(base) {
  return fetch(base + `/api/v2/robots/${robot.id}/stop`, {
    method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: '{}'
  });
}

async function commandEvents(stream, count) {
  const events = [];
  while (events.length < count) events.push(await stream.nextOfType('command.status.changed'));
  return events;
}

function assertEnvelope(event) {
  assert.equal(event.specversion, '1.0');
  assert.match(event.id, /^[0-9a-f-]{36}$/);
  assert.equal(typeof event.type, 'string');
  assert.equal(typeof event.source, 'string');
  assert.ok(!Number.isNaN(Date.parse(event.time)));
  assert.equal(event.robot_id, robot.id);
  assert.ok(Number.isInteger(event.sequence) && event.sequence >= 1);
  assert.equal(typeof event.data, 'object');
}

// ---- Dark feature and V1 ----------------------------------------------------

test('events stay dark when V2 is disabled and V1 is unchanged', async t => {
  const { app, base, wsBase } = await start(t, { enabled: false });
  assert.equal(app.v2Events, null);
  assert.equal(app.server.listenerCount('upgrade'), 0);
  let refused;
  try {
    refused = await connect(`${wsBase}/api/v2/robots/${robot.id}/events`, auth);
  } catch {
    refused = { status: 'socket closed' };
  }
  assert.ok(!refused.ws, 'no WebSocket may open while V2 is disabled');
  refused.ws?.terminate();
  assert.equal((await fetch(base + `/api/v2/robots/${robot.id}/events`, { headers: auth })).status, 404);
  assert.equal((await fetch(base + '/api/health')).status, 200);
});

test('V1 routes are unchanged with the event stream enabled', async t => {
  const { base } = await start(t);
  assert.equal((await fetch(base + '/api/health')).status, 200);
  const discovered = await fetch(base + '/api/discover', { method: 'POST' });
  assert.equal(discovered.status, 200);
});

// ---- Handshake: authentication and validation -------------------------------

test('handshake requires the Bearer header and refuses tokens in the URL', async t => {
  const { base, wsBase } = await start(t);
  await fetch(base + '/api/discover', { method: 'POST' });
  const url = `${wsBase}/api/v2/robots/${robot.id}/events`;
  for (const headers of [{}, { Authorization: 'Bearer wrong' }, { Authorization: token }]) {
    const refused = await connect(url, headers);
    assert.equal(refused.status, 401);
    assert.match(refused.headers['www-authenticate'], /^Bearer/);
    assert.match(refused.headers['content-type'], /application\/problem\+json/);
    assert.equal(refused.body.code, 'authentication_required');
  }
  for (const query of [`?access_token=${token}`, `?token=${token}`]) {
    const refused = await connect(url + query, auth);
    assert.equal(refused.status, 400);
    assert.ok(!JSON.stringify(refused.body).includes(token), 'token must not be echoed');
  }
  const plain = await fetch(base + `/api/v2/robots/${robot.id}/events`, { headers: auth });
  assert.equal(plain.status, 426);
  assert.equal(plain.headers.get('upgrade'), 'websocket');
});

test('handshake rejects invalid robot IDs, unknown robots and invalid since', async t => {
  const { base, wsBase } = await start(t);
  await fetch(base + '/api/discover', { method: 'POST' });
  const cases = [
    ['/api/v2/robots/%20/events', 400, 'invalid_request'],
    ['/api/v2/robots/bad.id/events', 400, 'invalid_request'],
    ['/api/v2/robots/UNKNOWN_ROBOT/events', 404, 'robot_not_found'],
    [`/api/v2/robots/${robot.id}/events?since=-1`, 400, 'invalid_request'],
    [`/api/v2/robots/${robot.id}/events?since=abc`, 400, 'invalid_request'],
    [`/api/v2/robots/${robot.id}/events?since=1.5`, 400, 'invalid_request'],
    [`/api/v2/robots/${robot.id}/events?since=`, 400, 'invalid_request'],
    [`/api/v2/robots/${robot.id}/events?since=1&since=2`, 400, 'invalid_request'],
    [`/api/v2/robots/${robot.id}/events?since=99999999999999999`, 400, 'invalid_request'],
    [`/api/v2/robots/${robot.id}/events?other=1`, 400, 'invalid_request'],
    ['/api/v2/robots/elsewhere', 404, 'not_found']
  ];
  for (const [target, status, code] of cases) {
    const refused = await connect(wsBase + target, auth);
    assert.equal(refused.status, status, target);
    assert.equal(refused.body.code, code, target);
  }
});

test('handshake rejects stale and conflicting robots', async t => {
  let clock = 1_000_000;
  const repository = createRobotRepository({ now: () => clock, ttlMs: 1000 });
  repository.saveRobot(robot);
  repository.saveRobot({ ...robot, id: 'CONFLICT_A', ip: '192.168.0.50' });
  repository.saveRobot({ ...robot, id: 'CONFLICT_B', ip: '192.168.0.50' });
  const { wsBase } = await start(t, { repository, discover: async () => [] });
  const conflict = await connect(`${wsBase}/api/v2/robots/CONFLICT_A/events`, auth);
  assert.equal(conflict.status, 409);
  assert.equal(conflict.body.code, 'identity_conflict');
  clock += 5000;
  const stale = await connect(`${wsBase}/api/v2/robots/${robot.id}/events`, auth);
  assert.equal(stale.status, 503);
  assert.equal(stale.body.code, 'presence_stale');
});

test('connection limit is enforced', async t => {
  const { base, wsBase } = await start(t, { env: { V2_EVENT_MAX_CLIENTS: '1' } });
  await fetch(base + '/api/discover', { method: 'POST' });
  await openStream(t, wsBase);
  const refused = await connect(`${wsBase}/api/v2/robots/${robot.id}/events`, auth);
  assert.equal(refused.status, 503);
});

// ---- Snapshot, sequence, command transitions, replay -------------------------

test('snapshot on connect reports confirmed presence and no invented mode state', async t => {
  const { base, wsBase, calls } = await start(t);
  await fetch(base + '/api/discover', { method: 'POST' });
  const stream = await openStream(t, wsBase);
  const snapshot = await stream.next();
  assertEnvelope(snapshot);
  assert.equal(snapshot.type, 'robot.state.snapshot');
  assert.ok(snapshot.sequence > snapshot.data.latest_sequence);
  assert.equal(snapshot.data.resume, undefined);
  const { state } = snapshot.data;
  assert.equal(state.robot.id, robot.id);
  assert.equal(state.robot.status, 'online');
  assert.equal(state.mode.loaded_mode_id, null);
  assert.equal(state.mode.running, null);
  assert.equal(state.mode.phase, 'unknown');
  assert.deepEqual(state.commands.active, []);
  assert.ok(!calls.includes('GetRunningFunc'));
});

test('command transitions arrive once each with increasing sequences, and replay resumes', async t => {
  let executions = 0;
  const controlService = { async handle() { executions++; await settle(5); return { stopped: true }; } };
  const { base, wsBase } = await start(t, { controlService });
  await fetch(base + '/api/discover', { method: 'POST' });
  const stream = await openStream(t, wsBase);
  const snapshot = await stream.next();

  const response = await stop(base);
  assert.equal(response.status, 202);
  const commandId = (await response.json()).data.id;
  const events = await commandEvents(stream, 3);
  for (const event of events) assertEnvelope(event);
  assert.deepEqual(events.map(event => event.data.command.state), ['accepted', 'running', 'succeeded']);
  assert.deepEqual(events.map(event => event.data.previous_state), [null, 'accepted', 'running']);
  assert.ok(events.every(event => event.data.command.id === commandId));
  assert.equal(events[0].source, `/api/v2/robots/${robot.id}/commands/${commandId}`);
  let last = snapshot.sequence;
  for (const event of events) { assert.ok(event.sequence > last); last = event.sequence; }
  await settle(30);
  assert.equal(stream.pending(), 0, 'no duplicate transition events');
  assert.equal(executions, 1);

  // Reconnect from the first snapshot: the missed events replay, unchanged.
  const resumed = await openStream(t, wsBase, `?since=${snapshot.sequence}`);
  const resumeSnapshot = await resumed.next();
  assert.equal(resumeSnapshot.type, 'robot.state.snapshot');
  assert.ok(resumeSnapshot.sequence > last);
  assert.equal(resumeSnapshot.data.latest_sequence >= last, true);
  assert.equal(resumeSnapshot.data.resume.requested_after, snapshot.sequence);
  assert.equal(resumeSnapshot.data.resume.replay_available, true);
  assert.equal(resumeSnapshot.data.resume.replay_from, events[0].sequence);
  const replayed = [await resumed.next(), await resumed.next(), await resumed.next()];
  assert.deepEqual(replayed.map(event => [event.id, event.sequence, event.replayed]),
    events.map(event => [event.id, event.sequence, true]));
  assert.equal(executions, 1, 'replay never reruns robot work');

  // Resuming at the latest sequence is available and replays nothing.
  const current = await openStream(t, wsBase, `?since=${resumeSnapshot.sequence}`);
  const currentSnapshot = await current.next();
  assert.equal(currentSnapshot.data.resume.replay_available, true);
  assert.equal(currentSnapshot.data.resume.replay_from, null);
});

test('a real socket keeps a synchronous burst larger than its queue bound', async t => {
  const { app, base, wsBase } = await start(t, { env: { V2_EVENT_CLIENT_QUEUE_MESSAGES: '8' } });
  await fetch(base + '/api/discover', { method: 'POST' });
  const stream = await openStream(t, wsBase);
  await stream.next();
  for (let n = 0; n < 6; n++) {
    app.v2CommandStore.admit({
      principal: 'p', fingerprint: 'burst' + n, robotId: robot.id, kind: 'stop', work: async () => ({})
    });
  }
  const events = await commandEvents(stream, 18);
  assertOrdered(events);
  await settle(50);
  assert.equal(app.v2Events.clientCount, 1, 'the healthy socket stays connected');
});

test('replay unavailable sends an authoritative snapshot with replay_available=false', async t => {
  const controlService = { async handle() { return { stopped: true }; } };
  const { base, wsBase } = await start(t, { controlService, env: { V2_EVENT_REPLAY_LIMIT: '2' } });
  await fetch(base + '/api/discover', { method: 'POST' });
  const watcher = await openStream(t, wsBase);
  await watcher.next();
  await stop(base);
  await commandEvents(watcher, 3);

  for (const since of [0, 999999]) {
    const stream = await openStream(t, wsBase, `?since=${since}`);
    const snapshot = await stream.next();
    assert.equal(snapshot.type, 'robot.state.snapshot');
    assert.deepEqual(snapshot.data.resume, { requested_after: since, replay_available: false, replay_from: null });
    await settle(20);
    assert.equal(stream.pending(), 0, 'nothing is replayed when replay is unavailable');
  }
});

test('a client message is refused and closes only that stream', async t => {
  const { base, wsBase } = await start(t);
  await fetch(base + '/api/discover', { method: 'POST' });
  const stream = await openStream(t, wsBase);
  await stream.next();
  stream.ws.send('hello');
  assert.equal((await stream.closed).code, 1003);
});

test('shutdown closes streams with 1001 and refuses new connections', async t => {
  const { app, base, wsBase } = await start(t);
  await fetch(base + '/api/discover', { method: 'POST' });
  const stream = await openStream(t, wsBase);
  await stream.next();
  const closing = app.close();
  assert.equal((await stream.closed).code, 1001);
  await closing;
  assert.equal(app.server.listening, false);
  await assert.rejects(connect(`${wsBase}/api/v2/robots/${robot.id}/events`, auth));
});

// ---- Browser-session handshake (Phase 3 step 2) -------------------------------
//
// More lifetime cases (rotation, heartbeat sliding, the absolute-TTL timer) are
// in v2EventSessions.test.cjs; these cover the handshake and closure contract.

const SESSION_SECRET = 'phase-three-events-login-secret-0001';
const SESSION_ORIGIN = 'https://robot.example.test';
const SESSION_COOKIE = '__Host-rcsa_v2_sid';
const IDLE_MS = 1800000; // V2_SESSION_IDLE_MS default

function sessionClock(start = Date.parse('2026-11-12T00:00:00Z')) {
  let value = start;
  const clock = () => value;
  clock.advance = ms => { value += ms; };
  return clock;
}

async function startSessions(t, { env = {}, clock } = {}) {
  const started = await start(t, {
    clock,
    env: { V2_BROWSER_SESSIONS_ENABLED: 'true', V2_BROWSER_LOGIN_SECRET: SESSION_SECRET, V2_BROWSER_ORIGINS: SESSION_ORIGIN, ...env }
  });
  await fetch(started.base + '/api/discover', { method: 'POST' });
  return { ...started, url: `${started.wsBase}/api/v2/robots/${robot.id}/events` };
}

// http.request, so the test controls Origin and can read every Set-Cookie line.
function rawRequest(base, method, target, headers = {}, body) {
  const { hostname, port } = new URL(base);
  return new Promise((resolve, reject) => {
    const req = require('node:http').request({ host: hostname, port, method, path: target, headers }, res => {
      let text = '';
      res.on('data', chunk => { text += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
    });
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

async function login(base) {
  const response = await rawRequest(base, 'POST', '/api/v2/auth/login',
    { 'Content-Type': 'application/json', Origin: SESSION_ORIGIN }, JSON.stringify({ password: SESSION_SECRET }));
  assert.equal(response.status, 200);
  const line = response.headers['set-cookie'].find(value => value.startsWith(SESSION_COOKIE + '='));
  const id = line.slice(SESSION_COOKIE.length + 1).split(';')[0];
  const ref = require('node:crypto').createHash('sha256').update(id).digest('hex');
  return { id, ref, csrf: JSON.parse(response.text).data.csrf_token, headers: { Cookie: `${SESSION_COOKIE}=${id}`, Origin: SESSION_ORIGIN } };
}

async function openWith(t, url, headers) {
  const stream = await connect(url, headers);
  assert.ok(stream.ws, `handshake refused: ${stream.status} ${stream.text}`);
  t.after(() => stream.ws.terminate());
  return stream;
}

function within(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, fail) => { timer = setTimeout(() => fail(new Error(`${label} not within ${ms} ms`)), ms); });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function assertNoSecrets(value, secrets) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  for (const secret of secrets) assert.ok(!text.includes(secret), 'a credential or session value leaked');
}

test('session: one valid cookie with the exact Origin opens the stream and gets a snapshot', async t => {
  const { app, base, url } = await startSessions(t);
  const session = await login(base);
  const stream = await openWith(t, url, session.headers);
  const snapshot = await stream.next();
  assertEnvelope(snapshot);
  assert.equal(snapshot.type, 'robot.state.snapshot');
  assert.equal(snapshot.data.state.robot.id, robot.id);
  assert.equal(snapshot.data.state.mode.phase, 'unknown');
  assert.equal(app.v2Events.sessionClientCount, 1);
  assertNoSecrets(snapshot, [session.id, session.ref, session.csrf, token, SESSION_SECRET]);
  // Resume works the same with a cookie.
  const resumed = await openWith(t, `${url}?since=${snapshot.sequence}`, session.headers);
  assert.equal((await resumed.next()).data.resume.requested_after, snapshot.sequence);
});

test('session: a missing or wrong Origin is refused without sliding or ending the session', async t => {
  const clock = sessionClock();
  const { app, base, url } = await startSessions(t, { clock });
  const session = await login(base);
  const store = app.v2BrowserSessions.sessions;
  const idleBefore = store.peek(session.ref).idleExpiresMs;
  assert.equal(idleBefore, clock() + IDLE_MS);
  clock.advance(600000); // 10 min: a slide would move the idle deadline
  for (const origin of [undefined, 'https://evil.example', SESSION_ORIGIN + '/', 'http://robot.example.test', 'null', SESSION_ORIGIN.toUpperCase()]) {
    const headers = { Cookie: session.headers.Cookie, ...(origin === undefined ? {} : { Origin: origin }) };
    const refused = await connect(url, headers);
    assert.equal(refused.status, 403, String(origin));
    assert.equal(refused.body.code, 'permission_denied');
    assert.equal(refused.headers['set-cookie'], undefined, 'the cookie is not cleared for a foreign Origin');
    assert.equal(refused.headers['cache-control'], 'no-store');
    assertNoSecrets(refused.text + JSON.stringify(refused.headers), [session.id, session.ref, session.csrf, token, SESSION_SECRET]);
  }
  assert.equal(store.peek(session.ref).idleExpiresMs, idleBefore, 'refused handshakes never slide the idle deadline');
  assert.equal(app.v2Events.sessionClientCount, 0);
  // The exact Origin still works, and that accepted handshake does slide it.
  const stream = await openWith(t, url, session.headers);
  assert.equal((await stream.next()).type, 'robot.state.snapshot');
  assert.equal(store.peek(session.ref).idleExpiresMs, clock() + IDLE_MS);
});

test('session: logout, revocation and expiry close an open socket promptly with 1008', async t => {
  const clock = sessionClock();
  // Default 15 s heartbeat: every closure below must come from the session end itself.
  const { app, base, url } = await startSessions(t, { clock });
  const store = app.v2BrowserSessions.sessions;
  const bearerStream = await openWith(t, url, auth);
  await bearerStream.next();

  const cases = [
    ['logout', 'session_revoked', session => rawRequest(base, 'POST', '/api/v2/auth/logout', { ...session.headers, 'X-CSRF-Token': session.csrf })],
    ['revoke', 'session_revoked', session => { assert.equal(store.revoke(session.id), true); }],
    ['idle expiry', 'session_expired', () => { clock.advance(IDLE_MS + 1); store.sweep(); }]
  ];
  for (const [label, reason, end] of cases) {
    const session = await login(base);
    const stream = await openWith(t, url, session.headers);
    await stream.next();
    const startedAt = Date.now();
    await end(session);
    const closed = await within(stream.closed, 1000, label);
    assert.deepEqual(closed, { code: 1008, reason }, label);
    assert.ok(Date.now() - startedAt < 1000, `${label} closure is prompt`);
    assertNoSecrets(closed.reason, [session.id, session.ref, session.csrf]);
    assert.equal(app.v2Events.sessionClientCount, 0, label);
    const again = await connect(url, session.headers);
    assert.equal(again.status, 401, `${label}: the ended session cannot reconnect`);
    assertNoSecrets(again.text, [session.id, session.ref, session.csrf]);
  }
  assert.equal(bearerStream.ws.readyState, WebSocket.OPEN, 'Bearer streams are unaffected by session ends');
});

test('session: Bearer + cookie, any Authorization + cookie and duplicate cookies are refused', async t => {
  const { app, base, url } = await startSessions(t);
  const one = await login(base);
  const two = await login(base);
  const cookie = one.headers.Cookie;
  for (const [label, headers] of [
    ['Bearer + cookie', { ...one.headers, ...auth }],
    ['wrong Bearer + cookie', { ...one.headers, Authorization: 'Bearer wrong' }],
    ['Basic + cookie', { ...one.headers, Authorization: 'Basic eDp5' }],
    ['same cookie twice', { Cookie: `${cookie}; ${cookie}`, Origin: SESSION_ORIGIN }],
    ['two sessions', { Cookie: `${cookie}; ${two.headers.Cookie}`, Origin: SESSION_ORIGIN }],
    ['cookie twice around another', { Cookie: `${cookie}; theme=dark; ${cookie}`, Origin: SESSION_ORIGIN }]
  ]) {
    const refused = await connect(url, headers);
    assert.equal(refused.status, 401, label);
    assert.equal(refused.body.code, 'authentication_required', label);
    assert.match(refused.headers['www-authenticate'], /^Bearer/, label);
    assertNoSecrets(refused.text + JSON.stringify(refused.headers), [one.id, two.id, one.ref, one.csrf, token]);
  }
  assert.equal(app.v2Events.clientCount, 0, 'no ambiguous handshake was upgraded');
  assert.ok(app.v2BrowserSessions.sessions.peek(one.ref) && app.v2BrowserSessions.sessions.peek(two.ref), 'refusals do not end the sessions');
  // An unrelated cookie next to ours is fine.
  const stream = await openWith(t, url, { Cookie: `theme=dark; ${cookie}`, Origin: SESSION_ORIGIN });
  assert.equal((await stream.next()).type, 'robot.state.snapshot');
});

test('session: credentials in the URL or Sec-WebSocket-Protocol are refused', async t => {
  const { app, base, url } = await startSessions(t);
  const session = await login(base);
  for (const query of [
    `?session=${session.id}`, `?sid=${session.id}`, `?token=${token}`, `?access_token=${token}`,
    `?csrf=${session.csrf}`, `?since=0&${SESSION_COOKIE}=${session.id}`, `?Authorization=Bearer%20${token}`
  ]) {
    const refused = await connect(url + query, session.headers);
    assert.equal(refused.status, 400, query);
    assert.equal(refused.body.code, 'invalid_request');
    assertNoSecrets(refused.text + JSON.stringify(refused.headers), [session.id, session.csrf, token]);
  }
  for (const [label, headers, protocols] of [
    ['cookie + protocol', session.headers, ['rcsa.v2']],
    ['session ID as protocol', { Origin: SESSION_ORIGIN }, [session.id]],
    ['Bearer + token protocol', auth, [token]],
    ['token protocol only', { Origin: SESSION_ORIGIN }, ['bearer', token]]
  ]) {
    const refused = await connect(url, headers, protocols);
    assert.equal(refused.status, 400, label);
    assert.equal(refused.body.code, 'invalid_request', label);
    assert.equal(refused.headers['sec-websocket-protocol'], undefined, label);
    assertNoSecrets(refused.text + JSON.stringify(refused.headers), [session.id, token]);
  }
  assert.equal(app.v2Events.clientCount, 0);
});

test('session: Bearer clients are unchanged with browser sessions enabled', async t => {
  const { app, base, url } = await startSessions(t);
  for (const headers of [auth, { ...auth, Origin: 'https://elsewhere.example' }]) {
    const stream = await openWith(t, url, headers);
    assert.equal((await stream.next()).type, 'robot.state.snapshot');
  }
  assert.equal(app.v2Events.sessionClientCount, 0, 'Bearer sockets are not session clients');
  for (const headers of [{}, { Authorization: 'Bearer wrong' }, { Origin: SESSION_ORIGIN }]) {
    const refused = await connect(url, headers);
    assert.equal(refused.status, 401);
    assert.match(refused.headers['www-authenticate'], /^Bearer/);
    assert.equal(refused.headers['set-cookie'], undefined, 'no cookie is touched without one');
  }
  // Bearer HTTP is unchanged too.
  assert.equal((await fetch(base + `/api/v2/robots/${robot.id}/state`, { headers: auth })).status, 200);
});

test('session: shutdown closes cookie and Bearer streams 1001, ends sessions and refuses new ones', async t => {
  const { app, base, url } = await startSessions(t);
  const session = await login(base);
  const cookieStream = await openWith(t, url, session.headers);
  const bearerStream = await openWith(t, url, auth);
  await Promise.all([cookieStream.next(), bearerStream.next()]);
  const closing = app.close();
  const [a, b] = await Promise.all([cookieStream.closed, bearerStream.closed]);
  assert.equal(a.code, 1001, 'shutdown, not a session policy close');
  assert.equal(a.reason, 'server_shutdown');
  assert.equal(b.code, 1001);
  await closing;
  await app.close(); // idempotent
  assert.equal(app.v2Events.clientCount, 0);
  assert.equal(app.v2Events.sessionClientCount, 0);
  assert.equal(app.v2BrowserSessions.sessions.size(), 0);
  assert.equal(app.v2BrowserSessions.sessions.isClosed(), true);
  await assert.rejects(connect(url, session.headers));
});

// ---- Unit tests with a fake ws server: backpressure and heartbeat ------------

function fakeServer() {
  return class FakeWebSocketServer {
    constructor(options) { this.options = options; }
    handleUpgrade(_request, socket, _head, callback) { callback(socket.next()); }
    close(callback) { callback?.(); }
  };
}

// flush: true completes each send on the next turn (a healthy socket), false
// never completes (a stalled consumer), 'manual' parks callbacks in `pending`
// so a test can complete them with drain(n).
function fakeWs({ flush = true, pong = true } = {}) {
  const ws = new EventEmitter();
  Object.assign(ws, {
    OPEN: 1, CLOSED: 3, readyState: 1, sent: [], pending: [], closeCode: null, terminated: false,
    send(payload, callback) {
      this.sent.push(JSON.parse(payload));
      if (flush === true) setImmediate(callback);
      else if (flush === 'manual') this.pending.push(callback);
    },
    drain(count = Infinity) { for (const done of this.pending.splice(0, count)) done(); },
    ping() { if (pong) setImmediate(() => this.emit('pong')); },
    close(code) { this.closeCode = code; },
    terminate() {
      if (this.terminated) return;
      this.terminated = true; this.readyState = 3; this.emit('close', 1006, Buffer.alloc(0));
    }
  });
  return ws;
}

function fakeSocket(ws) {
  const socket = new EventEmitter();
  Object.assign(socket, {
    writable: true, written: '', destroyed: false,
    next: () => ws,
    end(data, callback) { this.written += data; callback?.(); },
    destroy() { this.destroyed = true; }
  });
  return socket;
}

function unitStream(t, env = {}) {
  const config = loadConfig({ V2_ENABLED: 'true', V2_API_TOKEN: token, ...env });
  const store = createV2CommandStore({ databasePath: ':memory:' });
  const robots = [{ id: 'R1', status: 'online', ip: '192.168.0.9', model: 'm', version: '1', last_seen: new Date().toISOString() }];
  const repository = { requireRobot: id => { if (id !== 'R1') throw new Error('unexpected'); return robots[0]; } };
  const compatibility = {
    listRobots: () => ({ data: robots }),
    getState: () => ({ data: { robot: robots[0], mode: { loaded_mode_id: null, running: null, phase: 'unknown' } } })
  };
  const stream = createV2EventStream({
    config, repository, compatibility, commandStore: store, closeGraceMs: 20, WebSocketServer: fakeServer()
  });
  t.after(async () => { await stream.close(); await store.close({ waitMs: 0 }); });
  const request = { url: '/api/v2/robots/R1/events', headers: { authorization: `Bearer ${token}` } };
  const attach = ws => { stream.handleUpgrade(request, fakeSocket(ws), Buffer.alloc(0)); return ws; };
  return { store, stream, attach, robots };
}

const admitStop = (store, n) => store.admit({
  principal: 'p', fingerprint: 'f' + n, robotId: 'R1', kind: 'stop', work: async () => ({ stopped: true })
});

const commandSent = ws => ws.sent.filter(event => event.type === 'command.status.changed');
const assertOrdered = events => {
  const sequences = events.map(event => event.sequence);
  assert.deepEqual(sequences, [...sequences].sort((a, b) => a - b));
  assert.equal(new Set(sequences).size, sequences.length, 'no duplicates');
};

// Queue bound 8, so a 5-command burst (15 transitions) exceeds it in one turn.
const BURST_ENV = { V2_EVENT_CLIENT_QUEUE_MESSAGES: '8', V2_EVENT_CLIENT_DRAIN_MS: '60' };

test('a healthy client survives a burst larger than its queue bound', async t => {
  const { store, stream, attach } = unitStream(t, BURST_ENV);
  const fast = attach(fakeWs());
  const ids = [];
  for (let n = 0; n < 5; n++) ids.push(admitStop(store, n).command.data.id);
  await settle(150); // well past the drain deadline
  assert.equal(fast.closeCode, null, 'a draining socket is not a slow consumer');
  assert.equal(fast.terminated, false);
  assert.equal(stream.clientCount, 1);
  const events = commandSent(fast);
  assert.equal(events.length, 15, 'every transition is delivered');
  assertOrdered(events);
  for (const id of ids) assert.equal(store.get('R1', id).data.state, 'succeeded');
});

test('a client that drains a burst within the drain deadline survives', async t => {
  const { store, stream, attach } = unitStream(t, { ...BURST_ENV, V2_EVENT_CLIENT_DRAIN_MS: '200' });
  const late = attach(fakeWs({ flush: 'manual' }));
  for (let n = 0; n < 5; n++) admitStop(store, n);
  await settle(40);
  assert.ok(late.pending.length > 8, 'over the bound while undrained');
  late.drain();
  await settle(250);
  assert.equal(late.closeCode, null);
  assert.equal(stream.clientCount, 1);
  assertOrdered(commandSent(late));
});

test('a stalled client is closed 1013 without blocking commands or other clients', async t => {
  const { store, stream, attach } = unitStream(t, BURST_ENV);
  const slow = attach(fakeWs({ flush: false }));
  const fast = attach(fakeWs());
  assert.equal(stream.clientCount, 2);
  const ids = [];
  for (let n = 0; n < 5; n++) ids.push(admitStop(store, n).command.data.id);
  await settle(20);
  for (const id of ids) assert.equal(store.get('R1', id).data.state, 'succeeded', 'commands never wait on clients');
  await settle(100);
  assert.equal(slow.closeCode, 1013, 'slow consumer closed with Try Again Later');
  assert.equal(stream.clientCount, 1);
  assert.equal(fast.closeCode, null);
  assert.equal(commandSent(fast).length, 15, 'the healthy client receives every transition');
  await settle(40);
  assert.equal(slow.terminated, true, 'a client that ignores the close frame is terminated');
});

test('a client whose sends never complete is closed even below the queue bound', async t => {
  const { store, attach } = unitStream(t, BURST_ENV);
  const stuck = attach(fakeWs({ flush: false }));
  admitStop(store, 0); // 3 transitions + snapshot: well under 8
  await settle(30);
  assert.equal(stuck.closeCode, null, 'not closed before the drain deadline');
  await settle(80);
  assert.equal(stuck.closeCode, 1013);
});

test('a client that progresses but stays over its bound is closed', async t => {
  const { store, attach } = unitStream(t, BURST_ENV);
  const lagging = attach(fakeWs({ flush: 'manual' }));
  for (let n = 0; n < 5; n++) admitStop(store, n);
  for (let tick = 0; tick < 6; tick++) {
    await settle(20);
    lagging.drain(1); // completes keep the stall detector quiet, backlog stays > 8
  }
  assert.equal(lagging.closeCode, 1013);
});

test('the hard ceiling closes a client at once to keep memory bounded', async t => {
  const { store, stream, attach } = unitStream(t, {
    V2_EVENT_CLIENT_QUEUE_MESSAGES: '8', V2_EVENT_CLIENT_DRAIN_MS: '60000'
  });
  const slow = attach(fakeWs({ flush: false }));
  for (let n = 0; n < 11; n++) admitStop(store, n); // 33 live events > 4 x 8
  await settle(10);
  assert.equal(slow.closeCode, 1013, 'closed long before the 60 s drain deadline');
  assert.equal(stream.clientCount, 0);
  assert.ok(commandSent(slow).length <= 32, 'nothing is buffered past the ceiling');
});

test('a client that stops answering pings is terminated', async t => {
  const { stream, attach } = unitStream(t, { V2_EVENT_PING_INTERVAL_MS: '50' });
  const silent = attach(fakeWs({ pong: false }));
  const healthy = attach(fakeWs());
  await settle(180);
  assert.equal(silent.terminated, true);
  assert.equal(healthy.terminated, false);
  assert.equal(stream.clientCount, 1);
});

test('presence changes are published from the discovery repository only', async t => {
  const { store, stream, attach, robots } = unitStream(t);
  const ws = attach(fakeWs());
  robots[0] = { ...robots[0], status: 'offline' };
  robots[0].last_seen = new Date(Date.now() + 1).toISOString();
  stream.checkPresence();
  stream.checkPresence(); // unchanged: no duplicate
  const presence = ws.sent.filter(event => event.type === 'robot.presence.changed');
  assert.deepEqual(presence.map(event => event.data.previous_status), ['online']);
  assert.equal(presence[0].data.robot.status, 'offline');
  assert.equal(presence[0].data.source, 'gateway_discovery');
  assert.ok(!('mode' in presence[0].data));
  void store;
});

// ---- Store: durable sequence and reconciliation events -----------------------

test('sequences survive restart and reconciliation is logged as one transition', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rcsa-v2-events-'));
  const databasePath = path.join(dir, 'commands.sqlite');
  const stores = [];
  t.after(async () => {
    for (const store of stores.reverse()) await store.close({ waitMs: 0 });
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const open = () => { const store = createV2CommandStore({ databasePath }); stores.push(store); return store; };

  const first = open();
  const seen = [];
  first.events.subscribe(event => seen.push(event));
  let calls = 0;
  const { command } = first.admit({ principal: 'p', fingerprint: 'f', robotId: 'R1', kind: 'stop', work: () => { calls++; return new Promise(() => {}); } });
  await settle();
  assert.deepEqual(seen.map(event => event.data.command.state), ['accepted', 'running']);
  await first.close({ waitMs: 0 });

  const second = open();
  assert.equal(second.reconciledOnOpen, 1);
  const opened = second.events.openStream('R1', 0);
  assert.equal(opened.replay.available, true);
  const states = opened.replay.events.map(event => [event.data.command.state, event.data.previous_state]);
  assert.deepEqual(states, [['accepted', null], ['running', 'accepted'], ['outcome_unknown', 'running']]);
  assert.deepEqual(opened.replay.events.slice(0, 2).map(event => event.id), seen.map(event => event.id));
  const sequences = opened.replay.events.map(event => event.sequence);
  assert.deepEqual(sequences, [...sequences].sort((a, b) => a - b));
  assert.ok(opened.sequence > opened.latest);
  assert.equal(opened.replay.events.at(-1).data.command.id, command.data.id);
  await settle();
  assert.equal(calls, 1, 'reconciled command is never rerun');
});

test('only persisted transitions emit events; idempotent replays do not', async t => {
  const store = createV2CommandStore({ databasePath: ':memory:' });
  t.after(() => store.close({ waitMs: 0 }));
  const seen = [];
  store.events.subscribe(event => seen.push(event));
  store.events.subscribe(() => { throw new Error('a broken listener is isolated'); });
  const request = { principal: 'p', idempotencyKey: 'events-idem-key-0001', fingerprint: 'f', robotId: 'R1', kind: 'stop', work: async () => ({}) };
  store.admit(request);
  await settle();
  store.admit(request);
  await settle();
  assert.deepEqual(seen.map(event => event.data.command.state), ['accepted', 'running', 'succeeded']);
});

test('event stream settings are bounded', () => {
  const defaults = loadConfig({});
  assert.equal(defaults.v2EventReplayLimit, 500);
  assert.equal(defaults.v2EventMaxClients, 16);
  assert.equal(defaults.v2EventClientDrainMs, 2000);
  for (const [name, value] of [
    ['V2_EVENT_CLIENT_DRAIN_MS', '49'], ['V2_EVENT_CLIENT_DRAIN_MS', '60001'],
    ['V2_EVENT_REPLAY_LIMIT', '10001'], ['V2_EVENT_MAX_CLIENTS', '0'],
    ['V2_EVENT_CLIENT_QUEUE_BYTES', '100'], ['V2_EVENT_CLIENT_QUEUE_MESSAGES', '1'],
    ['V2_EVENT_PING_INTERVAL_MS', '10'], ['V2_EVENT_PRESENCE_POLL_MS', '999999']
  ]) assert.throws(() => loadConfig({ [name]: value }), new RegExp(name));
});
