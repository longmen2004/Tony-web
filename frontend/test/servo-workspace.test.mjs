// Status -> Positions Servo Workspace: selection and pulse drafts, the V2 client
// request shapes, the bridge (one admitted command, reconciled by GET
// /commands/{id}, never retried, never V1) and the panel markup.
// Everything is simulated. No request leaves the test process.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createDemo } from '../public/demo.mjs';
import { createV2Host } from '../public/v2/host.mjs';
import { createV2Bridge } from '../public/v2/bridge.mjs';
import { createSessionController, memoryPreference } from '../public/v2/session-controller.mjs';
import {
  createServoWorkspace, freshWorkspace, toggleSelection, selectAll, clearSelection, pruneSelection,
  setField, setPerIdPulse, buildPulseRequest, perIdResults, perIdValue, ASSEMBLY_WARNING
} from '../public/controls/servo-workspace.mjs';
import { servoWorkspacePanel } from '../public/components/servo-workspace.mjs';
import { status } from '../public/pages/status.mjs';
import { freshServoStatus } from '../public/controls/servo-status.mjs';
const require = createRequire(import.meta.url);
const definitions = require('../../backend/src/domain/commands/index.cjs');
const catalog = Object.entries(definitions).map(([method, details]) => ({ method, ...details }));

const TOKEN = 'servo-workspace-frontend-token-32-chars-x';
const ORIGIN = 'http://gateway.test';
const CID = '0b9d7c1e-2222-4222-8333-944455556666';
const CMD_PATH = `/api/v2/robots/R1/commands/${CID}`;
const json = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
const problem = (status, code, outcome = 'not_executed', title = `Problem ${code}`) => json(status, { type: 'urn:rcsa:problem:' + code, title, status, code, outcome });
const command = (state, extra = {}) => ({
  id: CID, robot_id: 'R1', kind: 'servo_positions', state,
  outcome: state === 'succeeded' ? 'executed' : state === 'outcome_unknown' ? 'unknown' : 'not_executed',
  created_at: '2026-11-16T08:00:00.000Z', updated_at: '2026-11-16T08:00:01.000Z', ...extra
});

function setup({ flag = 'v2', routes = {}, polls } = {}) {
  const host = createV2Host();
  if (flag === 'v2') host.configure({ flag, credentialProvider: () => TOKEN });
  const calls = [];
  let poll = 0;
  const pollList = polls || [json(200, { data: command('succeeded', { result: { accepted: [{ id: 2, pulse: 450 }], sent_ids: [2], duration_ms: 800 } }) })];
  const accepted = () => json(202, { data: command('accepted') }, { Location: CMD_PATH });
  const table = {
    'PUT /api/v2/robots/R1/servos/positions': accepted,
    'PUT /api/v2/robots/R1/servos/torque': accepted,
    'POST /api/v2/robots/R1/servos/pose-moves': accepted,
    ['GET ' + CMD_PATH]: () => { const next = pollList[Math.min(poll++, pollList.length - 1)]; return next.clone(); },
    ...routes
  };
  const fetch = async (url, init) => {
    const path = new URL(url).pathname;
    calls.push({ key: `${init.method} ${path}`, init, body: init.body ? JSON.parse(init.body) : undefined, headers: new Headers(init.headers) });
    const handler = table[`${init.method} ${path}`];
    return handler ? handler(init) : problem(404, 'not_found');
  };
  let keySeq = 0;
  const bridge = createV2Bridge({
    host, fetch, origin: ORIGIN, v1ListRobots: async () => [],
    randomUUID: () => `servo-ws-key-${String(++keySeq).padStart(8, '0')}`,
    setTimer: fn => { setImmediate(fn); return 1; }, clearTimer: () => {}
  });
  return { bridge, calls, writes: () => calls.filter(c => !c.key.startsWith('GET ')) };
}

function pageState(extra = {}) {
  const demo = createDemo();
  return { demo: false, robot: { id: 'R1', status: 'online', ip: '192.168.0.205' }, hardware: demo.hardware, catalog, page: 'status', statusTab: 'joint-test',
    busy: false, servoStatus: freshServoStatus(), servoWorkspace: freshWorkspace(), servoWorkspaceV2: true, ...extra };
}

// ---------- Selection and drafts ----------

test('selection toggles one or several configured IDs and never IDs outside 1..servo_count', () => {
  const ws = freshWorkspace();
  toggleSelection(ws, 3, 16); toggleSelection(ws, 1, 16); toggleSelection(ws, 17, 16); toggleSelection(ws, 0, 16);
  assert.deepEqual(ws.selected, [1, 3]);
  toggleSelection(ws, 3, 16);
  assert.deepEqual(ws.selected, [1]);
  assert.equal(selectAll(ws, 16).length, 16);
  assert.deepEqual(pruneSelection(ws, 4), [1, 2, 3, 4]);
  assert.deepEqual(clearSelection(ws), []);
});

test('one pulse for all selected IDs, or a pulse per ID starting from the measured position', () => {
  const ws = freshWorkspace();
  ws.selected = [2, 5];
  setField(ws, 'pulse', '450'); setField(ws, 'durationMs', '800');
  assert.deepEqual(buildPulseRequest(ws, 16), { changes: [{ id: 2, pulse: 450 }, { id: 5, pulse: 450 }], durationMs: 800 });
  setField(ws, 'mode', 'per-id');
  const measured = { 2: { state: 'ok', position: 612 }, 5: { state: 'no_response', position: null } };
  assert.equal(perIdValue(ws, 2, measured), 612);
  assert.equal(perIdValue(ws, 5, measured), 500);
  setPerIdPulse(ws, 5, '700');
  assert.deepEqual(buildPulseRequest(ws, 16, measured).changes, [{ id: 2, pulse: 612 }, { id: 5, pulse: 700 }]);
});

test('invalid drafts are refused with a readable reason before anything is sent', () => {
  const ws = freshWorkspace();
  assert.throws(() => buildPulseRequest(ws, 16), /Select at least one servo ID/);
  ws.selected = [1];
  for (const [field, value, pattern] of [['pulse', '1001', /Pulse for ID 1/], ['pulse', '12.5', /Pulse for ID 1/], ['pulse', '', /Pulse for ID 1/]]) {
    const draft = { ...ws }; setField(draft, field, value);
    assert.throws(() => buildPulseRequest(draft, 16), pattern);
  }
  for (const value of ['19', '30001', '']) {
    const draft = { ...ws }; setField(draft, 'durationMs', value);
    assert.throws(() => buildPulseRequest(draft, 16), /duration must be a whole number from 20 to 30000/);
  }
});

test('per-ID results distinguish sent, released and not sent IDs', () => {
  assert.deepEqual(perIdResults('pulses', [1, 2], { accepted: [{ id: 1, pulse: 450 }], sent_ids: [1] }, { 1: 450, 2: 550 }),
    { 1: { state: 'sent', pulse: 450 }, 2: { state: 'not_sent' } });
  assert.deepEqual(perIdResults('torque', [3, 4], { sent_ids: [3, 4], acknowledged: false }), { 3: { state: 'released' }, 4: { state: 'released' } });
  assert.deepEqual(perIdResults('assembly', [1, 2], { body_targets: [{ id: 1, pulse: 500 }, { id: 2, pulse: 500 }] }),
    { 1: { state: 'sent', pulse: 500 }, 2: { state: 'sent', pulse: 500 } });
});

// ---------- Controller: confirmations and states ----------

function controller({ answer = true, send } = {}) {
  const state = pageState();
  const sent = [], asked = [];
  const workspace = createServoWorkspace({
    state,
    send: async request => { sent.push(request); return send ? send(request) : { result: { sent_ids: request.ids || request.changes?.map(c => c.id) || [], accepted: request.changes || [], duration_ms: request.durationMs } }; },
    confirm: async question => { asked.push(question); return answer; }
  });
  return { state, workspace, sent, asked };
}

test('Move selected sends ONE pulses request for every selected ID and records per-ID success', async () => {
  const t = controller();
  t.workspace.toggle(1); t.workspace.toggle(2);
  setField(t.state.servoWorkspace, 'pulse', '450'); setField(t.state.servoWorkspace, 'durationMs', '1000');
  assert.equal(await t.workspace.applyPulses(), true);
  assert.deepEqual(t.sent, [{ action: 'pulses', changes: [{ id: 1, pulse: 450 }, { id: 2, pulse: 450 }], durationMs: 1000 }]);
  assert.equal(t.state.servoWorkspace.phase, 'done');
  assert.equal(t.state.servoWorkspace.results[2].state, 'sent');
  assert.match(t.state.servoWorkspace.message, /2 of 2 servo/);
});

test('torque release, reset and assembly need confirmation; cancelling sends nothing', async () => {
  const cancelled = controller({ answer: false });
  cancelled.workspace.toggle(4);
  assert.equal(await cancelled.workspace.releaseTorque(), false);
  assert.equal(await cancelled.workspace.resetPose(), false);
  assert.equal(await cancelled.workspace.assemblyPose(), false);
  assert.equal(cancelled.sent.length, 0);
  assert.equal(cancelled.asked.length, 3);
  assert.ok(cancelled.asked.every(question => question.checkbox), 'every confirmation has an explicit checkbox');
  const assembly = cancelled.asked[2];
  assert.match(assembly.body, /pulse 500/);
  assert.match(assembly.body, /raw 1500 us/);
  assert.match(assembly.body, /support/);
  assert.equal(assembly.body, ASSEMBLY_WARNING);

  const t = controller();
  t.workspace.toggle(4); t.workspace.toggle(5);
  assert.equal(await t.workspace.releaseTorque(), true);
  assert.equal(await t.workspace.resetPose(), true);
  assert.equal(await t.workspace.assemblyPose(), true);
  assert.deepEqual(t.sent, [{ action: 'torque', ids: [4, 5] }, { action: 'initial' }, { action: 'assembly', durationMs: 1500 }]);
});

test('a failed command shows the readable reason and per-ID outcome-unknown state', async () => {
  const t = controller({ send: async () => { throw Object.assign(new Error('x'), { details: { reason: 'Mode 1 is running', outcomeUnknown: true } }); } });
  t.workspace.toggle(3);
  await assert.rejects(t.workspace.applyPulses());
  assert.equal(t.state.servoWorkspace.phase, 'unknown');
  assert.equal(t.state.servoWorkspace.message, 'Mode 1 is running');
  assert.deepEqual(t.state.servoWorkspace.results, { 3: { state: 'unknown' } });
});

// ---------- Bridge + V2 client ----------

test('bridge sends exactly one PUT /servos/positions with an Idempotency-Key and waits for the command', async () => {
  const t = setup();
  const done = await t.bridge.servoWorkspace({ robotId: 'R1', action: 'pulses', changes: [{ id: 2, pulse: 450 }], durationMs: 800 });
  assert.deepEqual(done.result, { accepted: [{ id: 2, pulse: 450 }], sent_ids: [2], duration_ms: 800 });
  const [write] = t.writes();
  assert.equal(t.writes().length, 1);
  assert.equal(write.key, 'PUT /api/v2/robots/R1/servos/positions');
  assert.deepEqual(write.body, { duration_ms: 800, positions: { 2: 450 } });
  assert.match(write.headers.get('idempotency-key'), /^servo-ws-key-/);
});

test('bridge request shapes for torque release and the two poses', async () => {
  const t = setup({ polls: [json(200, { data: command('succeeded', { result: {} }) })] });
  await t.bridge.servoWorkspace({ robotId: 'R1', action: 'torque', ids: [1, 2] });
  await t.bridge.servoWorkspace({ robotId: 'R1', action: 'initial' });
  await t.bridge.servoWorkspace({ robotId: 'R1', action: 'assembly', durationMs: 2000 });
  assert.deepEqual(t.writes().map(c => [c.key, c.body]), [
    ['PUT /api/v2/robots/R1/servos/torque', { ids: [1, 2], enabled: false, physical_support_confirmed: true }],
    ['POST /api/v2/robots/R1/servos/pose-moves', { pose: 'initial', physical_support_confirmed: true }],
    ['POST /api/v2/robots/R1/servos/pose-moves', { pose: 'assembly', physical_support_confirmed: true, duration_ms: 2000 }]
  ]);
});

test('without API V2 nothing is sent (no V1 path for workspace writes)', async () => {
  const t = setup({ flag: 'v1' });
  await assert.rejects(t.bridge.servoWorkspace({ robotId: 'R1', action: 'initial' }), { code: 'V2_WORKSPACE_UNAVAILABLE' });
  assert.equal(t.calls.length, 0);
});

test('invalid input is refused before the request is built', async () => {
  const t = setup();
  await assert.rejects(t.bridge.servoWorkspace({ robotId: 'R1', action: 'pulses', changes: [{ id: 1, pulse: 1001 }], durationMs: 500 }), { code: 'V2_WORKSPACE_NOT_APPLIED' });
  await assert.rejects(t.bridge.servoWorkspace({ robotId: 'R1', action: 'pulses', changes: [{ id: 1, pulse: 500 }], durationMs: 10 }), { code: 'V2_WORKSPACE_NOT_APPLIED' });
  await assert.rejects(t.bridge.servoWorkspace({ robotId: 'R1', action: 'torque', ids: [1, 1] }), { code: 'V2_WORKSPACE_NOT_APPLIED' });
  assert.equal(t.calls.length, 0);
});

test('a gateway refusal is certain; a robot refusal keeps its reason and is never retried', async () => {
  const refused = setup({ routes: { 'PUT /api/v2/robots/R1/servos/positions': () => problem(409, 'motion_active', 'not_executed', 'Direct servo moves wait while the robot walks.') } });
  await assert.rejects(refused.bridge.servoWorkspace({ robotId: 'R1', action: 'pulses', changes: [{ id: 1, pulse: 500 }], durationMs: 500 }),
    error => error.code === 'V2_WORKSPACE_NOT_APPLIED' && /robot walks/.test(error.details.reason) && error.details.outcomeUnknown === false);

  const robot = setup({ polls: [json(200, { data: command('outcome_unknown', { problem: { code: 'robot_rejected', title: 'Mode 1 is running; stop it first' } }) })] });
  await assert.rejects(robot.bridge.servoWorkspace({ robotId: 'R1', action: 'initial' }),
    error => error.code === 'V2_WORKSPACE_OUTCOME_UNKNOWN' && /Mode 1 is running/.test(error.details.reason) && error.details.outcomeUnknown === true);
  assert.equal(robot.writes().length, 1);

  const lost = setup({ routes: { 'POST /api/v2/robots/R1/servos/pose-moves': () => problem(502, 'internal_error', 'unknown') } });
  await assert.rejects(lost.bridge.servoWorkspace({ robotId: 'R1', action: 'assembly' }), { code: 'V2_WORKSPACE_OUTCOME_UNKNOWN' });
  assert.equal(lost.writes().length, 1);
});

// ---------- Panel ----------

test('the Joint Test tab renders the shared Move joints table and Servo workspace with all controls', () => {
  const state = pageState();
  state.servoWorkspace.selected = [1, 9];
  const html = status(state);
  assert.match(html, /data-joint-move-table="diagnostics"/);
  assert.match(html, /Servo workspace/);
  for (const op of ['servo-ws-toggle', 'servo-ws-select-all', 'servo-ws-clear', 'servo-ws-apply', 'servo-ws-release', 'servo-ws-reset', 'servo-ws-assembly']) {
    assert.ok(html.includes(`data-op="${op}"`), op);
  }
  assert.match(html, /class="ws-id selected"[^>]*data-op="servo-ws-toggle" data-id="1"/);
  assert.doesNotMatch(html, /style=/, 'no inline styles (CSP)');
});

test('the workspace is disabled with a clear reason without V2, in demo mode, or while sending', () => {
  const noV2 = servoWorkspacePanel(pageState(), { ready: true, supported: true, v2: false });
  assert.match(noV2, /API V2 only/);
  assert.match(noV2, /data-op="servo-ws-reset" disabled/);
  const demo = status(pageState({ demo: true }));
  assert.match(demo, /not available in demo mode/);
  const sendingState = pageState();
  sendingState.servoWorkspace.phase = 'sending';
  assert.match(servoWorkspacePanel(sendingState, { ready: true, supported: true, v2: true }), /data-op="servo-ws-assembly" disabled/);
});

// ---------- Real default startup (no auto-session, no stored preference) ----------
// This is the page as `npm start` serves it with the default backend/.env: /api/health
// has no v2BrowserAutoSession, the session controller stays 'disabled', the host is
// V1, so app.js render() sets servoWorkspaceV2 = (v2.status().mode === 'v2') = false.
// Before the fix every ID button, diagram card and field was disabled and the only
// hint pointed at Settings → General, which no longer has the API V2 session panel.

const SESSION_CSRF = 'servo-workspace-session-csrf-token-0123456789';
function defaultStartup({ sessionsEnabled = true } = {}) {
  const calls = [];
  let signedIn = false;
  const fetch = async (url, init) => {
    const path = new URL(url).pathname;
    calls.push(`${init.method} ${path}`);
    if (!sessionsEnabled) return json(404, { error: { code: 'NOT_FOUND', message: 'Route not found' } }); // V2_ENABLED=false gateway
    if (path === '/api/v2/auth/session') return signedIn ? json(200, { data: { authenticated: true, csrf_token: SESSION_CSRF } }) : problem(401, 'unauthorized');
    if (path === '/api/v2/auth/login') { signedIn = true; return json(200, { data: { authenticated: true, csrf_token: SESSION_CSRF } }); }
    return problem(404, 'not_found');
  };
  const host = createV2Host();
  const bridge = createV2Bridge({ host, fetch, origin: ORIGIN, v1ListRobots: async () => [], setTimer: fn => { setImmediate(fn); return 1; }, clearTimer: () => {} });
  const session = createSessionController({ host, preference: memoryPreference(false), fetch, origin: ORIGIN });
  // Same derivation as app.js render() on the Status page.
  const page = extra => pageState({ servoWorkspaceV2: bridge.status().mode === 'v2', apiSession: session.view(), ...extra });
  return { calls, host, bridge, session, page };
}
const disabledOp = (html, op) => new RegExp(`data-op="${op}"[^>]*\\bdisabled\\b`).test(html);

test('default startup: Positions lets you select IDs (buttons and diagram) and offers sign-in instead of a dead end', async () => {
  const t = defaultStartup();
  await t.session.start({ autoSession: false });
  assert.equal(t.calls.length, 0, 'default startup sends nothing to API V2');
  assert.equal(t.bridge.status().mode, 'v1');
  const state = t.page();
  assert.equal(state.servoWorkspaceV2, false);

  const html = status(state);
  // Selection works without V2: nothing is sent by selecting.
  assert.match(html, /data-op="servo-ws-toggle" data-id="1"[^>]*>01</);
  assert.ok(!disabledOp(html, 'servo-ws-select-all'), 'Select all is enabled');
  assert.doesNotMatch(html, /class="ws-id[^"]*"[^>]*disabled/, 'ID buttons are enabled');
  assert.match(html, /data-joint-move-table="diagnostics"/, 'shared Move joints table rendered on Joint Test tab');
  assert.doesNotMatch(html, /data-ws-field="pulse"[^>]*disabled/);
  assert.doesNotMatch(html, /data-ws-field="durationMs"[^>]*disabled/);
  // Writes still need an API V2 session; the page shows how to get one right here.
  for (const op of ['servo-ws-apply', 'servo-ws-release', 'servo-ws-reset', 'servo-ws-assembly']) assert.ok(disabledOp(html, op), `${op} stays disabled without V2`);
  assert.doesNotMatch(html, /Settings → General/, 'no pointer to a panel that does not exist');
  assert.match(html, /id="settings-api-session"/);
  assert.match(html, /data-op="api-session-enable"/);

  // Select two IDs with a valid pulse/duration: Move selected still waits for V2.
  state.servoWorkspace.selected = [1, 2];
  assert.ok(disabledOp(status(state), 'servo-ws-apply'));

  // The user opens the controls and signs in on this page (existing session controller).
  await t.session.enable();
  const signedOut = status(t.page({ servoWorkspace: state.servoWorkspace }));
  assert.match(signedOut, /id="api-session-form"/, 'sign-in form is shown on Positions');
  await t.session.login('a-login-secret-typed-by-the-user');
  assert.equal(t.session.view().phase, 'signed_in');
  assert.equal(t.bridge.status().mode, 'v2');
  const signedIn = status(t.page({ servoWorkspace: state.servoWorkspace }));
  assert.ok(!disabledOp(signedIn, 'servo-ws-apply'), 'Move selected is enabled once signed in with IDs selected');
  assert.ok(!disabledOp(signedIn, 'servo-ws-assembly'));
  assert.doesNotMatch(signedIn, /id="settings-api-session"/, 'session panel hides once V2 is in use');
  assert.ok(t.calls.every(call => call.includes('/auth/')), 'no servo write was sent');
});

test('default startup on a gateway without API V2: the reason says how to enable it', async () => {
  const t = defaultStartup({ sessionsEnabled: false });
  await t.session.start({ autoSession: false });
  await t.session.enable();
  assert.equal(t.session.view().reason, 'sessions_unavailable');
  const html = status(t.page());
  assert.match(html, /Browser sessions are not enabled on this gateway/);
  assert.match(html, /V2_BROWSER_SESSIONS_ENABLED/);
  assert.ok(disabledOp(html, 'servo-ws-apply'));
});

test('per-ID inputs and results are rendered for the selected IDs', () => {
  const state = pageState();
  Object.assign(state.servoWorkspace, { selected: [2, 3], mode: 'per-id', phase: 'done', message: 'Pulse command sent.', results: { 2: { state: 'sent', pulse: 450 }, 3: { state: 'not_sent' } } });
  const html = servoWorkspacePanel(state, { ready: true, supported: true, v2: true });
  assert.match(html, /data-ws-pulse="2"/);
  assert.match(html, /data-ws-pulse="3"/);
  assert.match(html, /result-sent[\s\S]*target 450/);
  assert.match(html, /result-not_sent[\s\S]*Not sent/);
});
