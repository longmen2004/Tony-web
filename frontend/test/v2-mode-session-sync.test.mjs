// Phase 5 step 4 (frontend): the Control page reads the Pi's authoritative mode
// lifecycle through API V2 GET /mode-session (read-only), and an uncertain mode
// Start (PUT) or mode-switch stop (DELETE) is checked by ONE safe GET readback.
// The write is never resent and never followed by V1.
// Uses the real V2 HTTP client, bridge and mode controller with a recording fake
// fetch. No request leaves the test process.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createV2Host } from '../public/v2/host.mjs';
import { createV2Bridge, modeSessionIsActive, modeSessionIsIdle } from '../public/v2/bridge.mjs';
import { createModeController } from '../public/controls/mode-controller.mjs';
import { manualPC } from '../public/controls/modes.mjs';
import { control } from '../public/pages/control.mjs';

const TOKEN = 'phase-five-mode-sync-token-32-chars-x';
const ORIGIN = 'http://gateway.test';
const CID = '1c2d3e4f-1111-4222-8333-944455556666';
const PATH = '/api/v2/robots/R1/mode-session';
const CMD_PATH = `/api/v2/robots/R1/commands/${CID}`;
const PUT = 'PUT ' + PATH, DELETE = 'DELETE ' + PATH, READ = 'GET ' + PATH, POLL = 'GET ' + CMD_PATH;
const json = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
const problem = (status, code, outcome = 'not_executed') => json(status, { type: 'urn:rcsa:problem:' + code, title: `Problem ${code}`, status, code, outcome });
const ACTIVE = mode => ({ loaded_mode_id: mode, running: true, phase: 'active', last_error: null, revision: 4, updated_at: 101 });
const IDLE = { loaded_mode_id: null, running: false, phase: 'idle', last_error: null, revision: 8, updated_at: 102 };
const session = body => json(200, { data: body });
const command = (state, extra = {}) => ({
  id: CID, robot_id: 'R1', kind: 'mode_session_start', state,
  outcome: state === 'succeeded' ? 'executed' : state === 'outcome_unknown' ? 'unknown' : 'not_executed',
  created_at: '2026-11-13T08:00:00.000Z', updated_at: '2026-11-13T08:00:01.000Z', ...extra
});
const accepted = () => json(202, { data: command('accepted') }, { Location: CMD_PATH });
const done = result => json(200, { data: command('succeeded', { result }) });
const failed = (code, state = 'failed') => json(200, { data: command(state, { problem: { code, title: `Problem ${code}` } }) });
const lost = () => { throw new TypeError('socket hang up'); };

// reads: successive GET /mode-session replies (the last one repeats);
// polls: successive GET /commands/{id} replies (the last one repeats).
function setup({ flag = 'v2', routes = {}, reads = [session(IDLE)], polls = [done(ACTIVE(4))] } = {}) {
  const host = createV2Host();
  if (flag === 'v2') host.configure({ flag, credentialProvider: () => TOKEN });
  const calls = [];
  let read = 0, poll = 0;
  const next = (list, index) => { const reply = list[Math.min(index, list.length - 1)]; return typeof reply === 'function' ? reply() : reply.clone(); };
  const table = {
    [PUT]: () => accepted(),
    [DELETE]: () => accepted(),
    [READ]: () => next(reads, read++),
    [POLL]: () => next(polls, poll++),
    ...routes
  };
  const fetch = async (url, init) => {
    const key = `${init.method} ${new URL(url).pathname}`;
    calls.push(key);
    const handler = table[key];
    return handler ? handler(init) : problem(404, 'not_found');
  };
  let keySeq = 0;
  const bridge = createV2Bridge({
    host, fetch, origin: ORIGIN, v1ListRobots: async () => [],
    randomUUID: () => `mode-sync-key-${String(++keySeq).padStart(8, '0')}`,
    setTimer: fn => { setImmediate(fn); return 1; }, clearTimer: () => {}
  });
  const v1 = [];
  return {
    bridge, calls, v1,
    start: (args = {}) => bridge.startModeSession({ robotId: 'R1', mode: 4, method: 'pc', v1Start: async () => { v1.push('start'); return {}; }, ...args }),
    stop: () => bridge.stopModeSession({ robotId: 'R1', v1Stop: async () => { v1.push('stop'); return {}; } }),
    writes: () => calls.filter(key => key === PUT || key === DELETE),
    reads: () => calls.filter(key => key === READ)
  };
}

// The real mode controller wired to the real bridge, as app.js wires it.
function page({ demo = false, local = {}, ...options } = {}) {
  const t = setup(options);
  const api = [], errors = [], invalidated = [];
  let heartbeat = false;
  const state = { demo, robot: { id: 'R1', ip: '192.168.0.205' }, page: 'control', robotMode: 1, controlMethod: 'pc',
    controlRunning: false, modeOwned: false, modeInputUnknown: false, busy: false, revision: 0,
    recovery: { enabled: true }, programStatus: null, catalog: [], positions: [], ...local };
  async function runWrite(label, task, { stop = false } = {}) {
    if (state.busy && !stop) return;
    const revision = ++state.revision; state.busy = true;
    const guard = () => { if (revision !== state.revision) throw new Error('cancelled'); };
    try { await task(guard); guard(); } catch (error) { errors.push(error); }
    finally { if (revision === state.revision) state.busy = false; }
  }
  let readSessionCalls = 0;
  const controller = createModeController({
    state, runWrite, render: () => {}, toast: () => {}, openEditor: () => {}, closeEditor: () => {},
    command: async () => ({}), releaseBody: () => {}, stopHead: () => {}, centerHead: async () => {},
    startHeartbeat: () => { heartbeat = true; }, stopHeartbeat: () => { heartbeat = false; },
    invalidateSelection: () => invalidated.push('selection'), invalidateLine: () => invalidated.push('line'),
    api: async (url, options) => { api.push(JSON.parse(options?.body || '{}').action || url); return { autoStandUp: true }; },
    startSession: ({ mode, method, v1Start }) => t.bridge.startModeSession({ robotId: state.robot.id, mode, method, v1Start }),
    stopSession: ({ v1Stop }) => t.bridge.stopModeSession({ robotId: state.robot.id, v1Stop }),
    readSession: () => { readSessionCalls++; return t.bridge.readModeSession({ robotId: state.robot.id }); }
  });
  const controlCalls = () => api.filter(a => typeof a === 'string' && !a.startsWith('/'));
  return { ...t, state, controller, errors, invalidated, controlCalls, heartbeat: () => heartbeat, readSessionCalls: () => readSessionCalls };
}

// ---------- Bridge read ----------

test('readModeSession: V1 flag sends nothing; V2 returns the sanitized session; a failed read is "not known", never V1', async () => {
  const off = setup({ flag: 'v1' });
  assert.deepEqual(await off.bridge.readModeSession({ robotId: 'R1' }), { session: null, source: 'v1' });
  assert.deepEqual(await off.bridge.readModeSession({ robotId: 'bad id/..' }), { session: null, source: 'v1' });
  assert.equal(off.calls.length, 0);

  const on = setup({ reads: [session({ ...ACTIVE(3), extra: 'x' })] });
  assert.deepEqual(await on.bridge.readModeSession({ robotId: 'R1' }), { session: { loaded_mode_id: 3, running: true, phase: 'active', last_error: null }, source: 'v2' });
  assert.deepEqual(on.calls, [READ]);

  for (const reply of [lost, () => problem(503, 'service_unavailable'), () => json(200, { data: { phase: 'active' } })]) {
    const t = setup({ reads: [reply] });
    assert.deepEqual(await t.bridge.readModeSession({ robotId: 'R1' }), { session: null, source: 'v2' });
    assert.deepEqual(t.calls, [READ], 'one GET, no retry, no write');
  }
});

test('exact-state helpers: only active+running+mode or idle+not running+no mode count', () => {
  assert.ok(modeSessionIsActive(ACTIVE(4), 4));
  assert.ok(!modeSessionIsActive(ACTIVE(4), 5));
  assert.ok(!modeSessionIsActive({ loaded_mode_id: 4, running: false, phase: 'active' }, 4));
  assert.ok(!modeSessionIsActive({ loaded_mode_id: 4, running: true, phase: 'starting' }, 4));
  assert.ok(modeSessionIsIdle(IDLE));
  assert.ok(!modeSessionIsIdle({ loaded_mode_id: 4, running: false, phase: 'ready' }));
  assert.ok(!modeSessionIsIdle({ loaded_mode_id: null, running: false, phase: 'stopping' }));
  assert.ok(!modeSessionIsIdle(null));
});

// ---------- Initial synchronization ----------

test('initial sync, robot active: the page shows that mode running; no write, no heartbeat ownership', async () => {
  const p = page({ reads: [session(ACTIVE(4))] });
  assert.equal(await p.controller.sync(), true);
  assert.equal(p.state.robotMode, 4);
  assert.equal(p.state.controlRunning, true);
  assert.equal(p.state.modeOwned, false, 'the page did not start it, so it does not send heartbeats for it');
  assert.equal(p.state.modeInputUnknown, false, 'Modes 2-18 have no input method');
  assert.equal(p.heartbeat(), false);
  assert.deepEqual(p.calls, [READ]);
  assert.deepEqual(p.controlCalls(), []);
});

test('initial sync, robot idle: a page that shows nothing running is left unchanged', async () => {
  const p = page({ reads: [session(IDLE)], local: { robotMode: 6 } });
  assert.equal(await p.controller.sync(), false);
  assert.equal(p.state.robotMode, 6, 'the selection is kept');
  assert.equal(p.state.controlRunning, false);
  assert.deepEqual(p.calls, [READ]);
});

test('active Mode 1 with an unknown input method: controls off, a clear notice, and choosing a method stops first', async () => {
  const p = page({ reads: [session(ACTIVE(1))], polls: [done(IDLE)], local: { robotMode: 3 } });
  assert.equal(await p.controller.sync(), true);
  assert.equal(p.state.robotMode, 1);
  assert.equal(p.state.controlRunning, true);
  assert.equal(p.state.modeInputUnknown, true);
  assert.equal(p.state.controlMethod, 'pc', 'the method is not invented (left as it was)');
  assert.equal(manualPC(p.state), false, 'keyboard / head / body controls are off');
  const html = control({ ...p.state, robot: { ...p.state.robot, status: 'online' }, hardware: { head_centers: { servo1: 1500, servo2: 1500 } } });
  assert.match(html, /id="mode-input-unknown"/);
  assert.match(html, /does not know whether it uses Manual PC or Gamepad/);
  assert.match(html, /Input method unknown/);
  assert.doesNotMatch(html, /data-control-method="(pc|gamepad)" aria-pressed="true"/, 'neither tab is shown as selected');
  assert.match(html, /data-op="mode-start"[^>]*disabled/, 'Start stays off while it runs');
  assert.match(html, /data-op="head-center"[^>]*disabled/, 'head center disabled');
  assert.match(html, /data-op="run-keybind"[^>]*disabled/, 'custom action shortcuts disabled');

  // Choosing Manual PC follows the existing rule: stop the running mode first.
  await p.controller.select(1, 'pc');
  assert.deepEqual(p.writes(), [DELETE]);
  assert.equal(p.state.controlRunning, false);
  assert.equal(p.state.modeInputUnknown, false);
  assert.equal(p.state.controlMethod, 'pc');
  assert.deepEqual(p.controlCalls(), []);
});

test('Mode 1 started by this page keeps its known input method after an active sync', async () => {
  const p = page({ polls: [done(ACTIVE(1))], reads: [session(ACTIVE(1))], local: { robotMode: 1, controlMethod: 'gamepad' } });
  await p.controller.start();
  assert.equal(p.state.controlRunning, true);
  assert.equal(await p.controller.sync(), false, 'nothing new');
  assert.equal(p.state.controlMethod, 'gamepad');
  assert.equal(p.state.modeInputUnknown, false);
  assert.equal(p.state.modeOwned, true);
  assert.equal(p.heartbeat(), true, 'the page still owns the run it started');
  assert.deepEqual(p.writes(), [PUT]);
});

test('a different mode reported active replaces the local one; heartbeat ownership is dropped, nothing is sent', async () => {
  const p = page({ reads: [session(ACTIVE(5))], local: { robotMode: 4, controlRunning: true, modeOwned: true } });
  assert.equal(await p.controller.sync(), true);
  assert.equal(p.state.robotMode, 5);
  assert.equal(p.state.controlRunning, true);
  assert.equal(p.state.modeOwned, false);
  assert.ok(p.invalidated.includes('selection') && p.invalidated.includes('line'));
  assert.deepEqual(p.calls, [READ]);
});

test('stale local running is cleared by an authoritative idle without sending Stop', async () => {
  const p = page({ reads: [session(IDLE)], local: { robotMode: 1, controlMethod: 'pc', controlRunning: true, modeOwned: true } });
  assert.equal(await p.controller.sync(), true);
  assert.equal(p.state.controlRunning, false);
  assert.equal(p.state.modeOwned, false);
  assert.equal(p.heartbeat(), false);
  assert.equal(p.state.robotMode, 1, 'the selection itself is kept');
  assert.deepEqual(p.calls, [READ], 'no DELETE');
  assert.deepEqual(p.controlCalls(), [], 'no V1 stop / reset');
});

test('transitional or inexact phases, a failed read, or an unreadable answer leave the page unchanged', async () => {
  const transitional = [
    { loaded_mode_id: 4, running: false, phase: 'loading' }, { loaded_mode_id: 4, running: false, phase: 'ready' },
    { loaded_mode_id: 4, running: true, phase: 'starting' }, { loaded_mode_id: 4, running: true, phase: 'stopping' },
    { loaded_mode_id: 4, running: false, phase: 'failed', last_error: 'x' }, { loaded_mode_id: 4, running: false, phase: 'active' }
  ].map(body => () => session(body));
  for (const reply of [...transitional, lost, () => problem(502, 'robot_unreachable'), () => json(200, { data: { phase: 'idle' } })]) {
    for (const local of [{ controlRunning: true, modeOwned: true, robotMode: 2 }, { controlRunning: false, robotMode: 2 }]) {
      const p = page({ reads: [reply], local });
      assert.equal(await p.controller.sync(), false);
      assert.equal(p.state.controlRunning, local.controlRunning);
      assert.equal(p.state.robotMode, 2);
      assert.deepEqual(p.calls, [READ]);
    }
  }
});

test('an answer that arrives after a write, a robot change or demo started is ignored', async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const p = page({ reads: [async () => { await gate; return session(ACTIVE(7)); }] });
  const pending = p.controller.sync();
  await new Promise(resolve => setImmediate(resolve));
  p.state.revision++; // a Start / Stop / switch happened meanwhile
  release();
  assert.equal(await pending, false);
  assert.equal(p.state.controlRunning, false);
  assert.equal(p.state.robotMode, 1);
});

test('no sync while a request is busy or a mode switch is waiting', async () => {
  const p = page({ reads: [session(ACTIVE(4))], local: { busy: true } });
  assert.equal(await p.controller.sync(), false);
  assert.equal(p.calls.length, 0);
});

// ---------- Uncertain writes reconciled by one GET ----------

test('uncertain PUT resolved by a matching GET: Start succeeds once, no resend, no V1', async () => {
  const cases = [
    ['lost PUT reply', { routes: { [PUT]: lost } }],
    ['5xx on PUT', { routes: { [PUT]: () => problem(502, 'robot_unreachable', 'unknown') } }],
    ['terminal outcome_unknown', { polls: [failed('stop_unconfirmed', 'outcome_unknown')] }],
    ['command vanished', { polls: [problem(404, 'command_not_found')] }],
    ['succeeded, result not matching', { polls: [done({ loaded_mode_id: 4, running: false, phase: 'starting' })] }]
  ];
  for (const [name, options] of cases) {
    const t = setup({ ...options, reads: [session(ACTIVE(4))] });
    const result = await t.start();
    assert.equal(result.source, 'v2', name);
    assert.equal(result.reconciled, true, name);
    assert.deepEqual(result.data, { loaded_mode_id: 4, running: true, phase: 'active', last_error: null }, name);
    assert.deepEqual(t.writes(), [PUT], `${name}: exactly one write`);
    assert.equal(t.reads().length, 1, `${name}: exactly one readback`);
    assert.deepEqual(t.v1, [], `${name}: no V1`);
  }
  // The page then shows the mode running, as for a confirmed Start.
  const p = page({ routes: { [PUT]: lost }, reads: [session(ACTIVE(4))], local: { robotMode: 4 } });
  await p.controller.start();
  assert.equal(p.errors.length, 0);
  assert.equal(p.state.controlRunning, true);
  assert.equal(p.heartbeat(), true);
  assert.deepEqual(p.writes(), [PUT]);
  assert.deepEqual(p.controlCalls(), []);
});

test('uncertain DELETE resolved by an idle GET: the mode switch completes, no resend, no V1', async () => {
  const t = setup({ routes: { [DELETE]: () => problem(504, 'robot_timeout', 'unknown') }, reads: [session(IDLE)] });
  const result = await t.stop();
  assert.equal(result.reconciled, true);
  assert.deepEqual(t.writes(), [DELETE]);
  assert.equal(t.reads().length, 1);
  assert.deepEqual(t.v1, []);

  const p = page({ polls: [done(ACTIVE(4)), failed('stop_unconfirmed', 'outcome_unknown')], reads: [session(IDLE)], local: { robotMode: 4 } });
  await p.controller.start();
  await p.controller.select(6);
  assert.equal(p.errors.length, 0);
  assert.equal(p.state.robotMode, 6);
  assert.equal(p.state.controlRunning, false);
  assert.deepEqual(p.writes(), [PUT, DELETE]);
  assert.deepEqual(p.controlCalls(), []);
});

test('a mismatched or failed readback keeps the outcome unknown; nothing is resent or sent through V1', async () => {
  const startCases = [
    ['other mode active', session(ACTIVE(5)), 'mismatch'],
    ['still starting', session({ loaded_mode_id: 4, running: true, phase: 'starting' }), 'mismatch'],
    ['idle', session(IDLE), 'mismatch'],
    ['read failed', lost, 'unavailable'],
    ['read 5xx', () => problem(503, 'service_unavailable'), 'unavailable'],
    ['read unreadable', () => json(200, { data: { phase: 'active' } }), 'unavailable']
  ];
  for (const [name, reply, readback] of startCases) {
    const t = setup({ routes: { [PUT]: lost }, reads: [reply] });
    await assert.rejects(t.start(), e => e.code === 'V2_MODE_OUTCOME_UNKNOWN' && e.details.outcomeUnknown === true
      && e.details.readback === readback && /may be running/.test(e.message) && /not sent again/.test(e.message), name);
    assert.deepEqual(t.writes(), [PUT], name);
    assert.equal(t.reads().length, 1, name);
    assert.deepEqual(t.v1, [], name);
  }
  for (const [name, reply] of [['still active', session(ACTIVE(4))], ['ready, mode still loaded', session({ loaded_mode_id: 4, running: false, phase: 'ready' })], ['read failed', lost]]) {
    const t = setup({ polls: [failed('stop_unconfirmed', 'outcome_unknown')], reads: [reply] });
    await assert.rejects(t.stop(), e => e.code === 'V2_MODE_OUTCOME_UNKNOWN' && /may still be running/.test(e.message), name);
    assert.deepEqual(t.writes(), [DELETE], name);
    assert.equal(t.reads().length, 1, name);
    assert.deepEqual(t.v1, [], name);
  }
  // The page keeps showing what it showed: an uncertain Start is not "running",
  // an uncertain switch keeps the old selection.
  const start = page({ routes: { [PUT]: lost }, reads: [session(ACTIVE(5))], local: { robotMode: 4 } });
  await start.controller.start();
  assert.equal(start.state.controlRunning, false);
  assert.equal(start.errors[0].code, 'V2_MODE_OUTCOME_UNKNOWN');
  const sw = page({ polls: [done(ACTIVE(4)), failed('stop_unconfirmed', 'outcome_unknown')], reads: [session(ACTIVE(4))], local: { robotMode: 4 } });
  await sw.controller.start();
  await sw.controller.select(6);
  assert.equal(sw.state.robotMode, 4);
  assert.deepEqual(sw.writes(), [PUT, DELETE]);
  assert.deepEqual(sw.controlCalls(), []);
});

test('certain refusals and successes need no readback', async () => {
  const refused = setup({ polls: [failed('robot_busy')] });
  await assert.rejects(refused.start(), e => e.code === 'V2_MODE_REFUSED');
  const conflict = setup({ routes: { [PUT]: () => problem(409, 'idempotency_conflict') } });
  await assert.rejects(conflict.start(), e => e.code === 'V2_MODE_REFUSED');
  const ok = setup({ polls: [done(ACTIVE(4))] });
  assert.equal((await ok.start()).reconciled, undefined);
  for (const t of [refused, conflict, ok]) assert.equal(t.reads().length, 0);
});

test('a session refused while polling switches to V1 for later requests, with no readback and no V1 request now', async () => {
  const t = setup({ polls: [problem(401, 'authentication_required')], reads: [session(ACTIVE(4))] });
  await assert.rejects(t.start(), e => e.code === 'V2_MODE_OUTCOME_UNKNOWN' && e.details.readback === 'unavailable');
  assert.equal(t.reads().length, 0);
  assert.deepEqual(t.v1, []);
});

// ---------- V1 and demo unchanged ----------

test('V1 (default): sync reads nothing and changes nothing; Start/switch use V1 /control as before', async () => {
  const p = page({ flag: 'v1', local: { robotMode: 4, controlRunning: true, modeOwned: true } });
  assert.equal(await p.controller.sync(), false);
  assert.equal(p.state.controlRunning, true, 'V1 has no authoritative read; nothing is guessed');
  assert.equal(p.calls.length, 0);
  await p.controller.select(5);
  assert.deepEqual(p.controlCalls(), ['stop']);
  assert.equal(p.calls.length, 0);
});

test('demo mode never reads the V2 mode session', async () => {
  const p = page({ demo: true, reads: [session(ACTIVE(4))] });
  assert.equal(await p.controller.sync(), false);
  assert.equal(p.readSessionCalls(), 0);
  assert.equal(p.calls.length, 0);
  assert.equal(p.state.controlRunning, false);
});

test('a controller without the readSession hook (tests, older wiring) does nothing on sync', async () => {
  const state = { demo: false, robot: { id: 'R1' }, busy: false, revision: 0, controlRunning: true, robotMode: 2 };
  const controller = createModeController({ state, runWrite: async () => {}, render: () => {}, toast: () => {}, openEditor: () => {},
    command: async () => ({}), releaseBody: () => {}, stopHead: () => {}, centerHead: async () => {}, startHeartbeat: () => {}, stopHeartbeat: () => {} });
  assert.equal(await controller.sync(), false);
  assert.equal(state.controlRunning, true);
});

test('app.js wires one read-only readSession hook and syncs only on robot select, opening Control and Refresh', () => {
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.equal([...app.matchAll(/\bv2\.readModeSession\(/g)].length, 1);
  assert.match(app, /readSession: \(\) => v2\.readModeSession\(\{ robotId: state\.robot\?\.id \}\)/);
  assert.equal([...app.matchAll(/\bsyncModeSession\(\)/g)].length, 3, 'definition + robot select + opening Control');
  assert.doesNotMatch(app, /setInterval\([^)]*syncModeSession/, 'no polling');
  const controller = readFileSync(new URL('../public/controls/mode-controller.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(controller, /v2\/|createV2|\/api\/v2/);
  assert.match(controller, /case 'program-status': try \{ await sync\(\);/);
});
