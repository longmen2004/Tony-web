// Phase 3 step 3: Settings login/status/logout for API V2 browser sessions.
// Uses the real HTTP client, host and bridge with a fake same-origin gateway
// that models the HttpOnly cookie as a flag. No request leaves the process.
import test from 'node:test';
import assert from 'node:assert/strict';
import { inspect } from 'node:util';
import { readFileSync } from 'node:fs';
import { createV2Client, V2Problem, LOGIN_PASSWORD_MAX } from '../public/v2/http-client.mjs';
import { createV2Host } from '../public/v2/host.mjs';
import { createV2Bridge } from '../public/v2/bridge.mjs';
import { createSessionController, memoryPreference, SESSION_PHASES } from '../public/v2/session-controller.mjs';
import { createSessionPreference, SESSION_PREFERENCE_KEY } from '../public/v2/session-preference.mjs';
import { apiSessionPanel, apiSessionText } from '../public/components/api-session.mjs';
import { settings } from '../public/pages/settings.mjs';
import { createDemo } from '../public/demo.mjs';

const ORIGIN = 'http://gateway.test';
const SECRET = 'browser-login-secret-for-phase-three-tests';
const CSRF = 'csrf-token-abcdefghijklmnopqrstuvwxyz-0123';
const SID = 'session-id-value-never-visible-to-the-page';
const CMD = '0f8fad5b-d9cb-469f-a165-70867728950e';
const tick = () => new Promise(resolve => setImmediate(resolve));
const settle = async () => { for (let i = 0; i < 20; i++) await tick(); };

function json(status, body, headers = {}) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
}
const sessionBody = () => ({ data: { authenticated: true, csrf_token: CSRF, expires_at: '2026-11-12T16:00:00.000Z', idle_expires_at: '2026-11-12T08:30:00.000Z' } });

// A fake gateway. `signedIn` stands in for the HttpOnly cookie.
function gateway({ signedIn = false, overrides = {} } = {}) {
  const calls = [];
  const g = { calls, signedIn };
  const routes = {
    'POST /api/v2/auth/login': init => {
      const { password } = JSON.parse(init.body);
      if (password !== SECRET) return json(401, { code: 'unauthorized', title: 'Login failed' });
      g.signedIn = true;
      return json(200, sessionBody(), { 'Set-Cookie': `__Host-rcsa_v2_sid=${SID}` });
    },
    'GET /api/v2/auth/session': () => g.signedIn ? json(200, sessionBody()) : json(401, { code: 'unauthorized', title: 'Unauthorized' }),
    'POST /api/v2/auth/logout': init => {
      if (!g.signedIn) return json(401, { code: 'unauthorized', title: 'Unauthorized' });
      if (init.headers['X-CSRF-Token'] !== CSRF) return json(403, { code: 'permission_denied', title: 'Forbidden' });
      g.signedIn = false;
      return new Response(null, { status: 204 });
    },
    'GET /api/v2/robots': () => g.signedIn ? json(200, { data: [{ id: 'R1', status: 'online', model: 'TonyPi' }] }) : json(401, { code: 'unauthorized', title: 'Unauthorized' }),
    'POST /api/v2/robots/R1/stop': init => init.headers['X-CSRF-Token'] === CSRF
      ? json(202, { data: { id: CMD, robot_id: 'R1', kind: 'stop', state: 'accepted' } })
      : json(403, { code: 'permission_denied', title: 'Forbidden' }),
    ...overrides
  };
  g.fetch = async (url, init) => {
    const path = new URL(url).pathname;
    calls.push({ method: init.method, path, url, init });
    const handler = routes[`${init.method} ${path}`];
    return handler ? handler(init) : json(404, { code: 'not_found', title: 'Not found' });
  };
  g.count = (method, path) => calls.filter(c => c.method === method && (!path || c.path === path)).length;
  return g;
}

function setup({ signedIn = false, preferred = false, overrides } = {}) {
  const net = gateway({ signedIn, overrides });
  const host = createV2Host();
  const preference = memoryPreference(preferred);
  const views = [];
  const controller = createSessionController({ host, preference, fetch: net.fetch, origin: ORIGIN, onChange: view => views.push(view) });
  return { net, host, preference, views, controller };
}
const leaks = value => [String(value), JSON.stringify(value) ?? '', inspect(value, { depth: 10, showHidden: true })]
  .some(text => text.includes(SECRET) || text.includes(CSRF) || text.includes(SID));

// ---------- HTTP client ----------

test('client login posts the secret once, same-origin, with no Authorization or CSRF header', async () => {
  const net = gateway();
  const client = createV2Client({ session: true, fetch: net.fetch, origin: ORIGIN });
  const result = await client.login(SECRET);
  assert.deepEqual(result, { authenticated: true, expiresAt: '2026-11-12T16:00:00.000Z', idleExpiresAt: '2026-11-12T08:30:00.000Z' });
  const [call] = net.calls;
  assert.equal(call.url, ORIGIN + '/api/v2/auth/login', 'no query string');
  assert.deepEqual(JSON.parse(call.init.body), { password: SECRET });
  assert.equal(call.init.headers.Authorization, undefined);
  assert.equal(call.init.headers['X-CSRF-Token'], undefined);
  assert.equal(call.init.headers['Content-Type'], 'application/json');
  assert.equal(call.init.credentials, 'include');
  assert.equal(call.init.referrerPolicy, 'same-origin');
  assert.equal(call.init.redirect, 'error');
  assert.equal(call.init.cache, 'no-store');
  assert.ok(!leaks(result) && !leaks(client), 'nothing secret is returned or exposed');
  // The CSRF token from the login is reused for the next write, without a GET.
  await client.stop('R1', { idempotencyKey: '00000000-0000-4000-8000-000000000001' });
  assert.equal(net.count('GET', '/api/v2/auth/session'), 0);
  assert.equal(net.calls.at(-1).init.headers['X-CSRF-Token'], CSRF);
});

test('client login refuses an empty, oversized or non-string secret before any request', async () => {
  const net = gateway();
  const client = createV2Client({ session: true, fetch: net.fetch, origin: ORIGIN });
  for (const bad of ['', 'x'.repeat(LOGIN_PASSWORD_MAX + 1), undefined, null, 42, {}]) {
    await assert.rejects(client.login(bad), e => e instanceof V2Problem && e.status === 0 && e.code === 'invalid_request' && e.outcome === 'not_executed');
  }
  assert.equal(net.calls.length, 0);
});

test('a failed login never echoes the secret and leaves no CSRF token behind', async () => {
  const net = gateway({ signedIn: true });
  const client = createV2Client({ session: true, fetch: net.fetch, origin: ORIGIN });
  await client.loadSession();
  const wrong = SECRET + '-wrong';
  await assert.rejects(client.login(wrong), e => {
    const text = [String(e), JSON.stringify(e), inspect(e, { showHidden: true })].join(' ');
    return e.status === 401 && !text.includes(wrong) && !text.includes(SECRET);
  });
  net.signedIn = false;
  // The earlier token was forgotten: Stop must read the session first and, with
  // none, fail before the POST is built.
  await assert.rejects(client.stop('R1'), e => e.status === 0 && e.code === 'credential_unavailable');
  assert.equal(net.count('POST', '/api/v2/robots/R1/stop'), 0);
});

test('client logout sends the CSRF token, accepts 204 and forgets the token', async () => {
  const net = gateway();
  const client = createV2Client({ session: true, fetch: net.fetch, origin: ORIGIN });
  await client.login(SECRET);
  assert.equal(await client.logout(), undefined);
  const call = net.calls.at(-1);
  assert.equal(`${call.method} ${call.path}`, 'POST /api/v2/auth/logout');
  assert.equal(call.init.headers['X-CSRF-Token'], CSRF);
  assert.equal(call.init.body, undefined);
  assert.equal(call.init.credentials, 'include');
  assert.equal(net.signedIn, false);
  await assert.rejects(client.stop('R1'), e => e.code === 'credential_unavailable');
  assert.equal(net.count('POST', '/api/v2/robots/R1/stop'), 0);
});

test('client logout without a session sends no POST and reports nothing was sent', async () => {
  const net = gateway();
  const client = createV2Client({ session: true, fetch: net.fetch, origin: ORIGIN });
  await assert.rejects(client.logout(), e => e.status === 0 && e.code === 'credential_unavailable');
  assert.equal(net.count('POST'), 0);
});

test('bearer clients have no login or logout', () => {
  const client = createV2Client({ getCredential: () => 'bearer-token-at-least-thirty-two-chars', fetch: async () => json(200, {}), origin: ORIGIN });
  assert.equal(client.login, undefined);
  assert.equal(client.logout, undefined);
});

// ---------- Dark by default ----------

test('start() without the preference sends nothing and keeps the host on V1', async () => {
  const t = setup({ signedIn: true });
  const view = await t.controller.start();
  assert.equal(view.phase, 'disabled');
  assert.equal(view.enabled, false);
  assert.equal(t.net.calls.length, 0, 'no /api/v2/auth/session probe on page load');
  assert.equal(t.host.get().flag, 'v1');
  assert.equal(t.views.length, 0);
});

test('the controller sends nothing on construction and login/logout/check are inert while disabled', async () => {
  const t = setup({ signedIn: true });
  await t.controller.check();
  await t.controller.login(SECRET);
  await t.controller.logout();
  t.controller.noteBridgeStatus({ auth: 'session', mode: 'v1_fallback', reason: 'unauthorized' });
  assert.equal(t.net.calls.length, 0);
  assert.equal(t.controller.view().phase, 'disabled');
  assert.equal(t.host.get().flag, 'v1');
});

test('start() with the preference recovers an existing session and enables V2 session mode', async () => {
  const t = setup({ signedIn: true, preferred: true });
  const view = await t.controller.start();
  assert.equal(view.phase, 'signed_in');
  assert.equal(view.expiresAt, '2026-11-12T16:00:00.000Z');
  assert.deepEqual(t.net.calls.map(c => `${c.method} ${c.path}`), ['GET /api/v2/auth/session']);
  assert.deepEqual(t.host.get().toJSON(), { flag: 'v2', auth: 'session', hasCredentialProvider: false });
  assert.deepEqual(t.views.map(v => v.phase), ['checking', 'signed_in']);
});

test('enable() is the explicit opt-in: it stores the preference, then checks once', async () => {
  const t = setup();
  const view = await t.controller.enable();
  assert.equal(t.preference.get(), true);
  assert.equal(view.phase, 'signed_out');
  assert.equal(view.reason, null, 'no session is not an error');
  assert.deepEqual(t.net.calls.map(c => `${c.method} ${c.path}`), ['GET /api/v2/auth/session']);
  assert.equal(t.host.get().flag, 'v1');
});

// ---------- Login / logout ----------

test('login switches the bridge to V2 over the cookie; logout returns it to V1', async () => {
  const t = setup();
  let v1Lists = 0;
  const bridge = createV2Bridge({
    host: t.host, fetch: t.net.fetch, origin: ORIGIN,
    v1ListRobots: async () => { v1Lists++; return []; },
    eventSupport: () => ({ available: false, reason: 'websocket_unsupported' })
  });
  assert.equal((await bridge.listRobots()).source, 'v1');
  await t.controller.enable();
  const view = await t.controller.login(SECRET);
  assert.equal(view.phase, 'signed_in');
  assert.equal(t.host.get().auth, 'session');
  assert.equal((await bridge.listRobots()).source, 'v2');
  const read = t.net.calls.find(c => c.path === '/api/v2/robots');
  assert.equal(read.init.headers.Authorization, undefined, 'cookie only, never a Bearer header');
  assert.equal(read.init.credentials, 'include');

  const out = await t.controller.logout();
  assert.equal(out.phase, 'signed_out');
  assert.equal(out.reason, null);
  assert.equal(t.host.get().flag, 'v1');
  assert.equal(t.net.signedIn, false);
  const before = t.net.calls.length;
  assert.equal((await bridge.listRobots()).source, 'v1');
  assert.equal(t.net.calls.length, before, 'V1 again: no V2 request');
  assert.equal(v1Lists, 2);
  assert.equal(bridge.status().visible, false);
  bridge.dispose();
});

test('login failures are shown by reason and keep the page on V1', async () => {
  const cases = [
    [{}, SECRET + 'x', 'login_failed'],
    [{ 'POST /api/v2/auth/login': () => json(429, { code: 'too_many_requests', title: 'Too many requests' }, { 'Retry-After': '900' }) }, SECRET, 'too_many_requests'],
    [{ 'POST /api/v2/auth/login': () => json(403, { code: 'permission_denied', title: 'Forbidden' }) }, SECRET, 'origin_refused'],
    [{ 'POST /api/v2/auth/login': () => { throw new TypeError('offline'); } }, SECRET, 'network_error'],
    [{}, '', 'invalid_request']
  ];
  for (const [overrides, secret, reason] of cases) {
    const t = setup({ overrides });
    await t.controller.enable();
    const view = await t.controller.login(secret);
    assert.equal(view.phase, 'signed_out', reason);
    assert.equal(view.reason, reason);
    assert.equal(t.host.get().flag, 'v1');
    assert.ok(!leaks(view) && !leaks(t.views) && !leaks(t.controller), 'no secret in any view');
  }
});

test('an unconfirmed logout (network, 403, 5xx) still returns the page to V1 and says so', async () => {
  for (const respond of [() => { throw new TypeError('offline'); }, () => json(403, { code: 'permission_denied', title: 'Forbidden' }), () => json(503, { code: 'unavailable', title: 'Unavailable' })]) {
    const t = setup({ overrides: { 'POST /api/v2/auth/logout': respond } });
    await t.controller.enable();
    await t.controller.login(SECRET);
    const view = await t.controller.logout();
    assert.equal(view.phase, 'signed_out');
    assert.equal(view.reason, 'logout_unconfirmed');
    assert.equal(t.host.get().flag, 'v1');
  }
});

test('a logout when the gateway already forgot the session is a plain sign-out', async () => {
  const t = setup();
  await t.controller.enable();
  await t.controller.login(SECRET);
  t.net.signedIn = false; // expired or revoked elsewhere
  const view = await t.controller.logout();
  assert.equal(view.phase, 'signed_out');
  assert.equal(view.reason, null);
  assert.equal(t.host.get().flag, 'v1');
});

test('the host is already in session mode when the signed-in view is emitted', async () => {
  const t = setup();
  const seen = [];
  const controller = createSessionController({ host: t.host, fetch: t.net.fetch, origin: ORIGIN, onChange: view => seen.push([view.phase, t.host.get().auth]) });
  await controller.enable();
  await controller.login(SECRET);
  assert.deepEqual(seen.at(-1), ['signed_in', 'session']);
});

test('disable() signs out, forgets the preference and goes dark again', async () => {
  const t = setup();
  await t.controller.enable();
  await t.controller.login(SECRET);
  const view = await t.controller.disable();
  assert.equal(view.phase, 'disabled');
  assert.equal(t.preference.get(), false);
  assert.equal(t.net.signedIn, false, 'the gateway session was revoked');
  assert.equal(t.host.get().flag, 'v1');
  const before = t.net.calls.length;
  await t.controller.start();
  assert.equal(t.net.calls.length, before, 'no probe after closing the controls');
});

test('closing the controls while a login is in flight ignores its late result', async () => {
  let release;
  const t = setup({ overrides: { 'POST /api/v2/auth/login': () => new Promise(resolve => { release = () => resolve(json(200, sessionBody())); }) } });
  await t.controller.enable();
  const pending = t.controller.login(SECRET);
  await settle();
  const closing = t.controller.disable();
  release();
  await Promise.all([pending, closing]);
  assert.equal(t.controller.view().phase, 'disabled');
  assert.equal(t.host.get().flag, 'v1');
  const logout = t.net.calls.filter(c => c.path === '/api/v2/auth/logout');
  assert.equal(logout.length, 1, 'the late session is revoked, not left behind');
  assert.equal(logout[0].init.headers['X-CSRF-Token'], CSRF);
});

test('a session refused by the bridge is shown as ended; signing in again recovers', async () => {
  const t = setup();
  await t.controller.enable();
  await t.controller.login(SECRET);
  t.controller.noteBridgeStatus({ auth: 'session', mode: 'v2', reason: null });
  assert.equal(t.controller.view().phase, 'signed_in');
  t.controller.noteBridgeStatus({ auth: 'session', mode: 'v1_fallback', reason: 'unauthorized' });
  assert.equal(t.controller.view().phase, 'ended');
  assert.equal(t.controller.view().reason, 'session_ended');
  assert.equal(t.host.get().auth, 'session', 'the sidebar keeps showing the V1 fallback');
  assert.equal((await t.controller.login(SECRET)).phase, 'signed_in');
});

test('a bearer host configured by a trusted shell is never changed', async () => {
  const t = setup();
  const provider = () => 'bearer-token-at-least-thirty-two-chars';
  t.host.configure({ flag: 'v2', credentialProvider: provider });
  await t.controller.enable();
  await t.controller.login(SECRET);
  assert.equal(t.host.get().auth, 'bearer');
  await t.controller.disable();
  assert.equal(t.host.get().auth, 'bearer');
  assert.equal(t.host.get().credentialProvider, provider);
});

test('views are frozen, contain only non-secret fields and use known phases', async () => {
  const t = setup();
  await t.controller.enable();
  await t.controller.login(SECRET);
  await t.controller.logout();
  for (const view of [...t.views, t.controller.view()]) {
    assert.ok(Object.isFrozen(view));
    assert.deepEqual(Object.keys(view).sort(), ['busy', 'enabled', 'expiresAt', 'idleExpiresAt', 'phase', 'reason']);
    assert.ok(SESSION_PHASES.includes(view.phase));
    assert.ok(!leaks(view));
  }
  assert.deepEqual(Object.keys(t.controller).sort(), ['check', 'disable', 'enable', 'login', 'logout', 'noteBridgeStatus', 'start', 'view']);
});

// ---------- Preference ----------

test('the preference stores only a fixed non-secret flag under one key', () => {
  const writes = [];
  const data = new Map();
  const storage = {
    getItem: key => data.has(key) ? data.get(key) : null,
    setItem: (key, value) => { writes.push([key, value]); data.set(key, String(value)); },
    removeItem: key => { writes.push([key, null]); data.delete(key); }
  };
  const preference = createSessionPreference(storage);
  assert.equal(preference.get(), false);
  preference.set(true);
  assert.equal(preference.get(), true);
  preference.set(false);
  assert.equal(preference.get(), false);
  assert.deepEqual(writes, [[SESSION_PREFERENCE_KEY, '1'], [SESSION_PREFERENCE_KEY, null]]);
  assert.doesNotMatch(SESSION_PREFERENCE_KEY, /token|secret|password|csrf|sid|cookie/i);
  const broken = createSessionPreference({ getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); }, removeItem() { throw new Error('denied'); } });
  assert.equal(broken.get(), false);
  assert.doesNotThrow(() => broken.set(true));
  assert.equal(createSessionPreference(null).get(), false);
  assert.doesNotThrow(() => createSessionPreference(null).set(true));
});

// ---------- Settings UI ----------

test('the Settings panel: off by default, a password form when signed out, Sign out when signed in', () => {
  const off = apiSessionPanel({});
  assert.match(off, /data-op="api-session-enable"/);
  assert.doesNotMatch(off, /<input|<form/);
  const out = apiSessionPanel({ apiSession: { enabled: true, phase: 'signed_out', busy: false, reason: 'login_failed', expiresAt: null, idleExpiresAt: null } });
  assert.match(out, /<form id="api-session-form"/);
  assert.match(out, /id="api-session-password" type="password"/);
  assert.doesNotMatch(out, /value=/, 'the password field is never pre-filled');
  assert.match(out, /Login failed\./);
  assert.doesNotMatch(out, /api-session-logout/);
  const busy = apiSessionPanel({ apiSession: { enabled: true, phase: 'signing_in', busy: true, reason: null, expiresAt: null, idleExpiresAt: null } });
  assert.match(busy, /type="submit" disabled/);
  const inside = apiSessionPanel({ apiSession: { enabled: true, phase: 'signed_in', busy: false, reason: null, expiresAt: '2026-11-12T16:00:00.000Z', idleExpiresAt: 'not a date' } });
  assert.match(inside, /data-op="api-session-logout"/);
  assert.doesNotMatch(inside, /<form|<input/);
  assert.match(inside, /Ends at:/);
  assert.doesNotMatch(inside, /Idle timeout/, 'an unreadable timestamp is not shown');
});

test('Settings text is fixed ASCII for every phase and reason, and unknown codes are escaped', () => {
  const reasons = [null, 'login_failed', 'too_many_requests', 'origin_refused', 'sessions_unavailable', 'invalid_request', 'network_error', 'timeout', 'logout_unconfirmed', 'session_ended', 'other_code'];
  for (const phase of SESSION_PHASES) {
    for (const reason of reasons) {
      const { status, reason: text } = apiSessionText({ enabled: phase !== 'disabled', phase, reason });
      for (const value of [status, text].filter(Boolean)) assert.match(value, /^[\x20-\x7e]+$/, value);
    }
  }
  const html = apiSessionPanel({ apiSession: { enabled: true, phase: 'signed_out', busy: false, reason: '<img src=x>', expiresAt: null, idleExpiresAt: null } });
  assert.doesNotMatch(html, /<img/);
});

test('the Settings General tab is reduced to Your connection', () => {
  const demo = createDemo();
  const state = { demo: true, robot: demo.robot, hardware: demo.hardware, catalog: [], positions: [], imu: null, records: [], logs: [], history: [[], [], []], catalogSearch: '', busy: false, calibrationJob: null, calibrationJobId: null, settingsTab: 'general', board: { data: null } };
  const html = settings(state);
  assert.match(html, /id="settings-connection"/);
  assert.doesNotMatch(html, /id="settings-api-session"/);
  assert.doesNotMatch(html, /href="#settings-api-session"/);
  assert.doesNotMatch(html, /data-op="api-session-enable"/);
  assert.doesNotMatch(settings({ ...state, settingsTab: 'imu' }), /settings-api-session/);
});

// ---------- Static guarantees ----------

test('session modules never touch cookies, sessionStorage, console, sockets or globals; only the preference uses storage', () => {
  const read = name => readFileSync(new URL('../public/' + name, import.meta.url), 'utf8').replace(/^\s*\/\/.*$/gm, '');
  for (const name of ['v2/session-controller.mjs', 'v2/session-preference.mjs', 'components/api-session.mjs']) {
    const source = read(name);
    for (const banned of [/sessionStorage/, /indexedDB/, /document\.cookie/, /console\./, /WebSocket/, /EventSource/, /\bwindow\./, /[?&](access_)?token=/]) {
      assert.doesNotMatch(source, banned, `${name} must not contain ${banned}`);
    }
  }
  assert.doesNotMatch(read('v2/session-controller.mjs'), /localStorage|globalThis/);
  assert.doesNotMatch(read('components/api-session.mjs'), /localStorage|globalThis|password\s*:|value="\$\{/);
  const preference = read('v2/session-preference.mjs');
  assert.equal([...preference.matchAll(/setItem\(/g)].length, 1);
  assert.match(preference, /setItem\(SESSION_PREFERENCE_KEY, '1'\)/, 'only the fixed flag is ever written');
});

test('app.js probes the session only through the controller start() and never stores the secret', () => {
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.ok(!app.includes('/auth/'), 'app.js builds no session URL');
  assert.ok(!/loadSession|\.login\(\s*\$|createV2Client/.test(app), 'the client is used only inside the controller');
  assert.match(app, /await apiSession\.start\([^)]*\)/);
  const start = app.indexOf("form.id === 'api-session-form'");
  const submit = app.slice(start, app.indexOf("if (!['servo-count-form'", start));
  assert.ok(start > 0 && submit.length > 0);
  assert.match(submit, /input\.value = ''/, 'the field is cleared at once');
  assert.doesNotMatch(submit, /state\.|log\(|toast\(secret|localStorage/, 'the secret never enters state, the log or storage');
});
