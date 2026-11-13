// Phase 5 step 3 (frontend): Control mode Start, and the stop before a mode
// switch, through API V2 PUT / DELETE /mode-session, reconciled by
// GET /commands/{id}. Stop Task / Reset, Restart and Reboot stay V1.
// Uses the real V2 HTTP client, bridge and mode controller with a recording
// fake fetch. No request leaves the test process.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createV2Host } from '../public/v2/host.mjs';
import { createV2Bridge, modeSessionTarget } from '../public/v2/bridge.mjs';
import { createV2Client, validModeTarget, modeSessionFrom } from '../public/v2/http-client.mjs';
import { createModeController } from '../public/controls/mode-controller.mjs';

const TOKEN = 'phase-five-mode-session-token-32-chars';
const CSRF = 'csrf-token-abcdefghijklmnopqrstuvwxyz-0123';
const ORIGIN = 'http://gateway.test';
const CID = '1c2d3e4f-1111-4222-8333-944455556666';
const PATH = '/api/v2/robots/R1/mode-session';
const CMD_PATH = `/api/v2/robots/R1/commands/${CID}`;
const PUT = 'PUT ' + PATH, DELETE = 'DELETE ' + PATH, POLL = 'GET ' + CMD_PATH;
const json = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
const problem = (status, code, outcome = 'not_executed') => json(status, { type: 'urn:rcsa:problem:' + code, title: `Problem ${code}`, status, code, outcome });
const sessionBody = () => ({ data: { authenticated: true, csrf_token: CSRF, expires_at: '2026-11-13T16:00:00.000Z', idle_expires_at: '2026-11-13T08:30:00.000Z' } });
const ACTIVE = mode => ({ loaded_mode_id: mode, running: true, phase: 'active', last_error: null, revision: 4, updated_at: 101 });
const IDLE = { loaded_mode_id: null, running: false, phase: 'idle', last_error: null, revision: 8, updated_at: 102 };
const command = (state, extra = {}) => ({
  id: CID, robot_id: 'R1', kind: 'mode_session_start', state,
  outcome: state === 'succeeded' ? 'executed' : state === 'outcome_unknown' ? 'unknown' : 'not_executed',
  created_at: '2026-11-13T08:00:00.000Z', updated_at: '2026-11-13T08:00:01.000Z', ...extra
});
const accepted = () => json(202, { data: command('accepted') }, { Location: CMD_PATH });
const done = result => json(200, { data: command('succeeded', { result }) });
const failed = (code, state = 'failed') => json(200, { data: command(state, { problem: { code, title: `Problem ${code}` } }) });

// polls: responses for successive GET /commands/{id} (the last one repeats).
function setup({ flag = 'v2', auth = 'bearer', routes = {}, polls = [done(ACTIVE(4))], clock, credential = () => TOKEN } = {}) {
  const host = createV2Host();
  if (flag === 'v2') host.configure(auth === 'session' ? { flag, auth } : { flag, credentialProvider: credential });
  const calls = [];
  let poll = 0;
  const table = {
    'GET /api/v2/auth/session': () => json(200, sessionBody()),
    [PUT]: () => accepted(),
    [DELETE]: () => accepted(),
    [POLL]: () => { const next = polls[Math.min(poll++, polls.length - 1)]; return typeof next === 'function' ? next() : next.clone(); },
    ...routes
  };
  const fetch = async (url, init) => {
    const key = `${init.method} ${new URL(url).pathname}`;
    calls.push({ key, init });
    const handler = table[key];
    return handler ? handler(init) : problem(404, 'not_found');
  };
  const v1 = [];
  let keySeq = 0;
  const bridge = createV2Bridge({
    host, fetch, origin: ORIGIN, v1ListRobots: async () => [],
    randomUUID: () => `mode-session-key-${String(++keySeq).padStart(8, '0')}`,
    setTimer: fn => { setImmediate(fn); return 1; }, clearTimer: () => {},
    ...(clock ? { now: clock } : {})
  });
  return {
    host, bridge, calls, v1,
    start: (args = {}) => bridge.startModeSession({ robotId: 'R1', mode: 4, method: 'pc', v1Start: async () => { v1.push('start'); return { started: true }; }, ...args }),
    stop: (args = {}) => bridge.stopModeSession({ robotId: 'R1', v1Stop: async () => { v1.push('stop'); return { stopped: true }; }, ...args }),
    writes: () => calls.filter(c => c.key === PUT || c.key === DELETE),
    polls: () => calls.filter(c => c.key === POLL)
  };
}
const noSecrets = value => { const text = JSON.stringify(value) + String(value?.message ?? ''); return ![TOKEN, CSRF, 'mode-session-key-'].some(s => text.includes(s)); };

// ---------- Mapping ----------

test('mapping: Mode 1 Manual PC -> manual_pc, Mode 1 Gamepad -> gamepad, Modes 2-18 -> automatic', () => {
  assert.deepEqual(modeSessionTarget(1, 'pc'), { mode_id: 1, input_method: 'manual_pc' });
  assert.deepEqual(modeSessionTarget(1, 'gamepad'), { mode_id: 1, input_method: 'gamepad' });
  for (let mode = 2; mode <= 18; mode++) {
    for (const method of ['pc', 'gamepad']) assert.deepEqual(modeSessionTarget(mode, method), { mode_id: mode, input_method: 'automatic' });
  }
  for (const [mode, method] of [[0, 'pc'], [19, 'pc'], [1.5, 'pc'], ['1', 'pc'], [1, 'automatic'], [1, undefined]]) {
    assert.equal(modeSessionTarget(mode, method), null, `${mode}/${method}`);
  }
  // The client applies the same rule as the gateway before sending.
  assert.ok(validModeTarget(1, 'manual_pc') && validModeTarget(1, 'gamepad') && validModeTarget(9, 'automatic'));
  assert.ok(!validModeTarget(1, 'automatic') && !validModeTarget(4, 'gamepad') && !validModeTarget(19, 'automatic'));
});

test('mode session readback: GET /mode-session is sanitized; a wrong shape is invalid_response', async () => {
  const replies = [json(200, { data: { ...ACTIVE(2), extra: 'x' } }), json(200, { data: { loaded_mode_id: 2, running: 'yes', phase: 'active' } })];
  const client = createV2Client({ origin: ORIGIN, getCredential: () => TOKEN, fetch: async () => replies.shift() });
  assert.deepEqual(await client.getModeSession('R1'), { loaded_mode_id: 2, running: true, phase: 'active', last_error: null });
  await assert.rejects(client.getModeSession('R1'), e => e.code === 'invalid_response');
  assert.equal(modeSessionFrom({ loaded_mode_id: 19, running: false, phase: 'idle' }), null);
});

// ---------- V1 default and safe pre-send fallback ----------

test('V1 default: flag off sends exactly one V1 request and no V2 request', async () => {
  const t = setup({ flag: 'v1' });
  assert.equal((await t.start()).source, 'v1');
  assert.equal((await t.stop()).source, 'v1');
  assert.deepEqual(t.v1, ['start', 'stop']);
  assert.equal(t.calls.length, 0);
});

test('pre-send fallback: no CSRF session, no credential, or an unaddressable robot ID -> exactly one V1 request, nothing sent to V2', async () => {
  const noSession = setup({ auth: 'session', routes: { 'GET /api/v2/auth/session': () => problem(401, 'authentication_required') } });
  assert.equal((await noSession.start()).source, 'v1');
  assert.equal(noSession.writes().length, 0);
  assert.deepEqual(noSession.v1, ['start']);

  const noCredential = setup({ credential: () => null });
  assert.equal((await noCredential.stop()).source, 'v1');
  assert.equal(noCredential.calls.length, 0);
  assert.deepEqual(noCredential.v1, ['stop']);

  const badId = setup();
  assert.equal((await badId.start({ robotId: 'bad id/..' })).source, 'v1');
  assert.equal(badId.calls.length, 0);
  assert.deepEqual(badId.v1, ['start']);
});

test('an invalid mode/method is refused before sending: no V2 request and no V1 request', async () => {
  const t = setup();
  await assert.rejects(t.start({ mode: 1, method: 'joystick' }), e => e.code === 'V2_MODE_REFUSED' && e.details.outcomeUnknown === false && /Nothing was sent/.test(e.message));
  assert.equal(t.calls.length, 0);
  assert.equal(t.v1.length, 0);
});

// ---------- V2 success ----------

test('V2 start success: exact PUT body, fresh Idempotency-Key, polled until terminal, active confirmed, no V1', async () => {
  const running = json(200, { data: command('running') });
  const t = setup({ polls: [running, running, done(ACTIVE(4))] });
  const started = await t.start();
  assert.deepEqual(started, { data: { loaded_mode_id: 4, running: true, phase: 'active', last_error: null }, source: 'v2', commandId: CID });
  const [put] = t.writes();
  assert.deepEqual(JSON.parse(put.init.body), { mode_id: 4, input_method: 'automatic' });
  assert.equal(put.init.headers.Authorization, 'Bearer ' + TOKEN);
  assert.equal(put.init.headers['Idempotency-Key'], 'mode-session-key-00000001');
  assert.deepEqual(t.calls.map(c => c.key), [PUT, POLL, POLL, POLL]);
  assert.equal(t.v1.length, 0);
  assert.ok(noSecrets(started));

  // A second press is a new user action: a new key.
  await t.start();
  assert.equal(t.writes()[1].init.headers['Idempotency-Key'], 'mode-session-key-00000002');
});

test('V2 start maps Mode 1 Manual PC and Gamepad', async () => {
  const pc = setup({ polls: [done(ACTIVE(1))] });
  await pc.start({ mode: 1, method: 'pc' });
  const gamepad = setup({ polls: [done(ACTIVE(1))] });
  await gamepad.start({ mode: 1, method: 'gamepad' });
  assert.deepEqual(JSON.parse(pc.writes()[0].init.body), { mode_id: 1, input_method: 'manual_pc' });
  assert.deepEqual(JSON.parse(gamepad.writes()[0].init.body), { mode_id: 1, input_method: 'gamepad' });
});

test('V2 stop success (session mode): DELETE with CSRF and no body, idle confirmed, no V1', async () => {
  const t = setup({ auth: 'session', polls: [done(IDLE)] });
  const stopped = await t.stop();
  assert.equal(stopped.source, 'v2');
  assert.equal(stopped.data.phase, 'idle');
  const [del] = t.writes();
  assert.equal(del.key, DELETE);
  assert.equal(del.init.body, undefined);
  assert.equal(del.init.headers['X-CSRF-Token'], CSRF);
  assert.equal(del.init.headers.Authorization, undefined);
  assert.equal(del.init.credentials, 'include');
  assert.equal(t.v1.length, 0);
});

// ---------- No fallback and no retry once the request may have been sent ----------

test('after the PUT/DELETE may have left the browser: never resent and never sent through V1', async () => {
  const cases = [
    ['network error', () => { throw new TypeError('socket hang up'); }, 'V2_MODE_OUTCOME_UNKNOWN'],
    ['5xx', () => problem(502, 'robot_unreachable', 'unknown'), 'V2_MODE_OUTCOME_UNKNOWN'],
    ['unreadable 202', () => json(202, { data: { id: 'nope' } }), 'V2_MODE_OUTCOME_UNKNOWN'],
    ['409 refusal', () => problem(409, 'idempotency_conflict'), 'V2_MODE_REFUSED'],
    ['missing route', () => problem(404, 'not_found'), 'V2_MODE_REFUSED']
  ];
  for (const [name, reply, code] of cases) {
    for (const op of ['start', 'stop']) {
      const t = setup({ routes: { [PUT]: reply, [DELETE]: reply } });
      await assert.rejects(t[op](), e => e.code === code && e.details.outcomeUnknown === (code === 'V2_MODE_OUTCOME_UNKNOWN') && noSecrets(e), `${op} ${name}`);
      assert.equal(t.writes().length, 1, `${op} ${name}: exactly one write`);
      assert.equal(t.v1.length, 0, `${op} ${name}: no V1 request`);
    }
  }
});

test('401 on the PUT: refused, no V1 request for this press; later presses use V1', async () => {
  const t = setup({ routes: { [PUT]: () => problem(401, 'authentication_required') } });
  await assert.rejects(t.start(), e => e.code === 'V2_MODE_REFUSED' && /not sent through V1/.test(e.message));
  assert.equal(t.v1.length, 0);
  assert.equal((await t.start()).source, 'v1');
  assert.equal(t.writes().length, 1);
  assert.deepEqual(t.v1, ['start']);
});

test('polling failures are retried as reads; the write never is', async () => {
  const t = setup({ polls: [() => { throw new TypeError('lost'); }, () => problem(503, 'service_unavailable'), done(ACTIVE(4))] });
  assert.equal((await t.start()).source, 'v2');
  assert.equal(t.polls().length, 3);
  assert.equal(t.writes().length, 1);
});

// ---------- Uncertain and certain terminal outcomes ----------

test('uncertain outcomes are never reported as success', async () => {
  let at = 0;
  const cases = [
    ['terminal outcome_unknown', { polls: [failed('stop_unconfirmed', 'outcome_unknown')] }],
    ['robot did not confirm', { polls: [failed('invalid_robot_response')] }],
    ['cancelled half-way', { polls: [failed('command_cancelled')] }],
    ['succeeded but another mode', { polls: [done(ACTIVE(5))] }],
    ['succeeded but still loading', { polls: [done({ loaded_mode_id: 4, running: false, phase: 'loading' })] }],
    ['succeeded without a result', { polls: [json(200, { data: command('succeeded') })] }],
    ['command vanished', { polls: [problem(404, 'command_not_found')] }],
    ['poll budget', { polls: [json(200, { data: command('running') })], clock: () => (at += 60000) }]
  ];
  for (const [name, options] of cases) {
    const t = setup(options);
    await assert.rejects(t.start(), e => e.code === 'V2_MODE_OUTCOME_UNKNOWN' && e.details.outcomeUnknown === true && /may be running/.test(e.message), name);
    assert.equal(t.writes().length, 1, name);
    assert.equal(t.v1.length, 0, name);
  }
  // A DELETE that reports success but not idle is uncertain too.
  const stop = setup({ polls: [done(ACTIVE(4))] });
  await assert.rejects(stop.stop(), e => e.code === 'V2_MODE_OUTCOME_UNKNOWN' && /may still be running/.test(e.message));
});

test('known pre-work refusals in the terminal command are certain (not started)', async () => {
  for (const code of ['robot_busy', 'gamepad_disconnected', 'invalid_params']) {
    const t = setup({ polls: [failed(code)] });
    await assert.rejects(t.start({ mode: 1, method: 'gamepad' }), e => e.code === 'V2_MODE_REFUSED' && e.details.outcomeUnknown === false, code);
    assert.equal(t.v1.length, 0);
  }
});

// ---------- Mode controller wired to the real bridge ----------

function page({ demo = false, ...setupOptions } = {}) {
  const t = setup(setupOptions);
  const api = [], errors = [];
  let heartbeat = false;
  const state = { demo, robot: { id: 'R1', ip: '192.168.0.205' }, page: 'control', robotMode: 4, controlMethod: 'pc',
    controlRunning: false, modeOwned: false, busy: false, revision: 0, recovery: { enabled: true }, programStatus: null };
  async function runWrite(label, task, { stop = false } = {}) {
    if (state.busy && !stop) return;
    const revision = ++state.revision; state.busy = true;
    const guard = () => { if (revision !== state.revision) throw new Error('cancelled'); };
    try { await task(guard); guard(); } catch (error) { errors.push(error); }
    finally { if (revision === state.revision) state.busy = false; }
  }
  const controller = createModeController({
    state, runWrite, render: () => {}, toast: () => {}, openEditor: () => {}, closeEditor: () => {},
    command: async () => ({}), releaseBody: () => {}, stopHead: () => {}, centerHead: async () => {},
    startHeartbeat: () => { heartbeat = true; }, stopHeartbeat: () => { heartbeat = false; },
    api: async (url, options) => { const action = JSON.parse(options?.body || '{}').action; api.push(action || url); return { autoStandUp: true }; },
    startSession: ({ mode, method, v1Start }) => t.bridge.startModeSession({ robotId: state.robot.id, mode, method, v1Start }),
    stopSession: ({ v1Stop }) => t.bridge.stopModeSession({ robotId: state.robot.id, v1Stop })
  });
  const controlCalls = () => api.filter(a => typeof a === 'string' && !a.startsWith('/'));
  return { ...t, state, controller, errors, controlCalls, heartbeat: () => heartbeat };
}

test('Start through V2: the page shows the mode running only after confirmation; no V1 /control', async () => {
  const p = page({ polls: [done(ACTIVE(4))] });
  await p.controller.start();
  assert.equal(p.errors.length, 0);
  assert.equal(p.state.controlRunning, true);
  assert.equal(p.heartbeat(), true);
  assert.deepEqual(p.controlCalls(), [], 'no V1 /control start');
  assert.equal(p.writes().length, 1);
});

test('Start with an uncertain V2 outcome: not shown as running, the error says so, nothing resent', async () => {
  const p = page({ polls: [failed('stop_unconfirmed', 'outcome_unknown')] });
  await p.controller.start();
  assert.equal(p.state.controlRunning, false);
  assert.equal(p.heartbeat(), false);
  assert.equal(p.errors[0].code, 'V2_MODE_OUTCOME_UNKNOWN');
  assert.equal(p.errors[0].details.outcomeUnknown, true);
  assert.equal(p.writes().length, 1);
  assert.deepEqual(p.controlCalls(), []);
});

test('selecting another mode while one runs: DELETE first (idle confirmed), then the new selection; Start is still needed', async () => {
  const p = page({ polls: [done(ACTIVE(4)), done(IDLE)] });
  await p.controller.start();
  await p.controller.select(6);
  assert.deepEqual(p.writes().map(c => c.key), [PUT, DELETE]);
  assert.equal(p.state.robotMode, 6);
  assert.equal(p.state.controlRunning, false, 'selecting never starts');
  assert.deepEqual(p.controlCalls(), []);
});

test('mode switch with an uncertain DELETE keeps the old selection and does not resend', async () => {
  const p = page({ polls: [done(ACTIVE(4)), failed('stop_unconfirmed', 'outcome_unknown')] });
  await p.controller.start();
  await p.controller.select(6);
  assert.equal(p.state.robotMode, 4, 'the screen never hides a mode that may still run');
  assert.equal(p.errors.at(-1).code, 'V2_MODE_OUTCOME_UNKNOWN');
  assert.deepEqual(p.writes().map(c => c.key), [PUT, DELETE]);
  assert.deepEqual(p.controlCalls(), [], 'no V1 stop after the DELETE');
});

test('Stop Task (also the Control-page global Stop) and Reset stay V1 /control reset even in V2 mode', async () => {
  const p = page();
  await p.controller.stop();
  await p.controller.reset();
  assert.deepEqual(p.controlCalls(), ['reset', 'reset']);
  assert.equal(p.writes().length, 0, 'no PUT/DELETE');
});

test('demo mode ignores the V2 hooks', async () => {
  const p = page({ demo: true });
  p.state.robot = { id: 'R1' };
  await p.controller.start();
  await p.controller.select(6);
  assert.equal(p.calls.length, 0);
  assert.equal(p.state.robotMode, 6);
});

test('app.js wires exactly one start and one stop hook; the controller imports nothing V2', () => {
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.equal([...app.matchAll(/\bv2\.startModeSession\(/g)].length, 1);
  assert.equal([...app.matchAll(/\bv2\.stopModeSession\(/g)].length, 1);
  assert.match(app, /startSession: \(\{ mode, method, v1Start \}\) => v2\.startModeSession\(\{ robotId: state\.robot\?\.id, mode, method, v1Start \}\)/);
  assert.match(app, /stopSession: \(\{ v1Stop \}\) => v2\.stopModeSession\(\{ robotId: state\.robot\?\.id, v1Stop \}\)/);
  const controller = readFileSync(new URL('../public/controls/mode-controller.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(controller, /v2\/|createV2|\/api\/v2/);
});
