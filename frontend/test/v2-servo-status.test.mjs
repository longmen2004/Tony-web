// Phase 4 step 2 (frontend half): Status -> Positions reads servo positions
// through the bridge. V2 POST /servos/status-reads only in mode 'v2', V1
// otherwise, one V1 fallback read after a failed V2 read, never both otherwise.
// Uses the real V2 HTTP client and servo poller with a recording fake fetch.
// No request leaves the test process.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createV2Host } from '../public/v2/host.mjs';
import { createV2Bridge, v1ServoStatusFromV2 } from '../public/v2/bridge.mjs';
import { createV2Client } from '../public/v2/http-client.mjs';
import { createServoStatusPoller, classifyError } from '../public/controls/servo-status.mjs';

const TOKEN = 'phase-four-servo-status-token-32-chars-x';
const CSRF = 'csrf-token-abcdefghijklmnopqrstuvwxyz-0123';
const ORIGIN = 'http://gateway.test';
const READ = 'POST /api/v2/robots/R1/servos/status-reads';
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const problem = (status, code) => json(status, { type: 'urn:rcsa:problem:' + code, title: `Problem ${code}`, status, code, outcome: 'not_executed' });
const V1_REPLY = ids => ({ servos: ids.map(id => ({ id, state: 'ok', position: 500 + id, error: null, sampledAt: null })), retried: 0, simultaneous: false });
const sessionBody = () => ({ data: { authenticated: true, csrf_token: CSRF, expires_at: '2026-11-12T16:00:00.000Z', idle_expires_at: '2026-11-12T08:30:00.000Z' } });

function setup({ flag = 'v2', auth = 'bearer', routes = {} } = {}) {
  const host = createV2Host();
  if (flag === 'v2') host.configure(auth === 'session' ? { flag, auth } : { flag, credentialProvider: () => TOKEN });
  const calls = [];
  const table = {
    'GET /api/v2/auth/session': () => json(200, sessionBody()),
    [READ]: init => json(200, { data: JSON.parse(init.body).ids.map(id => ({ id, responding: true, position_ticks: 400 + id, error: null })) }),
    ...routes
  };
  const fetch = async (url, init) => {
    const path = new URL(url).pathname;
    calls.push({ key: `${init.method} ${path}`, init });
    const handler = table[`${init.method} ${path}`];
    return handler ? handler(init) : problem(404, 'not_found');
  };
  const v1 = { reads: [] };
  const v1Read = async ids => { v1.reads.push(ids); return V1_REPLY(ids); };
  let changes = 0;
  const bridge = createV2Bridge({
    host, fetch, origin: ORIGIN,
    v1ListRobots: async () => [],
    setTimer: () => 0, clearTimer: () => {},
    onChange: () => { changes++; }
  });
  const read = (ids = [1, 2, 3], extra = {}) => bridge.readServoStatus({ robotId: 'R1', ids, v1Read, ...extra });
  return { host, bridge, calls, v1, read, v2Reads: () => calls.filter(c => c.key === READ), get changes() { return changes; } };
}

test('V1 default: flag off sends exactly one V1 read and no V2 request', async () => {
  const t = setup({ flag: 'v1' });
  const result = await t.read([1, 2]);
  assert.deepEqual(t.v1.reads, [[1, 2]]);
  assert.equal(t.calls.length, 0, 'no V2 request at all');
  assert.equal(result.source, 'v1');
  assert.deepEqual(result.servos, V1_REPLY([1, 2]).servos);
});

test('V2 without a credential provider, or with an unaddressable robot ID, stays V1 without a V2 request', async () => {
  const t = setup({ flag: 'v1' });
  t.host.configure({ flag: 'v2' });
  await t.read([1]);
  const u = setup();
  await u.bridge.readServoStatus({ robotId: 'bad id/..', ids: [1], v1Read: async ids => { u.v1.reads.push(ids); return V1_REPLY(ids); } });
  assert.deepEqual(t.v1.reads, [[1]]);
  assert.deepEqual(u.v1.reads, [[1]]);
  assert.equal(t.calls.length + u.calls.length, 0);
});

test('V2 success: one bearer POST, mapped to the poller shape, no V1 read', async () => {
  const t = setup();
  const result = await t.read([1, 2, 3]);
  assert.equal(t.calls.length, 1);
  const [{ init }] = t.calls;
  assert.equal(init.method, 'POST');
  assert.equal(init.headers.Authorization, 'Bearer ' + TOKEN);
  assert.equal(init.headers['X-CSRF-Token'], undefined, 'bearer mode sends no CSRF token');
  assert.equal(init.credentials, 'omit');
  assert.deepEqual(JSON.parse(init.body), { ids: [1, 2, 3] });
  assert.equal(t.v1.reads.length, 0);
  assert.equal(result.source, 'v2');
  assert.deepEqual(result.servos, [1, 2, 3].map(id => ({ id, state: 'ok', position: 400 + id, error: null, sampledAt: null })));
});

test('V2 partial timeout: responding IDs keep positions, the rest show no response; still no V1 read', async () => {
  const t = setup({ routes: { [READ]: () => json(200, { data: [
    { id: 1, responding: true, position_ticks: 512, error: null },
    { id: 2, responding: false, error: 'Not read: The robot did not answer in time' },
    { id: 3, responding: true, position_ticks: 0, error: null }
  ] }) } });
  const result = await t.read([1, 2, 3, 4]);
  assert.equal(t.v1.reads.length, 0);
  assert.equal(t.v2Reads().length, 1);
  assert.deepEqual(result.servos, [
    { id: 1, state: 'ok', position: 512, error: null, sampledAt: null },
    { id: 2, state: 'no_response', position: null, error: 'Not read: The robot did not answer in time', sampledAt: null },
    { id: 3, state: 'ok', position: 0, error: null, sampledAt: null },
    { id: 4, state: 'not_read', position: null, error: 'Not read', sampledAt: null }
  ]);
});

test('session mode: obtains the CSRF token first, sends it with the cookie and never a Bearer header', async () => {
  const t = setup({ auth: 'session', routes: {
    [READ]: init => init.headers['X-CSRF-Token'] === CSRF
      ? json(200, { data: [{ id: 1, responding: true, position_ticks: 300, error: null }] })
      : problem(403, 'permission_denied')
  } });
  const result = await t.read([1]);
  assert.deepEqual(t.calls.map(c => c.key), ['GET /api/v2/auth/session', READ]);
  const post = t.calls[1].init;
  assert.equal(post.headers['X-CSRF-Token'], CSRF);
  assert.equal(post.headers.Authorization, undefined);
  assert.equal(post.credentials, 'include');
  assert.equal(post.referrerPolicy, 'same-origin');
  assert.equal(result.source, 'v2');
  assert.equal(t.v1.reads.length, 0);
  // The token stays in the client closure: the next read needs no session GET.
  await t.read([1]);
  assert.deepEqual(t.calls.map(c => c.key), ['GET /api/v2/auth/session', READ, READ]);
  assert.ok(!JSON.stringify(result).includes(CSRF));
});

test('session mode without a session: nothing is POSTed, one V1 read answers', async () => {
  const t = setup({ auth: 'session', routes: { 'GET /api/v2/auth/session': () => problem(401, 'authentication_required') } });
  const result = await t.read([1, 2]);
  assert.equal(t.v2Reads().length, 0, 'the POST is never built without a CSRF token');
  assert.deepEqual(t.v1.reads, [[1, 2]]);
  assert.equal(result.source, 'v1');
  assert.equal(result.fallback, 'credential_unavailable');
});

for (const [name, response] of [
  ['network error', () => { throw new TypeError('fetch failed'); }],
  ['gateway error 500', () => problem(500, 'internal_error')],
  ['missing route 404', () => problem(404, 'not_found')]
]) {
  test(`fallback (${name}): exactly one V2 read, then exactly one V1 read`, async () => {
    const t = setup({ routes: { [READ]: response } });
    const result = await t.read([1, 2]);
    assert.equal(t.v2Reads().length, 1, 'V2 is not retried');
    assert.deepEqual(t.v1.reads, [[1, 2]]);
    assert.equal(result.source, 'v1');
    assert.deepEqual(result.servos, V1_REPLY([1, 2]).servos);
  });
}

for (const [label, body] of [
  ['not an array', { data: { id: 1 } }],
  ['unknown ID', { data: [{ id: 9, responding: true, position_ticks: 1, error: null }] }],
  ['duplicate ID', { data: [{ id: 1, responding: false, error: 'x' }, { id: 1, responding: false, error: 'x' }] }],
  ['position out of range', { data: [{ id: 1, responding: true, position_ticks: 1001, error: null }] }],
  ['responding not boolean', { data: [{ id: 1, responding: 'yes', position_ticks: 1, error: null }] }],
  ['no data', { robots: [] }]
]) {
  test(`invalid response (${label}): no V2 value is shown, one V1 read answers`, async () => {
    const t = setup({ routes: { [READ]: () => json(200, body) } });
    const result = await t.read([1, 2]);
    assert.equal(t.v2Reads().length, 1);
    assert.deepEqual(t.v1.reads, [[1, 2]]);
    assert.equal(result.source, 'v1');
    assert.equal(result.fallback, 'invalid_response');
  });
}

for (const status of [401, 403]) {
  test(`unauthorized ${status}: blocks V2, answers with V1, and later reads send no V2 request`, async () => {
    const t = setup({ routes: { [READ]: () => problem(status, status === 401 ? 'authentication_required' : 'permission_denied') } });
    const first = await t.read([1]);
    assert.equal(first.source, 'v1');
    assert.equal(first.fallback, 'unauthorized');
    assert.equal(t.bridge.status().mode, 'v1_fallback');
    assert.equal(t.bridge.status().reason, 'unauthorized');
    assert.ok(t.changes > 0, 'the page is told about the switch');
    await t.read([1]);
    assert.equal(t.v2Reads().length, 1, 'no further V2 read');
    assert.deepEqual(t.v1.reads, [[1], [1]], 'one V1 read per call');
    // A new host configuration lifts the block.
    t.host.configure({ flag: 'v2', credentialProvider: () => TOKEN });
    await t.read([1]);
    assert.equal(t.v2Reads().length, 2);
  });
}

for (const [code, v1Code, phase] of [
  ['robot_busy', 'ROBOT_BUSY', 'busy'], ['robot_rejected', 'ROBOT_REJECTED', 'rejected'],
  ['robot_timeout', 'ROBOT_TIMEOUT', 'no_response'], ['robot_method_missing', 'ROBOT_METHOD_MISSING', 'unsupported'],
  ['presence_stale', 'ROBOT_STALE', 'disconnected'], ['motion_active', 'MOTION_ACTIVE', 'error']
]) {
  test(`robot answer ${code}: shown like V1 (${phase}), never followed by a V1 read`, async () => {
    const t = setup({ routes: { [READ]: () => problem(code === 'motion_active' || code === 'robot_busy' ? 409 : 502, code) } });
    await assert.rejects(t.read([1]), error => { assert.equal(error.code, v1Code); assert.equal(classifyError(error), phase); return true; });
    assert.equal(t.v1.reads.length, 0);
    assert.equal(t.v2Reads().length, 1);
  });
}

test('a V2 client timeout is shown as no response and is not followed by a V1 read', async () => {
  const fetch = (url, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));
  const client = createV2Client({ getCredential: () => TOKEN, fetch, origin: ORIGIN, timeoutMs: 5 });
  const host = createV2Host();
  host.configure({ flag: 'v2', credentialProvider: () => TOKEN });
  const v1 = [];
  const bridge = createV2Bridge({ host, v1ListRobots: async () => [], setTimer: () => 0, clearTimer: () => {},
    createClient: () => ({ ...client, readServoStatus: (id, ids) => client.readServoStatus(id, ids, { timeoutMs: 5 }) }) });
  await assert.rejects(bridge.readServoStatus({ robotId: 'R1', ids: [1], v1Read: async ids => { v1.push(ids); return V1_REPLY(ids); } }),
    error => classifyError(error) === 'no_response');
  assert.equal(v1.length, 0);
});

test('no fallback while the page no longer wants a read (bus in use): no V1 read, shown as busy', async () => {
  const t = setup({ routes: { [READ]: () => problem(500, 'internal_error') } });
  await assert.rejects(t.read([1], { canFallback: () => false }), error => classifyError(error) === 'busy');
  assert.equal(t.v1.reads.length, 0);
  assert.equal(t.v2Reads().length, 1);
});

test('the poller still sends one request at a time and nothing while not wanted (V2 mode)', async () => {
  const t = setup();
  const state = { hardware: { servo_count: 3 } };
  let wanted = false, pending = null;
  const poller = createServoStatusPoller({
    state, wanted: () => wanted,
    read: ids => t.read(ids),
    schedule: fn => { pending = fn; return 1; }, unschedule: () => { pending = null; }
  });
  poller.sync();
  assert.equal(pending, null, 'not wanted: nothing is scheduled');
  wanted = true;
  poller.sync();
  const run = pending(); pending = null;
  poller.sync(); // while in flight: no second read is scheduled
  assert.equal(pending, null);
  await run;
  assert.equal(t.v2Reads().length, 1);
  assert.equal(t.v1.reads.length, 0);
  assert.equal(state.servoStatus.phase, 'ok');
  assert.deepEqual(Object.keys(state.servoStatus.byId).map(Number), [1, 2, 3]);
  wanted = false;
  poller.sync();
  assert.equal(pending, null, 'leaving Positions stops polling');
});

test('the client refuses invalid IDs before sending anything', async () => {
  const calls = [];
  const client = createV2Client({ getCredential: () => TOKEN, fetch: async (...args) => { calls.push(args); return json(200, { data: [] }); }, origin: ORIGIN });
  for (const ids of [[], [0], [254], [1, 1], [1.5], 'x', Array.from({ length: 254 }, (_, i) => i + 1)]) {
    await assert.rejects(client.readServoStatus('R1', ids), error => error.status === 0 && error.code === 'invalid_request');
  }
  assert.equal(calls.length, 0);
});

test('v1ServoStatusFromV2 keeps only requested IDs in request order', () => {
  const mapped = v1ServoStatusFromV2([{ id: 2, responding: false, position_ticks: null, error: null }], [2, 1]);
  assert.deepEqual(mapped.servos.map(s => [s.id, s.state, s.error]), [[2, 'no_response', 'No position reply'], [1, 'not_read', 'Not read']]);
});

test('app.js routes only Status -> Positions servo reads through the bridge; Set ID diagnostic and count stay V1', () => {
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const poller = app.slice(app.indexOf('const servoPoller = createServoStatusPoller'), app.indexOf('// ---- Status → Set ID'));
  assert.match(poller, /v2\.readServoStatus\(\{/);
  assert.match(poller, /canFallback: servoReadWanted/);
  assert.match(poller, /robotPath\('servo-status'\)/, 'the V1 request is unchanged');
  const setup = app.slice(app.indexOf('const servoSetup = createServoSetup'), app.indexOf('// ---- Actions & dance'));
  // Only the Set ID write may use V2 (Phase 4 step 4); no servo read through V2 there.
  assert.deepEqual([...setup.matchAll(/\bv2\.(\w+)/g)].map(m => m[1]), ['changeServoId', 'servoWorkspace']);
  assert.doesNotMatch(app, /SetServoCount[^\n]*v2\.|v2\.[^\n]*SetBusServoID/);
});
