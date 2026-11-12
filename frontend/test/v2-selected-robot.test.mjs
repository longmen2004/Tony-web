// Phase 4 step 1: read-only Robot selector / Overview migration.
// The bridge's frozen selectedRobot() read model (presence + capabilities) and
// the pure selectedRobotUpdate() merge that app.js applies to the page state.
// Uses the real V2 HTTP client with a fake fetch, manual timers and a fake
// WebSocket. No request leaves the test process.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createV2Host } from '../public/v2/host.mjs';
import { createV2Bridge, selectedRobotUpdate, sanitizeCapabilities } from '../public/v2/bridge.mjs';

const TOKEN = 'phase-four-selected-robot-token-32-chars';
const ORIGIN = 'http://gateway.test';
const V1_ROBOTS = [{ id: 'R1', model: 'TonyPi', version: '1.0', ip: '10.0.0.5', ips: ['10.0.0.5'], online: true, status: 'online', conflictIds: [], apiHealth: null }];
const tick = () => new Promise(resolve => setImmediate(resolve));
const settle = async () => { for (let i = 0; i < 20; i++) await tick(); };
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const MODE_RUNNING = { loaded_mode_id: 3, running: true, phase: 'running', reason: 'gateway says so' };
const CAPS = { api_version: '2.0-compat-v1', servo_count: 18, board_channels: ['usb', 'uart', 'bogus'], modes: [{ id: 1, registered: true, web_ui: true, contract_tested: false, hardware_verified: true, recovery_supported: true, requires_camera: false, secret: TOKEN }], pose_designer: true, program_restart: false, system_reboot: 'yes', extra: TOKEN };
const robotState = (status = 'online', extra = {}) => ({ robot: { id: 'R1', status, ip: '10.0.0.7', model: 'TonyPi', version: '2.0', last_seen: '2026-11-12T00:00:00Z', ...extra }, observed_at: '2026-11-12T00:00:00Z', source: 'v1_compatibility', mode: MODE_RUNNING });

function setup({ flag = 'v2', auth = 'bearer', status = { value: 'online' }, routes = {}, ...extra } = {}) {
  const host = createV2Host();
  if (flag === 'v2') host.configure(auth === 'session' ? { flag, auth } : { flag, credentialProvider: () => TOKEN });
  const calls = [];
  const table = {
    'GET /api/v2/robots': () => json(200, { data: [{ id: 'R1', status: 'online', ip: '10.0.0.7', model: 'TonyPi', version: '2.0' }] }),
    'GET /api/v2/robots/R1/state': () => json(200, { data: robotState(status.value) }),
    'GET /api/v2/robots/R1/capabilities': () => json(200, { data: CAPS }),
    ...routes
  };
  const fetch = async (url, init) => {
    const path = new URL(url).pathname;
    calls.push(`${init.method} ${path}`);
    const handler = table[`${init.method} ${path}`];
    return handler ? handler() : json(404, { code: 'not_found', title: 'Not found' });
  };
  const pending = new Map();
  let next = 0;
  const timers = {
    setTimer: (fn, ms) => { pending.set(++next, { fn, ms }); return next; },
    clearTimer: id => { pending.delete(id); },
    get size() { return pending.size; },
    async fire() { const due = [...pending.entries()]; for (const [id, { fn }] of due) { pending.delete(id); fn(); } await settle(); }
  };
  const v1 = { lists: 0 };
  let changes = 0;
  const bridge = createV2Bridge({
    host, fetch, origin: ORIGIN,
    v1ListRobots: async () => { v1.lists++; return V1_ROBOTS; },
    setTimer: timers.setTimer, clearTimer: timers.clearTimer,
    onChange: () => { changes++; },
    ...extra
  });
  return { host, bridge, calls, timers, v1, status, get changes() { return changes; } };
}

function fakeSockets() {
  const instances = [];
  class FakeWebSocket {
    constructor(url) { this.url = url; this.sent = []; instances.push(this); }
    send(data) { this.sent.push(data); }
    close() { this.closed = true; }
    deliver(event) { this.onmessage?.({ data: JSON.stringify(event) }); }
    drop(code = 1006) { this.onclose?.({ code, reason: '' }); }
  }
  return { FakeWebSocket, instances, get last() { return instances.at(-1); } };
}
const envelope = (type, sequence, data) => ({ specversion: '1.0', id: `00000000-0000-4000-8000-${String(sequence).padStart(12, '0')}`, type, source: '/api/v2/robots/R1', time: '2026-11-12T00:00:00Z', robot_id: 'R1', sequence, data });
const snapshotEvent = (sequence, status = 'online') => envelope('robot.state.snapshot', sequence, { latest_sequence: sequence, state: robotState(status) });
const presenceEvent = (sequence, status, extra = {}) => envelope('robot.presence.changed', sequence, { robot: { id: 'R1', status, model: 'TonyPi', ...extra } });

// The page fields the merge may read, as app.js holds them after GetHardwareConfig.
const HARDWARE = Object.freeze({ servo_count: 16, head_centers: { servo1: 1500, servo2: 1500 }, hardware: { bus: { transport: 'usb_hid' } } });
const pageState = (extra = {}) => ({
  demo: false, robot: { ...V1_ROBOTS[0] }, robots: V1_ROBOTS.map(r => ({ ...r })), v2Capabilities: null,
  hardware: HARDWARE, robotMode: 2, modeOwned: true, controlMethod: 'pc', controlRunning: true, ...extra
});
// What app.js applyV2Presence does with an update.
function apply(page, view) {
  const update = selectedRobotUpdate(page, view);
  if (!update) return null;
  page.v2Capabilities = update.capabilities;
  if (update.presenceChanged) { page.robot = update.robot; page.robots = update.robots; }
  return update;
}
function isDeepFrozen(value) {
  if (!value || typeof value !== 'object') return true;
  return Object.isFrozen(value) && Object.values(value).every(isDeepFrozen);
}

// ---------- V1 default and rollback ----------

test('V1 default: no read model, no V2 request, the merge changes nothing', async () => {
  const t = setup({ flag: 'v1' });
  t.bridge.selectRobot('R1');
  await settle();
  assert.equal(t.bridge.selectedRobot(), null);
  assert.equal(t.calls.length, 0);
  assert.equal(t.timers.size, 0);
  const page = pageState();
  assert.equal(selectedRobotUpdate(page, t.bridge.selectedRobot()), null, 'V1 page state stays exactly as V1 left it');
});

test('V1 rollback: resetting the host drops the read model and the V2 capabilities, keeps the V1 robot', async () => {
  const t = setup();
  t.bridge.selectRobot('R1');
  await settle();
  const page = pageState();
  assert.ok(apply(page, t.bridge.selectedRobot()).presenceChanged);
  assert.equal(page.robot.ip, '10.0.0.7');
  const robotBefore = page.robot;
  t.host.reset();
  assert.equal(t.bridge.selectedRobot(), null);
  assert.equal(t.timers.size, 0, 'state polling stopped at once');
  const update = apply(page, t.bridge.selectedRobot());
  assert.deepEqual([update.presenceChanged, update.capabilitiesChanged, update.capabilities], [false, true, null]);
  assert.equal(page.robot, robotBefore, 'the last known robot is not touched; the V1 registry read takes over');
  assert.equal(page.hardware, HARDWARE);
  const before = t.calls.length;
  assert.equal((await t.bridge.listRobots()).source, 'v1');
  assert.equal(t.calls.length, before, 'no V2 request after rollback');
});

test('a refused V2 session (403 on state) falls back to V1 and the read model disappears', async () => {
  const t = setup({ routes: { 'GET /api/v2/robots/R1/state': () => json(403, { code: 'forbidden', title: 'no' }) } });
  t.bridge.selectRobot('R1');
  await settle();
  assert.equal(t.bridge.status().mode, 'v1_fallback');
  assert.equal(t.bridge.selectedRobot(), null);
});

// ---------- Snapshot first ----------

test('polled snapshot: presence and sanitized capabilities, frozen, stable identity, no extra updates', async () => {
  const t = setup();
  t.bridge.selectRobot('R1');
  assert.equal(t.bridge.selectedRobot().presence, null, 'nothing is reported before the first snapshot');
  await settle();
  const view = t.bridge.selectedRobot();
  assert.ok(isDeepFrozen(view));
  assert.deepEqual(Object.keys(view).sort(), ['capabilities', 'presence', 'robotId', 'source']);
  assert.equal(view.source, 'http_polling');
  assert.deepEqual({ ...view.presence, ips: [...view.presence.ips] }, { id: 'R1', status: 'online', online: true, ip: '10.0.0.7', ips: ['10.0.0.7'], model: 'TonyPi', version: '2.0', lastSeen: '2026-11-12T00:00:00Z' });
  assert.deepEqual(JSON.parse(JSON.stringify(view.capabilities)), {
    apiVersion: '2.0-compat-v1', servoCount: 18, boardChannels: ['usb', 'uart'],
    modes: [{ id: 1, registered: true, webUi: true, contractTested: false, hardwareVerified: true, recoverySupported: true, requiresCamera: false }],
    poseDesigner: true, programRestart: false, systemReboot: null
  });
  assert.ok(!JSON.stringify(view).includes(TOKEN), 'unknown fields are dropped');
  assert.equal(t.bridge.selectedRobot(), view, 'same object while nothing changed');

  const page = pageState();
  assert.ok(apply(page, view));
  assert.equal(page.v2Capabilities, view.capabilities);
  await t.timers.fire(); // next poll: same presence, new observation
  assert.equal(t.bridge.selectedRobot(), view, 'an identical poll yields the identical read model');
  assert.equal(selectedRobotUpdate(page, t.bridge.selectedRobot()), null, 'so the page does not re-render');
});

test('session WebSocket: events before the snapshot are ignored, then presence follows the stream', async () => {
  const sockets = fakeSockets();
  const t = setup({ auth: 'session', WebSocketImpl: sockets.FakeWebSocket, pageOrigin: ORIGIN });
  t.bridge.selectRobot('R1');
  await settle();
  const ws = sockets.last;
  assert.equal(ws.url, 'ws://gateway.test/api/v2/robots/R1/events');
  ws.deliver(presenceEvent(4, 'offline'));
  assert.equal(t.bridge.selectedRobot().presence, null, 'a presence event before the snapshot is not applied');

  ws.deliver(snapshotEvent(5, 'online'));
  const page = pageState();
  let view = t.bridge.selectedRobot();
  assert.equal(view.source, 'event_stream');
  assert.equal(view.presence.status, 'online');
  assert.equal(t.bridge.status().realtime, true);
  apply(page, view);
  assert.equal(page.robot.status, 'online');

  ws.deliver(presenceEvent(5, 'offline'));
  assert.equal(t.bridge.selectedRobot(), view, 'a duplicate sequence changes nothing');
  ws.deliver(presenceEvent(6, 'offline'));
  view = t.bridge.selectedRobot();
  assert.equal(view.presence.status, 'stale', 'V2 offline uses the V1 wording');
  const update = apply(page, view);
  assert.deepEqual([update.presenceChanged, update.statusChanged], [true, true]);
  assert.equal(page.robot.online, false);
  assert.equal(page.robots[0].status, 'stale', 'the robot list row follows at once');

  ws.drop();
  assert.equal(t.bridge.selectedRobot().presence, null, 'after a disconnect nothing is current until the next snapshot');
  assert.equal(selectedRobotUpdate(page, t.bridge.selectedRobot()), null, 'and the page keeps the last applied presence');
  assert.deepEqual(ws.sent, [], 'nothing is ever sent on the socket');
  t.bridge.dispose();
});

// ---------- Offline presence ----------

test('offline presence: robot and its list row become stale with no current address; other rows are kept', async () => {
  const t = setup({ status: { value: 'offline' } });
  t.bridge.selectRobot('R1');
  await settle();
  const other = { id: 'R2', model: 'TonyPi', status: 'online', online: true, ip: '10.0.0.9', ips: ['10.0.0.9'] };
  const page = pageState({ robots: [...V1_ROBOTS.map(r => ({ ...r })), other] });
  const update = apply(page, t.bridge.selectedRobot());
  assert.equal(update.statusChanged, true);
  assert.deepEqual([page.robot.status, page.robot.online, page.robot.ip, page.robot.ips], ['stale', false, '10.0.0.7', []]);
  assert.deepEqual(page.robot.conflictIds, [], 'V1-only fields are kept');
  assert.equal(page.robots[0].status, 'stale');
  assert.equal(page.robots[1], other);

  t.status.value = 'online';
  await t.timers.fire();
  apply(page, t.bridge.selectedRobot());
  assert.deepEqual([page.robot.status, page.robot.online], ['online', true], 'coming back online is reported as promptly');
  assert.equal(page.hardware, HARDWARE, 'V1 hardware is still there, so the page is active again');
});

test('presence for another robot, demo or no robot is ignored', async () => {
  const t = setup();
  t.bridge.selectRobot('R1');
  await settle();
  const view = t.bridge.selectedRobot();
  assert.equal(selectedRobotUpdate(pageState({ robot: { ...V1_ROBOTS[0], id: 'R2' } }), view), null);
  assert.equal(selectedRobotUpdate(pageState({ demo: true }), view), null);
  assert.equal(selectedRobotUpdate(pageState({ robot: null }), view), null);
});

// ---------- No mode / hardware overwrite ----------

test('V2 never overwrites page mode, ownership or the richer V1 GetHardwareConfig', async () => {
  const t = setup();
  t.bridge.selectRobot('R1');
  await settle();
  const view = t.bridge.selectedRobot();
  const text = JSON.stringify(view);
  for (const key of ['mode', 'loaded_mode_id', 'running', 'phase', 'hardware', 'head_centers']) assert.ok(!text.includes(`"${key}"`), `read model has no ${key}`);
  const page = pageState();
  const update = apply(page, view);
  assert.deepEqual(Object.keys(update).sort(), ['capabilities', 'capabilitiesChanged', 'presenceChanged', 'robot', 'robots', 'statusChanged']);
  assert.deepEqual([page.robotMode, page.modeOwned, page.controlMethod, page.controlRunning], [2, true, 'pc', true]);
  assert.equal(page.hardware, HARDWARE);
  assert.equal(page.hardware.servo_count, 16, 'V2 servo_count 18 stays in v2Capabilities only');
  assert.equal(page.v2Capabilities.servoCount, 18);
  assert.throws(() => { page.v2Capabilities.servoCount = 1; }, TypeError, 'capabilities are read-only');
  for (const key of ['mode', 'robotMode', 'modeOwned', 'hardware', 'capabilities']) assert.ok(!(key in page.robot), `robot has no ${key}`);
});

test('sanitizeCapabilities refuses anything without an api_version', () => {
  assert.equal(sanitizeCapabilities(null), null);
  assert.equal(sanitizeCapabilities({ modes: [] }), null);
  assert.deepEqual(sanitizeCapabilities({ api_version: 'x', modes: [{ id: -1 }, { id: 0 }, { id: 19 }, { id: 'a' }, null] }).modes, []);
});

test('app.js applies V2 presence coalesced, keeps capabilities apart and never sets mode or hardware from V2', () => {
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const body = app.slice(app.indexOf('function applyV2Presence'), app.indexOf('\n}', app.indexOf('function applyV2Presence')));
  assert.ok(body.length > 0);
  assert.match(body, /selectedRobotUpdate\(state, v2\.selectedRobot\(\)\)/);
  assert.match(body, /state\.v2Capabilities = update\.capabilities/);
  assert.doesNotMatch(body, /state\.(hardware|robotMode|modeOwned|controlMethod|controlRunning|programStatus)\s*=/);
  assert.match(app, /queueMicrotask\(\(\) => \{ v2PresenceQueued = false; applyV2Presence\(\); \}\)/, 'one apply per burst of bridge changes');
  assert.ok(!/state\.hardware\s*=[^;\n]*(v2|capabilit)/i.test(app), 'hardware is only ever set from V1 GetHardwareConfig or the demo');
});
