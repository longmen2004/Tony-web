// Phase 4 step 3 (frontend half): Settings -> Board connection through the
// bridge. V2 GET/PUT /hardware/board-channel only in mode 'v2' (PUT only with the
// ETag of a V2 read, as If-Match), V1 otherwise. A read may fall back to one V1
// read; a write never becomes a V1 write once the V2 PUT may have left the
// browser. Uses the real V2 HTTP client with a recording fake fetch. No request
// leaves the test process.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createV2Host } from '../public/v2/host.mjs';
import { createV2Bridge, v1BoardFromV2, v1BoardChannelFromV2, v2BoardChannelFromV1 } from '../public/v2/bridge.mjs';
import { createV2Client } from '../public/v2/http-client.mjs';
import { boardPanel } from '../public/components/board-communication.mjs';

const TOKEN = 'phase-four-board-channel-token-32-chars';
const CSRF = 'csrf-token-abcdefghijklmnopqrstuvwxyz-0123';
const ORIGIN = 'http://gateway.test';
const PATH = '/api/v2/robots/R1/hardware/board-channel';
const GET = 'GET ' + PATH, PUT = 'PUT ' + PATH;
const ETAG = '"board-AAAA"', ETAG2 = '"board-BBBB"';
const json = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
const problem = (status, code, outcome = 'not_executed') => json(status, { type: 'urn:rcsa:problem:' + code, title: `Problem ${code}`, status, code, outcome });
const board = (saved, active, restart_required = saved !== active) => ({ data: { saved, active, restart_required } });
const sessionBody = () => ({ data: { authenticated: true, csrf_token: CSRF, expires_at: '2026-11-12T16:00:00.000Z', idle_expires_at: '2026-11-12T08:30:00.000Z' } });
const V1_BOARD = configured => ({
  active: { channel: 'usb', port: '/dev/hiwonder-bus', device_present: true, connection_verified: false },
  configured: { channel: configured, port: configured === 'usb' ? '/dev/hiwonder-bus' : '/dev/ttyAMA0', baudrate: 9600, device_present: true },
  restart_required: configured !== 'usb'
});

function setup({ flag = 'v2', auth = 'bearer', routes = {} } = {}) {
  const host = createV2Host();
  if (flag === 'v2') host.configure(auth === 'session' ? { flag, auth } : { flag, credentialProvider: () => TOKEN });
  const calls = [];
  const table = {
    'GET /api/v2/auth/session': () => json(200, sessionBody()),
    [GET]: () => json(200, board('usb', 'usb'), { ETag: ETAG }),
    [PUT]: init => json(200, board(JSON.parse(init.body).channel, 'usb'), { ETag: ETAG2 }),
    ...routes
  };
  const fetch = async (url, init) => {
    const path = new URL(url).pathname;
    calls.push({ key: `${init.method} ${path}`, init });
    const handler = table[`${init.method} ${path}`];
    return handler ? handler(init) : problem(404, 'not_found');
  };
  const v1 = { reads: 0, writes: [] };
  const v1Read = async () => { v1.reads++; return V1_BOARD('usb'); };
  const v1Write = async channel => { v1.writes.push(channel); return V1_BOARD(channel); };
  const bridge = createV2Bridge({ host, fetch, origin: ORIGIN, v1ListRobots: async () => [], setTimer: () => 0, clearTimer: () => {} });
  return {
    host, bridge, calls, v1,
    read: (robotId = 'R1') => bridge.readBoard({ robotId, v1Read }),
    save: (args = {}) => bridge.saveBoard({ robotId: 'R1', channel: 'gpio', source: 'v2', etag: ETAG, v1Write, ...args }),
    puts: () => calls.filter(c => c.key === PUT),
    gets: () => calls.filter(c => c.key === GET)
  };
}

// ---------- Mapping ----------

test('channel names map usb<->usb and gpio<->uart in both directions, nothing else', () => {
  assert.equal(v2BoardChannelFromV1('usb'), 'usb');
  assert.equal(v2BoardChannelFromV1('gpio'), 'uart');
  assert.equal(v1BoardChannelFromV2('usb'), 'usb');
  assert.equal(v1BoardChannelFromV2('uart'), 'gpio');
  for (const bad of ['uart', 'UART', 'toString', '__proto__', '', null, undefined]) assert.equal(v2BoardChannelFromV1(bad), null, String(bad));
  for (const bad of ['gpio', 'constructor', 'USB', null]) assert.equal(v1BoardChannelFromV2(bad), null, String(bad));
});

test('V2 data maps into the existing panel shape; unreported link details stay null', () => {
  assert.deepEqual(v1BoardFromV2({ saved: 'uart', active: 'usb', restart_required: true }), {
    active: { channel: 'usb', port: null, baudrate: null, device_present: null, connection_verified: null },
    configured: { channel: 'gpio', port: null, baudrate: null, device_present: null, connection_verified: null },
    restart_required: true
  });
  assert.equal(v1BoardFromV2({ saved: 'gpio', active: 'usb', restart_required: true }), null);
  assert.equal(v1BoardFromV2({ saved: 'usb', active: 'usb' }), null);
});

test('the summary renders V2 data while transport selection lives in the board selector', () => {
  const data = v1BoardFromV2({ saved: 'uart', active: 'usb', restart_required: true });
  const html = boardPanel({ demo: true, busy: false, catalog: [], board: { data } });
  assert.match(html, /Restart required/);
  assert.match(html, /data-op="confirm-restart"/);
  assert.doesNotMatch(html, /name="board-channel"/, 'the summary no longer owns transport controls');
  assert.match(html, /Device node not reported/);
  assert.doesNotMatch(html, /<b>missing<\/b>/);
  // V1 data still renders exactly as before.
  const v1Html = boardPanel({ demo: true, busy: false, catalog: [], board: { data: { ...V1_BOARD('usb'), active: { channel: 'usb', device_present: false } } } });
  assert.match(v1Html, /<b>missing<\/b>/);
});

// ---------- V1 default and routing ----------

test('V1 default: read and save use V1 only, no V2 request is built', async () => {
  const t = setup({ flag: 'v1' });
  const read = await t.read();
  assert.deepEqual(read, { data: V1_BOARD('usb'), source: 'v1', etag: null });
  const saved = await t.save({ source: 'v1', etag: null });
  assert.equal(saved.source, 'v1');
  assert.deepEqual(t.v1.writes, ['gpio']);
  assert.equal(t.calls.length, 0);
});

test('V2 route but data shown from V1 (fallback read) or unaddressable ID: one V1 write, no PUT', async () => {
  const t = setup();
  await t.save({ source: 'v1', etag: null });
  await t.save({ robotId: 'bad id/..' });
  assert.deepEqual(t.v1.writes, ['gpio', 'gpio']);
  assert.equal(t.calls.length, 0);
});

test('V2 data shown but no ETag: nothing is sent, the user is asked to refresh', async () => {
  const t = setup();
  await assert.rejects(t.save({ etag: null }), error => error.code === 'V2_BOARD_REFRESH' && /Refresh/.test(error.details.reason));
  assert.equal(t.calls.length, 0);
  assert.equal(t.v1.writes.length, 0);
});

test('an invalid channel is refused before any request', async () => {
  const t = setup();
  await assert.rejects(t.save({ channel: 'uart' }), error => error.code === 'INVALID_REQUEST');
  assert.equal(t.calls.length + t.v1.writes.length, 0);
});

// ---------- Bearer and session credentials, ETag ----------

test('bearer: GET sends only Authorization and returns mapped data + ETag; PUT carries If-Match', async () => {
  const t = setup({ routes: { [GET]: () => json(200, board('uart', 'usb'), { ETag: ETAG }) } });
  const read = await t.read();
  assert.equal(read.source, 'v2');
  assert.equal(read.etag, ETAG);
  assert.equal(read.data.configured.channel, 'gpio');
  assert.equal(read.data.active.channel, 'usb');
  assert.equal(read.data.restart_required, true);
  const get = t.calls[0].init;
  assert.equal(get.headers.Authorization, 'Bearer ' + TOKEN);
  assert.equal(get.headers['X-CSRF-Token'], undefined);
  assert.equal(get.headers['If-Match'], undefined);
  assert.equal(get.credentials, 'omit');

  const saved = await t.save({ channel: 'usb', etag: read.etag });
  const put = t.puts()[0].init;
  assert.equal(put.headers.Authorization, 'Bearer ' + TOKEN);
  assert.equal(put.headers['If-Match'], ETAG);
  assert.equal(put.headers['X-CSRF-Token'], undefined, 'bearer mode sends no CSRF token');
  assert.equal(put.headers['Idempotency-Key'], undefined);
  assert.deepEqual(JSON.parse(put.body), { channel: 'usb' });
  assert.deepEqual(saved, { data: v1BoardFromV2({ saved: 'usb', active: 'usb', restart_required: false }), source: 'v2', etag: ETAG2 });
  assert.equal(t.v1.reads + t.v1.writes.length, 0);
});

test('session: no Bearer header; PUT sends cookie, X-CSRF-Token and If-Match; gpio is sent as uart', async () => {
  const t = setup({ auth: 'session', routes: {
    [PUT]: init => init.headers['X-CSRF-Token'] === CSRF && init.headers['If-Match'] === ETAG
      ? json(200, board('uart', 'usb'), { ETag: ETAG2 }) : problem(403, 'permission_denied')
  } });
  const read = await t.read();
  assert.equal(read.source, 'v2');
  const saved = await t.save({ etag: read.etag });
  assert.deepEqual(t.calls.map(c => c.key), [GET, 'GET /api/v2/auth/session', PUT]);
  for (const { init } of t.calls) {
    assert.equal(init.headers.Authorization, undefined);
    assert.equal(init.credentials, 'include');
    assert.equal(init.referrerPolicy, 'same-origin');
  }
  assert.deepEqual(JSON.parse(t.puts()[0].init.body), { channel: 'uart' });
  assert.equal(saved.data.configured.channel, 'gpio');
  assert.equal(saved.data.restart_required, true);
  assert.equal(saved.etag, ETAG2);
  assert.ok(!JSON.stringify(saved).includes(CSRF));
});

test('session without a CSRF token: no PUT is built, the save goes once through V1', async () => {
  const t = setup({ auth: 'session', routes: { 'GET /api/v2/auth/session': () => problem(401, 'authentication_required') } });
  const saved = await t.save();
  assert.equal(t.puts().length, 0);
  assert.deepEqual(t.v1.writes, ['gpio']);
  assert.equal(saved.source, 'v1');
});

// ---------- Stale precondition and uncertain writes ----------

test('412: certainly not saved, user told to refresh, no retry and no V1 write', async () => {
  const t = setup({ routes: { [PUT]: () => problem(412, 'precondition_failed') } });
  await assert.rejects(t.save(), error => {
    assert.equal(error.code, 'V2_BOARD_STALE');
    assert.equal(error.details.outcomeUnknown, false);
    assert.match(error.details.reason, /Nothing was saved\. Press Refresh/);
    return true;
  });
  assert.equal(t.puts().length, 1);
  assert.equal(t.v1.writes.length, 0);
});

for (const [name, response] of [
  ['network error', () => { throw new TypeError('fetch failed'); }],
  ['gateway 500', () => problem(500, 'internal_error', 'not_executed')],
  ['gateway 502', () => problem(502, 'robot_http_error')],
  ['503 without body', () => new Response('', { status: 503 })],
  ['unreadable 200', () => json(200, { data: { saved: 'gpio', active: 'usb', restart_required: true } }, { ETag: ETAG2 })],
  ['outcome unknown 409', () => problem(409, 'robot_busy', 'unknown')]
]) {
  test(`uncertain write (${name}): outcome unknown, exactly one PUT, never a V1 write`, async () => {
    const t = setup({ routes: { [PUT]: response } });
    await assert.rejects(t.save(), error => {
      assert.equal(error.code, 'V2_BOARD_OUTCOME_UNKNOWN');
      assert.equal(error.details.outcomeUnknown, true);
      assert.match(error.details.reason, /not sent again/);
      return true;
    });
    assert.equal(t.puts().length, 1, 'not retried');
    assert.equal(t.v1.writes.length, 0, 'no V1 write after the PUT may have left');
  });
}

test('uncertain write (timeout): outcome unknown, one PUT, no V1 write', async () => {
  const puts = [];
  const fetch = (url, init) => { puts.push(init.method); return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))); };
  const host = createV2Host();
  host.configure({ flag: 'v2', credentialProvider: () => TOKEN });
  const bridge = createV2Bridge({ host, v1ListRobots: async () => [], setTimer: () => 0, clearTimer: () => {},
    createClient: options => createV2Client({ ...options, fetch, origin: ORIGIN, timeoutMs: 5 }) });
  const writes = [];
  await assert.rejects(bridge.saveBoard({ robotId: 'R1', channel: 'usb', source: 'v2', etag: ETAG, v1Write: async c => { writes.push(c); } }),
    error => error.code === 'V2_BOARD_OUTCOME_UNKNOWN');
  assert.deepEqual(puts, ['PUT']);
  assert.equal(writes.length, 0);
});

test('a certain refusal (409 motion active) is reported, not retried, not sent through V1', async () => {
  const t = setup({ routes: { [PUT]: () => problem(409, 'motion_active') } });
  await assert.rejects(t.save(), error => error.code === 'V2_BOARD_FAILED' && error.details.outcomeUnknown === false && /Problem motion_active/.test(error.message));
  assert.equal(t.puts().length, 1);
  assert.equal(t.v1.writes.length, 0);
});

for (const status of [401, 403]) {
  test(`PUT ${status}: not saved, no V1 write for this save, later requests use V1`, async () => {
    const t = setup({ routes: { [PUT]: () => problem(status, status === 401 ? 'authentication_required' : 'permission_denied') } });
    await assert.rejects(t.save(), error => error.code === 'V2_BOARD_FAILED');
    assert.equal(t.v1.writes.length, 0);
    assert.equal(t.bridge.status().reason, 'unauthorized');
    const read = await t.read();
    assert.equal(read.source, 'v1');
    assert.equal(t.calls.length, 1, 'no further V2 request');
  });
}

// ---------- Safe read fallback ----------

for (const [name, response, code] of [
  ['network error', () => { throw new TypeError('fetch failed'); }, 'network_error'],
  ['gateway 500', () => problem(500, 'internal_error'), 'internal_error'],
  ['missing route', () => problem(404, 'not_found'), 'not_found'],
  ['robot busy', () => problem(409, 'robot_busy'), 'robot_busy'],
  ['unreadable data', () => json(200, board('gpio', 'usb'), { ETag: ETAG }), 'invalid_response'],
  ['missing ETag', () => json(200, board('usb', 'usb')), 'invalid_response'],
  ['malformed ETag', () => json(200, board('usb', 'usb'), { ETag: 'board-x' }), 'invalid_response']
]) {
  test(`read fallback (${name}): exactly one V2 GET, then exactly one V1 read`, async () => {
    const t = setup({ routes: { [GET]: response } });
    const read = await t.read();
    assert.equal(t.gets().length, 1, 'V2 is not retried');
    assert.equal(t.v1.reads, 1);
    assert.deepEqual(read, { data: V1_BOARD('usb'), source: 'v1', etag: null, fallback: code });
    // The next save follows the V1 read: one V1 write, no PUT.
    await t.save({ source: read.source, etag: read.etag });
    assert.equal(t.puts().length, 0);
    assert.deepEqual(t.v1.writes, ['gpio']);
  });
}

test('read 401 blocks V2 and answers with one V1 read', async () => {
  const t = setup({ routes: { [GET]: () => problem(401, 'authentication_required') } });
  const read = await t.read();
  assert.equal(read.source, 'v1');
  assert.equal(t.bridge.status().mode, 'v1_fallback');
  await t.read();
  assert.equal(t.gets().length, 1);
  assert.equal(t.v1.reads, 2);
});

// ---------- Client ----------

test('client refuses a bad channel or a missing/invalid If-Match before sending anything', async () => {
  const calls = [];
  const client = createV2Client({ getCredential: () => TOKEN, fetch: async (...args) => { calls.push(args); return json(200, board('usb', 'usb')); }, origin: ORIGIN });
  for (const [channel, ifMatch] of [['gpio', ETAG], ['USB', ETAG], ['usb', undefined], ['usb', ''], ['usb', 'no-quotes'], ['usb', '"a"\r\nX: y']]) {
    await assert.rejects(client.setBoardChannel('R1', channel, { ifMatch }), error => error.status === 0 && error.code === 'invalid_request' && error.outcome === 'not_executed');
  }
  await assert.rejects(client.getBoardChannel('../R1'), error => error.status === 0);
  assert.equal(calls.length, 0);
});

test('client GET returns only validated fields; PUT is a mutation (lost reply = unknown, not retryable)', async () => {
  let mode = 'ok';
  const client = createV2Client({ getCredential: () => TOKEN, origin: ORIGIN, fetch: async () => {
    if (mode === 'down') throw new TypeError('fetch failed');
    return json(200, { data: { saved: 'usb', active: 'uart', restart_required: true, extra: 'x' } }, { ETag: ETAG });
  } });
  const result = await client.getBoardChannel('R1');
  assert.deepEqual(result, { data: { saved: 'usb', active: 'uart', restart_required: true }, etag: ETAG });
  assert.ok(Object.isFrozen(result) && Object.isFrozen(result.data));
  mode = 'down';
  await assert.rejects(client.setBoardChannel('R1', 'usb', { ifMatch: ETAG }), error => error.outcome === 'unknown' && error.retryable === false);
  await assert.rejects(client.getBoardChannel('R1'), error => error.outcome === 'not_executed');
});

// ---------- Page wiring ----------

test('app.js: one confirmed write via the bridge, source/ETag kept beside the data, Set ID unchanged', () => {
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const save = app.slice(app.indexOf('function saveBoard()'), app.indexOf('// ---- Shared walking speed'));
  // The confirmation popup is still the only way to the write.
  assert.ok(save.indexOf("openEditor('Save board connection?'") < save.indexOf('v2.saveBoard('));
  assert.equal(save.match(/v2\.saveBoard\(/g).length, 1);
  assert.match(save, /etag: board\.robotId === robotId \? board\.etag : null/);
  assert.match(save, /source: saved\.source, etag: saved\.etag/);
  // Set ID is invalidated only after the confirmed save (after the data check).
  assert.ok(save.indexOf("throw new Error('The robot did not confirm") < save.indexOf('servoSetup.invalidate('));
  assert.ok(save.indexOf('throw error;') < save.indexOf('servoSetup.invalidate('));
  const load = app.slice(app.indexOf('async function loadBoard()'), app.indexOf('async function loadServoCount()'));
  assert.match(load, /v2\.readBoard\(\{ robotId, v1Read: \(\) => command\('GetBoardCommunication'\) \}\)/);
  assert.match(load, /source: read\.source, etag: read\.etag, robotId/);
  // Set ID keeps reading the board through V1 (only its write may use V2, Phase 4 step 4).
  const setup = app.slice(app.indexOf('const servoSetup = createServoSetup'), app.indexOf('// ---- Actions & dance'));
  assert.match(setup, /readBoard: \(\) => command\('GetBoardCommunication'\)/);
  assert.deepEqual([...setup.matchAll(/\bv2\.(\w+)/g)].map(m => m[1]), ['changeServoId', 'servoWorkspace']);
});
