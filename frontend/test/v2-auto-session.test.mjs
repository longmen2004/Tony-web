// Localhost automatic browser session (V2_BROWSER_AUTO_LOCALHOST), frontend side.
// Real HTTP client, host and session controller against a fake same-origin
// gateway; the HttpOnly cookie is modelled as a flag. All values are fictional.
import test from 'node:test';
import assert from 'node:assert/strict';
import { inspect } from 'node:util';
import { readFileSync } from 'node:fs';
import { createV2Client } from '../public/v2/http-client.mjs';
import { createV2Host } from '../public/v2/host.mjs';
import { createSessionController, memoryPreference } from '../public/v2/session-controller.mjs';
import { apiSessionPanel, apiSessionText } from '../public/components/api-session.mjs';

const ORIGIN = 'http://localhost:3000';
const SECRET = 'fictional-login-secret-for-auto-session-tests';
const CSRF = 'csrf-token-auto-abcdefghijklmnopqrstuvwxyz-01';
const SID = 'auto-session-id-never-visible-to-the-page';

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const sessionBody = () => ({ data: { authenticated: true, csrf_token: CSRF, expires_at: '2026-11-13T16:00:00.000Z', idle_expires_at: '2026-11-13T08:30:00.000Z' } });
const unauthorized = () => json(401, { code: 'authentication_required', title: 'Missing or invalid V2 credential' });

function gateway({ signedIn = false, auto = 'ok' } = {}) {
  const calls = [];
  const g = { calls, signedIn };
  const routes = {
    'GET /api/v2/auth/session': () => g.signedIn ? json(200, sessionBody()) : unauthorized(),
    'POST /api/v2/auth/auto-session': init => {
      if (auto === 'network') throw new TypeError('fetch failed');
      if (auto !== 'ok') return json(auto, { code: 'permission_denied', title: 'Refused' });
      if (init.headers['X-RCSA-Auto-Session'] !== '1') return json(403, { code: 'permission_denied', title: 'Refused' });
      g.signedIn = true;
      return json(200, sessionBody());
    },
    'POST /api/v2/auth/login': init => {
      if (JSON.parse(init.body).password !== SECRET) return unauthorized();
      g.signedIn = true;
      return json(200, sessionBody());
    }
  };
  g.fetch = async (url, init) => {
    const path = new URL(url).pathname;
    calls.push({ method: init.method, path, init });
    const handler = routes[`${init.method} ${path}`];
    return handler ? handler(init) : json(404, { code: 'not_found', title: 'Not found' });
  };
  g.count = (method, path) => calls.filter(c => c.method === method && c.path === path).length;
  return g;
}

function setup(options) {
  const net = gateway(options);
  const host = createV2Host();
  const writes = [];
  const preference = { get: () => false, set: value => writes.push(value) };
  const views = [];
  const controller = createSessionController({ host, preference, fetch: net.fetch, origin: ORIGIN, onChange: view => views.push(view) });
  return { net, host, writes, views, controller };
}
const leaks = value => [String(value), JSON.stringify(value) ?? '', inspect(value, { depth: 10, showHidden: true })]
  .some(text => text.includes(SECRET) || text.includes(CSRF) || text.includes(SID));

test('client autoSession: one same-origin POST with the fixed header, no body and no Authorization', async () => {
  const net = gateway();
  const client = createV2Client({ session: true, fetch: net.fetch, origin: ORIGIN });
  const result = await client.autoSession();
  assert.deepEqual(result, { authenticated: true, expiresAt: '2026-11-13T16:00:00.000Z', idleExpiresAt: '2026-11-13T08:30:00.000Z' });
  assert.equal(net.calls.length, 1);
  const { init } = net.calls[0];
  assert.equal(init.method, 'POST');
  assert.equal(init.body, undefined);
  assert.equal(init.headers['X-RCSA-Auto-Session'], '1');
  assert.equal(init.headers.Authorization, undefined);
  assert.equal(init.headers['X-CSRF-Token'], undefined);
  assert.equal(init.credentials, 'include');
  assert.equal(init.redirect, 'error');
  assert.equal(leaks(result), false);
  // Bearer clients have no autoSession at all.
  assert.equal(createV2Client({ getCredential: () => 'x'.repeat(32), fetch: net.fetch, origin: ORIGIN }).autoSession, undefined);
});

test('advertised: start({ autoSession: true }) signs in and switches the host to V2 session mode', async () => {
  const { net, host, writes, views, controller } = setup();
  const view = await controller.start({ autoSession: true });
  assert.equal(view.phase, 'signed_in');
  assert.deepEqual(host.get().toJSON(), { flag: 'v2', auth: 'session', hasCredentialProvider: false });
  assert.equal(net.count('GET', '/api/v2/auth/session'), 1);
  assert.equal(net.count('POST', '/api/v2/auth/auto-session'), 1);
  assert.equal(net.count('POST', '/api/v2/auth/login'), 0, 'no password is sent');
  assert.deepEqual(writes, [], 'no preference or anything else is stored');
  assert.equal(views.some(leaks), false);
});

test('reload: an existing session is recovered without a new bootstrap', async () => {
  const { net, host, controller } = setup({ signedIn: true });
  assert.equal((await controller.start({ autoSession: true })).phase, 'signed_in');
  assert.equal(net.count('POST', '/api/v2/auth/auto-session'), 0);
  assert.equal(host.get().auth, 'session');
});

test('bootstrap refused or unreachable: page stays on V1 and manual sign-in still works', async () => {
  for (const auto of [403, 404, 'network']) {
    const { host, controller } = setup({ auto });
    const view = await controller.start({ autoSession: true });
    assert.equal(view.phase, 'signed_out', String(auto));
    assert.equal(view.reason, 'auto_session_failed');
    assert.deepEqual(host.get().toJSON(), { flag: 'v1', auth: null, hasCredentialProvider: false });
    const panel = apiSessionPanel({ apiSession: view });
    assert.match(panel, /id="api-session-form"/, 'the manual sign-in form is shown');
    assert.doesNotMatch(panel, /value=/, 'the password field is never pre-filled');
    assert.match(apiSessionText(view).reason, /Automatic localhost sign-in did not work/);
    assert.equal((await controller.login(SECRET)).phase, 'signed_in');
    assert.equal(host.get().auth, 'session');
  }
});

test('not advertised: start() sends nothing and the host stays V1 (default unchanged)', async () => {
  for (const options of [undefined, {}, { autoSession: false }, { autoSession: 'true' }]) {
    const { net, host, controller } = setup();
    assert.equal((await controller.start(options)).phase, 'disabled');
    assert.equal(net.calls.length, 0);
    assert.equal(host.get().flag, 'v1');
  }
});

test('a bearer host owned by a trusted shell is never replaced by the auto-session', async () => {
  const { host, controller } = setup();
  host.configure({ flag: 'v2', credentialProvider: () => 'shell-bearer-credential-fictional-0001' });
  await controller.start({ autoSession: true });
  assert.equal(host.get().auth, 'bearer');
});

test('app.js asks for the auto-session only when /api/health advertises it', () => {
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(app, /v2BrowserAutoSession === true/);
  assert.match(app, /apiSession\.start\(\{ autoSession \}\)/);
  // No credential name may appear in frontend code.
  for (const file of ['../public/app.js', '../public/v2/http-client.mjs', '../public/v2/session-controller.mjs', '../public/index.html']) {
    const text = readFileSync(new URL(file, import.meta.url), 'utf8');
    assert.doesNotMatch(text, /V2_API_TOKEN|V2_BROWSER_LOGIN_SECRET/, file);
  }
});
