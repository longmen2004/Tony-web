// Phase 4 step 4 (frontend half): Status -> Set ID. Only the ID WRITE may use
// API V2 (POST /servos/id-changes, reconciled by GET /commands/{id}); Get Status
// (USB check, isolation confirmation, the unaddressed single-servo diagnostic)
// stays V1. After the POST may have left the browser no V1 write follows.
// Uses the real V2 HTTP client, bridge and Set ID controller with a recording
// fake fetch. No request leaves the test process.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createV2Host } from '../public/v2/host.mjs';
import { createV2Bridge } from '../public/v2/bridge.mjs';
import { createV2Client } from '../public/v2/http-client.mjs';
import { createServoSetup, freshSetup } from '../public/controls/servo-setup.mjs';

const TOKEN = 'phase-four-servo-id-change-token-32-chars';
const CSRF = 'csrf-token-abcdefghijklmnopqrstuvwxyz-0123';
const ORIGIN = 'http://gateway.test';
const CID = '0b9d7c1e-1111-4222-8333-944455556666';
const POST_PATH = '/api/v2/robots/R1/servos/id-changes';
const CMD_PATH = `/api/v2/robots/R1/commands/${CID}`;
const POST = 'POST ' + POST_PATH, POLL = 'GET ' + CMD_PATH;
const json = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
const problem = (status, code, outcome = 'not_executed') => json(status, { type: 'urn:rcsa:problem:' + code, title: `Problem ${code}`, status, code, outcome });
const sessionBody = () => ({ data: { authenticated: true, csrf_token: CSRF, expires_at: '2026-11-12T16:00:00.000Z', idle_expires_at: '2026-11-12T08:30:00.000Z' } });
const command = (state, extra = {}) => ({
  id: CID, robot_id: 'R1', kind: 'servo_id_change', state,
  outcome: state === 'succeeded' ? 'executed' : state === 'outcome_unknown' ? 'unknown' : 'not_executed',
  created_at: '2026-11-12T08:00:00.000Z', updated_at: '2026-11-12T08:00:01.000Z', ...extra
});
const accepted = (headers = { Location: CMD_PATH }) => json(202, { data: command('accepted') }, headers);
const succeeded = (observed = 18) => json(200, { data: command('succeeded', { result: { verified: true, observed_id: observed, old_id: 17, new_id: 18 } }) });
const V1_RESULT = { old_id: 17, new_id: 18, observed_id: 18, verified: true };

// polls: responses for successive GET /commands/{id} (the last one repeats).
function setup({ flag = 'v2', auth = 'bearer', routes = {}, polls = [succeeded()], clock } = {}) {
  const host = createV2Host();
  if (flag === 'v2') host.configure(auth === 'session' ? { flag, auth } : { flag, credentialProvider: () => TOKEN });
  const calls = [];
  let poll = 0;
  const table = {
    'GET /api/v2/auth/session': () => json(200, sessionBody()),
    [POST]: () => accepted(),
    [POLL]: () => { const next = polls[Math.min(poll++, polls.length - 1)]; return typeof next === 'function' ? next() : next.clone(); },
    ...routes
  };
  const fetch = async (url, init) => {
    const path = new URL(url).pathname;
    calls.push({ key: `${init.method} ${path}`, init });
    const handler = table[`${init.method} ${path}`];
    return handler ? handler(init) : problem(404, 'not_found');
  };
  const v1 = { writes: 0 };
  const v1Write = async () => { v1.writes++; return V1_RESULT; };
  let keySeq = 0;
  const bridge = createV2Bridge({
    host, fetch, origin: ORIGIN, v1ListRobots: async () => [],
    randomUUID: () => `servo-id-key-${String(++keySeq).padStart(8, '0')}`,
    setTimer: fn => { setImmediate(fn); return 1; }, clearTimer: () => {},
    ...(clock ? { now: clock } : {})
  });
  return {
    host, bridge, calls, v1, v1Write,
    change: (args = {}) => bridge.changeServoId({ robotId: 'R1', currentId: 17, newId: 18, v1Write, ...args }),
    posts: () => calls.filter(c => c.key === POST),
    polls: () => calls.filter(c => c.key === POLL)
  };
}

const noSecrets = value => { const text = JSON.stringify(value) + String(value?.message ?? ''); return ![TOKEN, CSRF, 'servo-id-key-'].some(s => text.includes(s)); };

// ---------- V1 default and routing before anything is sent ----------

test('V1 default: flag off sends exactly one V1 set-id and no V2 request', async () => {
  const t = setup({ flag: 'v1' });
  assert.deepEqual(await t.change(), { data: V1_RESULT, source: 'v1' });
  assert.equal(t.v1.writes, 1);
  assert.equal(t.calls.length, 0);
});

test('V2 flag without a credential provider, or an unaddressable robot ID: one V1 write, no V2 request', async () => {
  const host = createV2Host();
  host.configure({ flag: 'v2' });
  const calls = [];
  const bridge = createV2Bridge({ host, origin: ORIGIN, fetch: async (...a) => { calls.push(a); return problem(500, 'x'); }, v1ListRobots: async () => [] });
  let writes = 0;
  assert.equal((await bridge.changeServoId({ robotId: 'R1', currentId: 17, newId: 18, v1Write: async () => { writes++; return V1_RESULT; } })).source, 'v1');
  const t = setup();
  assert.equal((await t.change({ robotId: 'bad id/..' })).source, 'v1');
  assert.equal(writes + t.v1.writes, 2);
  assert.equal(calls.length + t.calls.length, 0);
});

test('session without a CSRF token: no POST is built, the write goes once through V1', async () => {
  const t = setup({ auth: 'session', routes: { 'GET /api/v2/auth/session': () => problem(401, 'authentication_required') } });
  const written = await t.change();
  assert.equal(written.source, 'v1');
  assert.equal(t.posts().length, 0);
  assert.equal(t.v1.writes, 1);
});

test('bearer: no credential at send time means nothing was sent; one V1 write', async () => {
  const host = createV2Host();
  host.configure({ flag: 'v2', credentialProvider: () => null });
  const calls = [];
  const bridge = createV2Bridge({ host, origin: ORIGIN, fetch: async (...a) => { calls.push(a); return accepted(); }, v1ListRobots: async () => [] });
  let writes = 0;
  const written = await bridge.changeServoId({ robotId: 'R1', currentId: 17, newId: 18, v1Write: async () => { writes++; return V1_RESULT; } });
  assert.equal(written.source, 'v1');
  assert.equal(writes, 1);
  assert.equal(calls.length, 0);
});

// ---------- Success, polling and idempotency ----------

test('bearer success: exact body, fresh Idempotency-Key, Location polled until terminal, no V1 write', async () => {
  const running = json(200, { data: command('running') });
  const t = setup({ polls: [running, running, succeeded()] });
  const written = await t.change();
  assert.deepEqual(written, { data: { verified: true, observed_id: 18 }, source: 'v2', commandId: CID });
  const [post] = t.posts();
  assert.deepEqual(JSON.parse(post.init.body), { current_id: 17, new_id: 18, isolated_single_servo_confirmed: true });
  assert.equal(post.init.headers.Authorization, 'Bearer ' + TOKEN);
  assert.equal(post.init.headers['Idempotency-Key'], 'servo-id-key-00000001');
  assert.equal(post.init.headers['X-CSRF-Token'], undefined);
  assert.equal(post.init.credentials, 'omit');
  assert.equal(t.polls().length, 3, 'polled until the command was terminal');
  assert.deepEqual(t.calls.map(c => c.key), [POST, POLL, POLL, POLL]);
  assert.equal(t.v1.writes, 0);
  assert.ok(noSecrets(written));
});

test('session success: cookie + X-CSRF-Token, no Bearer header', async () => {
  const t = setup({ auth: 'session', routes: { [POST]: init => init.headers['X-CSRF-Token'] === CSRF ? accepted() : problem(403, 'permission_denied') } });
  const written = await t.change();
  assert.equal(written.source, 'v2');
  assert.deepEqual(t.calls.map(c => c.key), ['GET /api/v2/auth/session', POST, POLL]);
  for (const { init } of t.calls) {
    assert.equal(init.headers.Authorization, undefined);
    assert.equal(init.credentials, 'include');
  }
});

test('a 202 that is already terminal (idempotent replay) needs no poll; 202 without Location polls the command', async () => {
  const replay = setup({ routes: { [POST]: () => json(202, { data: command('succeeded', { result: { verified: true, observed_id: 18 } }) }, { Location: CMD_PATH, 'Idempotency-Replayed': 'true' }) } });
  assert.equal((await replay.change()).source, 'v2');
  assert.equal(replay.polls().length, 0);
  const bare = setup({ routes: { [POST]: () => accepted({}) } });
  assert.equal((await bare.change()).source, 'v2');
  assert.equal(bare.polls().length, 1);
});

test('every user action gets a fresh Idempotency-Key; each action sends exactly one POST', async () => {
  const t = setup({ polls: [succeeded(18), succeeded(19)] });
  await t.change();
  await t.change({ currentId: 18, newId: 19 });
  assert.deepEqual(t.posts().map(p => p.init.headers['Idempotency-Key']), ['servo-id-key-00000001', 'servo-id-key-00000002']);
});

test('no duplicate write: a second call while one is in flight is refused without sending', async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const t = setup({ polls: [() => gate.then(() => succeeded())] });
  const first = t.change();
  await new Promise(resolve => setImmediate(resolve));
  await assert.rejects(t.change(), error => error.code === 'V2_ID_BUSY');
  release();
  assert.equal((await first).source, 'v2');
  assert.equal(t.posts().length, 1);
  assert.equal(t.v1.writes, 0);
});

test('a failed poll is only a read: it is retried, the write is not', async () => {
  const t = setup({ polls: [() => { throw new TypeError('fetch failed'); }, problem(503, 'service_unavailable'), succeeded()] });
  assert.equal((await t.change()).source, 'v2');
  assert.equal(t.posts().length, 1);
  assert.equal(t.polls().length, 3);
});

// ---------- Uncertain outcomes: ID may have changed, never resent, never V1 ----------

for (const [name, routes, polls] of [
  ['network error', { [POST]: () => { throw new TypeError('fetch failed'); } }],
  ['gateway 500', { [POST]: () => problem(500, 'internal_error') }],
  ['503 without body', { [POST]: () => new Response('', { status: 503 }) }],
  ['unreadable 202 (no command ID)', { [POST]: () => json(202, { data: { state: 'accepted' } }) }],
  ['unreadable 202 (empty body)', { [POST]: () => new Response('', { status: 202 }) }],
  ['202 with a foreign Location', { [POST]: () => accepted({ Location: '/api/v2/robots/R2/commands/' + CID }) }],
  ['200 instead of 202', { [POST]: () => json(200, { data: command('accepted') }) }],
  ['4xx with outcome unknown', { [POST]: () => problem(409, 'robot_busy', 'unknown') }],
  ['vanished command (poll 404)', {}, [problem(404, 'command_not_found')]],
  ['terminal outcome_unknown', {}, [json(200, { data: command('outcome_unknown', { problem: { code: 'id_write_uncertain', title: 'The robot did not confirm the new ID.' } }) })]],
  ['failed with robot timeout', {}, [json(200, { data: command('failed', { problem: { code: 'robot_timeout', title: 'Robot API request timed out' } }) })]],
  ['failed without a problem', {}, [json(200, { data: command('failed') })]],
  ['succeeded, wrong observed ID', {}, [succeeded(17)]],
  ['succeeded, not verified', {}, [json(200, { data: command('succeeded', { result: { verified: false, observed_id: 18 } }) })]]
]) {
  test(`uncertain (${name}): may have changed, exactly one POST, no V1 write`, async () => {
    const t = setup({ routes, ...(polls ? { polls } : {}) });
    await assert.rejects(t.change(), error => {
      assert.equal(error.code, 'V2_ID_OUTCOME_UNKNOWN');
      assert.equal(error.details.outcomeUnknown, true);
      assert.ok(noSecrets(error));
      return true;
    });
    assert.equal(t.posts().length, 1, 'not retried');
    assert.equal(t.v1.writes, 0, 'no V1 write after the POST may have left');
  });
}

test('uncertain (POST timeout): one POST, no V1 write', async () => {
  const methods = [];
  const fetch = (url, init) => { methods.push(init.method); return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))); };
  const host = createV2Host();
  host.configure({ flag: 'v2', credentialProvider: () => TOKEN });
  const bridge = createV2Bridge({ host, v1ListRobots: async () => [],
    createClient: options => createV2Client({ ...options, fetch, origin: ORIGIN, timeoutMs: 5 }) });
  let writes = 0;
  await assert.rejects(bridge.changeServoId({ robotId: 'R1', currentId: 17, newId: 18, v1Write: async () => { writes++; } }),
    error => error.code === 'V2_ID_OUTCOME_UNKNOWN');
  assert.deepEqual(methods, ['POST']);
  assert.equal(writes, 0);
});

test('uncertain (confirmation not obtained in time): the poll budget ends as may-have-changed', async () => {
  let clock = 0;
  const t = setup({ clock: () => (clock += 20000), polls: [json(200, { data: command('running') })] });
  await assert.rejects(t.change(), error => error.code === 'V2_ID_OUTCOME_UNKNOWN' && /in time/.test(error.message));
  assert.equal(t.posts().length, 1);
  assert.equal(t.v1.writes, 0);
});

test('uncertain (session refused while polling): may have changed, V2 blocked afterwards', async () => {
  const t = setup({ polls: [problem(401, 'authentication_required')] });
  await assert.rejects(t.change(), error => error.code === 'V2_ID_OUTCOME_UNKNOWN');
  assert.equal(t.bridge.status().reason, 'unauthorized');
  assert.equal(t.v1.writes, 0);
});

// ---------- Certain refusals: not applied, never resent, never V1 ----------

for (const [name, routes, polls] of [
  ['400 invalid request', { [POST]: () => problem(400, 'invalid_request') }],
  ['409 idempotency conflict', { [POST]: () => problem(409, 'idempotency_conflict') }],
  ['404 robot not found', { [POST]: () => problem(404, 'robot_not_found') }],
  ['command failed: USB required', {}, [json(200, { data: command('failed', { problem: { code: 'usb_required', title: 'The active board connection is UART/GPIO. Servo ID setup works over USB only.' } }) })]],
  ['command failed: robot busy', {}, [json(200, { data: command('failed', { problem: { code: 'robot_busy', title: 'Robot is busy' } }) })]],
  ['command rejected by the Pi', {}, [json(200, { data: command('rejected', { outcome: 'rejected', problem: { code: 'robot_rejected', title: 'Robot rejected SetBusServoID' } }) })]]
]) {
  test(`certain refusal (${name}): not applied, one POST, no V1 write`, async () => {
    const t = setup({ routes, ...(polls ? { polls } : {}) });
    await assert.rejects(t.change(), error => {
      assert.equal(error.code, 'V2_ID_NOT_APPLIED');
      assert.equal(error.details.outcomeUnknown, false);
      assert.ok(noSecrets(error));
      return true;
    });
    assert.equal(t.posts().length, 1);
    assert.equal(t.v1.writes, 0);
  });
}

for (const status of [401, 403]) {
  test(`POST ${status}: not applied, no V1 write for this action, later requests no longer use V2`, async () => {
    const t = setup({ routes: { [POST]: () => problem(status, status === 401 ? 'authentication_required' : 'permission_denied') } });
    await assert.rejects(t.change(), error => error.code === 'V2_ID_NOT_APPLIED');
    assert.equal(t.v1.writes, 0, 'the attempted write never falls back');
    assert.equal(t.bridge.status().reason, 'unauthorized');
    assert.equal(t.bridge.status().mode, 'v1_fallback');
    // A later, separate action cannot build a V2 request any more: it goes through V1.
    const later = await t.change();
    assert.equal(later.source, 'v1');
    assert.equal(t.posts().length, 1, 'no further V2 POST');
  });
}

// ---------- Client ----------

test('client refuses invalid IDs or keys before sending anything', async () => {
  const calls = [];
  const client = createV2Client({ getCredential: () => TOKEN, fetch: async (...a) => { calls.push(a); return accepted(); }, origin: ORIGIN });
  const key = 'servo-id-key-00000001';
  for (const args of [
    { currentId: 17, newId: 17, idempotencyKey: key }, { currentId: 17, newId: 254, idempotencyKey: key },
    { currentId: -1, newId: 18, idempotencyKey: key }, { currentId: 17.5, newId: 18, idempotencyKey: key },
    { currentId: '17', newId: 18, idempotencyKey: key }, { currentId: 17, newId: 18 },
    { currentId: 17, newId: 18, idempotencyKey: 'short' }, { currentId: 17, newId: 18, idempotencyKey: 'servo id key with spaces' }
  ]) {
    await assert.rejects(client.changeServoId('R1', args), error => error.status === 0 && error.code === 'invalid_request' && error.outcome === 'not_executed', JSON.stringify(args));
  }
  await assert.rejects(client.changeServoId('../R1', { currentId: 17, newId: 18, idempotencyKey: key }), error => error.status === 0);
  assert.equal(calls.length, 0);
  // 0 and 253 are valid bus IDs.
  const ok = await client.changeServoId('R1', { currentId: 0, newId: 253, idempotencyKey: key });
  assert.equal(ok.commandId, CID);
  assert.equal(ok.location, CMD_PATH);
  assert.ok(!('idempotencyKey' in ok), 'the key is not handed back to page code');
});

// ---------- Set ID controller: diagnostic unchanged, lock after every V2 outcome ----------

function page({ flag = 'v2', routes, polls } = {}) {
  const t = setup({ flag, routes, polls });
  const state = { epoch: 1, servoSetup: freshSetup() };
  const requests = [];
  const setupRequest = async (action, body) => {
    requests.push([action, body]);
    if (action === 'diagnose') return { servo: { id: 17, responding: true, position_ticks: 505, temperature_c: 40, voltage_mv: 12000 } };
    return { old_id: body.oldId, new_id: body.newId, observed_id: body.newId, verified: true };
  };
  // Same wiring as app.js: Get Status is V1; only the write goes to the bridge.
  const controller = createServoSetup({
    state, setupRequest,
    readBoard: async () => { requests.push(['GetBoardCommunication']); return { active: { channel: 'usb' } }; },
    confirmIsolation: async () => { requests.push(['confirm']); return true; },
    writeId: async (oldId, newId) => {
      const written = await t.bridge.changeServoId({ robotId: 'R1', currentId: oldId, newId, v1Write: () => setupRequest('set-id', { oldId, newId, confirmSingleServo: true }) });
      return { result: written.data, source: written.source };
    }
  });
  return { t, state, requests, controller };
}

test('Get Status is unchanged V1 (board read, confirmation, diagnose); no V2 request before the write', async () => {
  const p = page();
  await p.controller.getStatus();
  assert.equal(p.state.servoSetup.phase, 'ready');
  assert.equal(p.state.servoSetup.currentId, 17, 'prefilled with the actual ID');
  assert.equal(p.state.servoSetup.diag.temperature_c, 40, 'diagnostic data still comes from V1');
  assert.deepEqual(p.requests, [['GetBoardCommunication'], ['confirm'], ['diagnose', { confirmSingleServo: true }]]);
  assert.equal(p.t.calls.length, 0);
});

test('V2 is never used before Get Status is ready, nor for an invalid or same ID', async () => {
  const p = page();
  assert.equal((await p.controller.setId(18, 17)).kind, 'blocked', 'locked: Get Status first');
  await p.controller.getStatus();
  assert.equal((await p.controller.setId(254)).kind, 'blocked');
  assert.equal((await p.controller.setId(17)).kind, 'blocked');
  assert.equal(p.t.calls.length, 0);
});

test('V1 route: the controller behaves exactly as before (verified stays ready)', async () => {
  const p = page({ flag: 'v1' });
  await p.controller.getStatus();
  assert.equal((await p.controller.setId(18)).kind, 'verified');
  assert.equal(p.state.servoSetup.phase, 'ready');
  assert.equal(p.state.servoSetup.currentId, 18);
  assert.deepEqual(p.requests.filter(r => r[0] === 'set-id').map(r => r[1]), [{ oldId: 17, newId: 18, confirmSingleServo: true }]);
  assert.equal(p.t.calls.length, 0);
});

test('V2 verified: shown as verified, then locked; Get Status is required before another change', async () => {
  const p = page();
  await p.controller.getStatus();
  const outcome = await p.controller.setId(18);
  assert.equal(outcome.kind, 'verified');
  assert.match(outcome.text, /now reports ID 18/);
  const s = p.state.servoSetup;
  assert.equal(s.phase, 'locked');
  assert.equal(s.currentId, null);
  assert.match(s.notice, /Get Status/);
  assert.equal((await p.controller.setId(19, 18)).kind, 'blocked');
  assert.equal(p.t.posts().length, 1);
  assert.equal(p.requests.filter(r => r[0] === 'set-id').length, 0, 'no V1 set-id');
  assert.ok(noSecrets(p.state));
});

test('V2 uncertain: "may have changed", locked, not resent and no V1 write', async () => {
  const p = page({ routes: { [POST]: () => problem(502, 'robot_http_error') } });
  await p.controller.getStatus();
  const outcome = await p.controller.setId(18);
  assert.equal(outcome.kind, 'uncertain');
  assert.match(outcome.text, /may already have changed\. It was not sent again/);
  assert.equal(p.state.servoSetup.phase, 'locked');
  assert.equal((await p.controller.setId(18, 17)).kind, 'blocked');
  assert.equal(p.t.posts().length, 1);
  assert.equal(p.requests.filter(r => r[0] === 'set-id').length, 0);
  assert.ok(noSecrets(p.state));
});

test('V2 certain refusal: "not changed", locked, no V1 write', async () => {
  const p = page({ polls: [json(200, { data: command('failed', { problem: { code: 'usb_required', title: 'Servo ID setup works over USB only.' } }) })] });
  await p.controller.getStatus();
  const outcome = await p.controller.setId(18);
  assert.equal(outcome.kind, 'refused');
  assert.match(outcome.text, /^Not changed: Servo ID setup works over USB only\. \(usb_required\)/);
  assert.equal(p.state.servoSetup.phase, 'locked');
  assert.equal(p.requests.filter(r => r[0] === 'set-id').length, 0);
});

test('V2 403: locked as not applied; after Get Status again the next write uses V1', async () => {
  const p = page({ routes: { [POST]: () => problem(403, 'permission_denied') } });
  await p.controller.getStatus();
  assert.equal((await p.controller.setId(18)).kind, 'refused');
  assert.equal(p.state.servoSetup.phase, 'locked');
  assert.equal(p.requests.filter(r => r[0] === 'set-id').length, 0, 'never a V1 write for the attempted action');
  await p.controller.getStatus();
  assert.equal((await p.controller.setId(18)).kind, 'verified');
  assert.equal(p.requests.filter(r => r[0] === 'set-id').length, 1, 'a new action may use V1 once V2 is blocked');
  assert.equal(p.t.posts().length, 1);
});

// ---------- Page wiring ----------

test('app.js: only the Set ID write uses the bridge; Get Status, board read and diagnose stay V1', () => {
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const wiring = app.slice(app.indexOf('const servoSetupRequest'), app.indexOf('// ---- Actions & dance'));
  assert.deepEqual([...wiring.matchAll(/\bv2\.(\w+)/g)].map(m => m[1]), ['changeServoId', 'servoWorkspace']);
  assert.match(wiring, /readBoard: \(\) => command\('GetBoardCommunication'\)/);
  assert.match(wiring, /setupRequest: servoSetupRequest/, 'diagnose still goes through the V1 servo-setup request');
  assert.match(wiring, /requestApi\(robotPath\('servo-setup'\), \{ method: 'POST', timeout: 30000, body: JSON\.stringify\(\{ action, \.\.\.body \}\) \}\)/, 'the V1 request is unchanged');
  assert.match(wiring, /servoSetupRequest\('set-id', \{ oldId, newId, confirmSingleServo: true \}\)/, 'the V1 write body is unchanged');
  assert.match(wiring, /if \(state\.demo\) return \{ result: await v1Write\(\), source: 'v1' \}/);
  assert.match(wiring, /v2\.changeServoId\(\{ robotId: state\.robot\?\.id, currentId: oldId, newId, v1Write \}\)/);
  assert.equal([...app.matchAll(/\bv2\.changeServoId\(/g)].length, 1);
  // The form still reaches the write only through the controller (one write per submit).
  const form = app.slice(app.indexOf("if (form.id === 'servo-id-form')"), app.indexOf("if (form.id === 'camera-config-form')"));
  assert.equal(form.match(/servoSetup\.setId\(/g).length, 1);
  assert.doesNotMatch(form, /v2\./);
  // The isolation confirmation dialog is unchanged.
  assert.match(app, /I confirm that <strong>exactly one<\/strong> bus servo is physically connected/);
});
