// Status page: position polling, diagram/list states, Set ID gating and servo count.
// Everything is simulated. No request leaves the test process.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createDemo } from '../public/demo.mjs';
import { renderers } from '../public/views.mjs';
import { routeFromPath, pathFor, statusTabs, pages } from '../public/ui-core.mjs';
import { createServoStatusPoller, classifyError, configuredIds, freshServoStatus, idView } from '../public/controls/servo-status.mjs';
import { createServoSetup, freshSetup, checkBusId } from '../public/controls/servo-setup.mjs';
import { MAPPING_VERIFIED, JOINTS } from '../public/components/servo-diagram.mjs';
const require = createRequire(import.meta.url);
const definitions = require('../../backend/src/domain/commands/index.cjs');
const catalog = Object.entries(definitions).map(([method, details]) => ({ method, ...details }));

const tick = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };

function statusState(extra = {}) {
  const demo = createDemo();
  return { demo: false, robot: { id: 'R1', status: 'online', ip: '192.168.0.205' }, hardware: demo.hardware, catalog, page: 'status', statusTab: 'positions',
    epoch: 1, busy: false, servoStatus: freshServoStatus(), servoSetup: freshSetup(), ...extra };
}
// Manual timers so the test decides when the next poll happens.
function timers() {
  const queue = [];
  return { queue, schedule: (fn, ms) => { const item = { fn, ms }; queue.push(item); return item; }, unschedule: item => { const i = queue.indexOf(item); if (i >= 0) queue.splice(i, 1); },
    async runNext() { const item = queue.shift(); await item.fn(); await tick(); } };
}

// ---------- Navigation ----------

test('Status (Diagnostics) has two focused tabs: Positions and Joint Test; old set-id/servo-count routes redirect to Settings', () => {
  assert.ok(pages.some(page => page.id === 'status' && page.path === '/status'));
  assert.deepEqual(statusTabs.map(t => t.id), ['positions', 'joint-test']);
  assert.deepEqual(routeFromPath('/status'), { page: 'status', tab: 'positions' });
  assert.deepEqual(routeFromPath('/status/joint-test'), { page: 'status', tab: 'joint-test' });
  assert.deepEqual(routeFromPath('/status/set-id/'), { page: 'settings', tab: 'servo-setup' });
  assert.deepEqual(routeFromPath('/status/servo-count'), { page: 'settings', tab: 'board' });
  assert.equal(pathFor('status', 'joint-test'), '/status/joint-test');
  assert.equal(pathFor('status', 'nope'), '/status');
});

// ---------- Polling ----------

test('polling reads configured IDs one request at a time and stops when not wanted', async () => {
  const state = statusState();
  const clock = timers();
  const reads = [];
  let wanted = true, answer = deferred();
  const poller = createServoStatusPoller({ state, wanted: () => wanted, read: ids => { reads.push(ids); return answer.promise; }, schedule: clock.schedule, unschedule: clock.unschedule });
  poller.sync();
  assert.equal(clock.queue.length, 1);
  const running = clock.runNext();
  poller.sync(); poller.sync();                     // no second request while one is in flight
  assert.equal(clock.queue.length, 0);
  assert.equal(state.servoStatus.phase, 'loading');
  answer.resolve({ servos: [{ id: 1, state: 'ok', position: 500 }, { id: 2, state: 'no_response', position: null, error: 'timeout' }] });
  await running;
  assert.deepEqual(reads, [configuredIds(16)]);
  assert.equal(state.servoStatus.phase, 'ok');
  assert.equal(idView(state.servoStatus, 1).position, 500);
  assert.equal(idView(state.servoStatus, 2).state, 'no_response', 'one missing servo is per-ID, not a robot failure');
  assert.equal(clock.queue.length, 1, 'next read scheduled after the answer');
  wanted = false; poller.sync();
  assert.equal(clock.queue.length, 0, 'leaving the page / hiding it stops polling');
});

test('errors become distinct page states; unsupported and disconnected stop live polling', async () => {
  assert.equal(classifyError({ code: 'ROBOT_METHOD_MISSING' }), 'unsupported');
  assert.equal(classifyError({ code: 'GATEWAY_UNSUPPORTED' }), 'unsupported');
  assert.equal(classifyError({ code: 'ROBOT_REJECTED' }), 'rejected');
  assert.equal(classifyError({ code: 'ROBOT_TIMEOUT' }), 'no_response');
  assert.equal(classifyError({ name: 'TimeoutError' }), 'no_response');
  assert.equal(classifyError({ code: 'ROBOT_STALE' }), 'disconnected');
  assert.equal(classifyError({ code: 'ROBOT_BUSY' }), 'busy');
  for (const [code, phase, live] of [['ROBOT_METHOD_MISSING', 'unsupported', false], ['ROBOT_TIMEOUT', 'no_response', true], ['ROBOT_REJECTED', 'rejected', true], ['ROBOT_STALE', 'disconnected', false]]) {
    const state = statusState();
    const clock = timers();
    const poller = createServoStatusPoller({ state, wanted: () => true, read: async () => { throw Object.assign(new Error('x'), { code, details: { reason: 'why' } }); }, schedule: clock.schedule, unschedule: clock.unschedule });
    poller.sync(); await clock.runNext();
    assert.equal(state.servoStatus.phase, phase, code);
    assert.equal(state.servoStatus.live, live, code);
    assert.equal(clock.queue.length, live ? 1 : 0, code);
    if (code === 'ROBOT_REJECTED') assert.equal(clock.queue[0].ms, 5000, 'slower while the robot refuses');
    assert.equal(idView(state.servoStatus, 1).position, null, 'no stale or invented value after a failed read');
    const html = renderers.status(state);
    assert.ok(html.includes(`state-${phase === 'rejected' ? 'not_read' : phase}`), `${code} card state`);
  }
});

test('a reset (new robot or new count) ignores a late answer and reads the new ID list', async () => {
  const state = statusState();
  const clock = timers();
  const reads = [];
  const late = deferred();
  const poller = createServoStatusPoller({ state, wanted: () => true, read: ids => { reads.push(ids); return reads.length === 1 ? late.promise : Promise.resolve({ servos: ids.map(id => ({ id, state: 'ok', position: 1 })) }); }, schedule: clock.schedule, unschedule: clock.unschedule });
  poller.sync();
  const first = clock.runNext();
  state.hardware = { ...state.hardware, servo_count: 18 };
  poller.reset();
  late.resolve({ servos: [{ id: 1, state: 'ok', position: 999 }] });
  await first;
  assert.equal(state.servoStatus.readAt, null, 'late answer for the old list discarded');
  poller.sync(); await clock.runNext();
  assert.deepEqual(reads[1], configuredIds(18));
  assert.equal(Object.keys(state.servoStatus.byId).length, 18);
});

// ---------- Diagram and list ----------

test('Diagnostics Positions renders ID reference photo beside detailed read-only table without redundant toolbar buttons', () => {
  assert.equal(MAPPING_VERIFIED, true);
  assert.equal(Object.keys(JOINTS).length, 16);
  const state = statusState({ servoStatus: { ...freshServoStatus(), phase: 'ok', ids: configuredIds(20), readAt: 1,
    byId: Object.fromEntries(configuredIds(20).map(id => [id, id === 7 ? { id, state: 'no_response', position: null, error: 'timeout' } : { id, state: 'ok', position: 400 + id }])) } });
  state.hardware = { ...state.hardware, servo_count: 20 };
  const html = renderers.status(state);
  assert.ok(!/ style="/.test(html), 'strict CSP: no inline styles');
  assert.ok(html.includes('class="diag-ref-svg"') && html.includes('/imag/robot_front.jpg'), 'compact ID reference map rendered');
  assert.ok(!html.includes('data-op="servo-status-live"'), 'real-time Live readback toggle removed');
  assert.ok(html.includes('data-op="servo-status-refresh"'), 'on-demand Refresh button kept');
  assert.equal(html.match(/class="diag-row /g).length, 20, 'the diagnostic table includes every configured ID, also beyond 16');
  assert.ok(html.includes('<th>Current Tick</th>') && html.includes('<th>Min–Max</th>') && html.includes('<th>Deviation / Offset</th>') && html.includes('<th>Status</th>'));
  assert.ok(html.includes('ID 20') && html.includes('>420<'));
  assert.match(html, /diag-row state-no_response/);
  assert.ok(!/English|中文|Chinese|language/i.test(html), 'no language selection');
  assert.ok(!/data-op="(walk|apply-servo|hold-servo|release-servo)"/.test(html), 'no movement controls on Status');
  assert.ok(!/<input/.test(html.match(/<table class="diag-table"[\s\S]*?<\/table>/)[0]), 'table is read-only');
  assert.ok(!html.includes('ws-panel'), 'Servo Workspace moved to Joint Test tab');
  const jtHtml = renderers.status({ ...state, statusTab: 'joint-test' });
  assert.ok(jtHtml.includes('data-joint-move-table="diagnostics"') && jtHtml.includes('data-op="servo-ws-assembly"'), 'Joint Test tab renders shared Move joints table and Servo workspace');
});

test('offline Status shows Disconnected instead of values', () => {
  const html = renderers.status({ demo: false, robot: null, hardware: null, catalog, statusTab: 'positions' });
  assert.ok(html.includes('state-disconnected'));
  assert.ok(html.includes('Disconnected'));
});

// ---------- Set ID ----------

function setupHarness({ board = { active: { channel: 'usb' } }, confirm = true, diag, write } = {}) {
  const state = statusState({ page: 'settings', settingsTab: 'servo-setup' });
  const requests = [];
  const setup = createServoSetup({
    state,
    readBoard: async () => { if (board instanceof Error) throw board; return board; },
    confirmIsolation: async () => { requests.push(['confirm']); return confirm; },
    setupRequest: async (action, body) => {
      requests.push([action, body]);
      if (action === 'diagnose') { if (diag instanceof Error) throw diag; return { servo: diag || { id: 17, responding: true, position_ticks: 505, temperature_c: 40, voltage_mv: 12000 } }; }
      return write(body);
    }
  });
  return { state, setup, requests };
}

test('ID editing starts disabled and unlocks only after USB, confirmation and a valid diagnostic', async () => {
  const locked = setupHarness();
  assert.match(renderers.settings(locked.state), /id="setup-new-id"[^>]*disabled/);
  assert.match(renderers.settings(locked.state), /id="setup-current-id"[^>]*disabled/);

  const gpio = setupHarness({ board: { active: { channel: 'gpio' } } });
  await gpio.setup.getStatus();
  assert.notEqual(gpio.state.servoSetup.checks.usb, 'fail', 'GPIO is an allowed link');
  const unknown = setupHarness({ board: { active: { channel: 'bluetooth' } } });
  await unknown.setup.getStatus();
  assert.equal(unknown.state.servoSetup.phase, 'locked');
  assert.equal(unknown.state.servoSetup.checks.usb, 'fail');
  assert.match(unknown.state.servoSetup.error, /USB or UART\/GPIO only/);
  assert.deepEqual(unknown.requests, [], 'no confirmation and no diagnostic over an unknown link');

  const declined = setupHarness({ confirm: false });
  await declined.setup.getStatus();
  assert.equal(declined.state.servoSetup.checks.confirm, 'fail');
  assert.deepEqual(declined.requests, [['confirm']], 'no diagnostic without confirmation');

  const silent = setupHarness({ diag: Object.assign(new Error('No valid single-servo status reply'), { code: 'ROBOT_REJECTED', details: { reason: 'No valid single-servo status reply' } }) });
  await silent.setup.getStatus();
  assert.equal(silent.state.servoSetup.phase, 'locked');
  assert.equal(silent.state.servoSetup.checks.read, 'fail');

  const good = setupHarness();
  await good.setup.getStatus();
  assert.equal(good.state.servoSetup.phase, 'ready');
  assert.equal(good.state.servoSetup.currentId, 17, 'prefilled with the actual ID');
  const html = renderers.settings(good.state);
  assert.match(html, /id="setup-current-id"[^>]*value="17"(?![^>]*disabled)/);
  for (const text of ['40 °C', '12.00 V', '505 ticks']) assert.ok(html.includes(text), text);
  assert.deepEqual(good.requests.map(r => r[0]), ['confirm', 'diagnose']);
  assert.deepEqual(good.requests[1][1], { confirmSingleServo: true });
});

test('Set ID: verified keeps the setup, uncertain locks it and is never retried, 254 never sent', async () => {
  const verified = setupHarness({ write: async body => ({ old_id: body.oldId, new_id: body.newId, observed_id: body.newId, verified: true }) });
  await verified.setup.getStatus();
  assert.equal((await verified.setup.setId(18)).kind, 'verified');
  assert.equal(verified.state.servoSetup.currentId, 18);
  assert.equal(verified.state.servoSetup.phase, 'ready', 'a second edit needs no new USB/isolation prompt');
  assert.equal((await verified.setup.setId(19)).kind, 'verified');
  assert.equal(verified.requests.filter(r => r[0] === 'confirm').length, 1);
  assert.deepEqual(verified.requests.filter(r => r[0] === 'set-id').map(r => r[1]), [{ oldId: 17, newId: 18, confirmSingleServo: true }, { oldId: 18, newId: 19, confirmSingleServo: true }]);

  let writes = 0;
  const uncertain = setupHarness({ write: async () => { writes++; throw Object.assign(new Error('Robot API request timed out'), { code: 'ROBOT_TIMEOUT', details: { outcomeUnknown: true } }); } });
  await uncertain.setup.getStatus();
  const outcome = await uncertain.setup.setId(18);
  assert.equal(outcome.kind, 'uncertain');
  assert.match(outcome.text, /may already have changed/);
  assert.equal(writes, 1);
  assert.equal(uncertain.state.servoSetup.phase, 'locked', 'Get Status is required before another write');
  assert.equal((await uncertain.setup.setId(18)).kind, 'blocked');
  assert.equal(writes, 1, 'never retried');

  const refused = setupHarness({ write: async () => { throw Object.assign(new Error('Robot rejected SetBusServoID'), { code: 'ROBOT_REJECTED', details: { reason: 'Connected servo ID is 5, not expected ID 17; no settings written' } }); } });
  await refused.setup.getStatus();
  assert.equal((await refused.setup.setId(18)).kind, 'refused');
  assert.equal(refused.state.servoSetup.phase, 'locked');

  const local = setupHarness({ write: async () => { throw new Error('must not be called'); } });
  await local.setup.getStatus();
  assert.equal((await local.setup.setId(254)).kind, 'blocked');
  assert.equal((await local.setup.setId(17)).kind, 'blocked', 'same ID');
  assert.equal(local.requests.filter(r => r[0] === 'set-id').length, 0);
  assert.equal(checkBusId(0, 'ID'), '');
  assert.equal(checkBusId(253, 'ID'), '');
  assert.notEqual(checkBusId(254, 'ID'), '');
});

test('a robot change, disconnect or channel change invalidates an enabled setup', async () => {
  const moved = setupHarness({ write: async () => { throw new Error('must not be called'); } });
  await moved.setup.getStatus();
  moved.state.epoch++;                                  // another robot / demo toggle
  assert.equal(moved.setup.valid(), false);
  assert.equal((await moved.setup.setId(18)).kind, 'blocked');
  const unplugged = setupHarness();
  await unplugged.setup.getStatus();
  unplugged.setup.invalidate('The robot disconnected.');
  assert.equal(unplugged.state.servoSetup.phase, 'locked');
  assert.equal(unplugged.state.servoSetup.notice, 'The robot disconnected.');
});

// ---------- Servo count and Settings ----------

test('servo count lives under Settings → Board connection; Set servo ID lives under Settings → Servo Setup', () => {
  const demo = createDemo();
  const base = { demo: true, robot: demo.robot, hardware: demo.hardware, catalog, positions: [], imu: null, records: [], logs: [], catalogSearch: '', board: { data: null }, servoCount: 16 };
  const board = renderers.settings({ ...base, settingsTab: 'board' });
  assert.ok(board.includes('id="servo-count-form"'));
  assert.match(board, /id="servo-count-setting"[^>]*min="1" max="253"/);
  const setup = renderers.settings({ ...base, settingsTab: 'servo-setup' });
  assert.ok(setup.includes('id="servo-id-form"') || setup.includes('Set servo ID'));
  const general = renderers.settings({ ...base, settingsTab: 'general' });
  assert.ok(!general.includes('servo-count-form'), 'General remains connection-only');
});

// ---------- Demo stays honest ----------

test('demo: simulated positions, but no fake single-servo diagnostic or joystick report', async () => {
  const demo = createDemo();
  const result = demo.servoStatus(configuredIds(18));
  assert.equal(result.servos[0].state, 'ok');
  assert.equal(result.servos[17].state, 'no_response', 'IDs the demo does not have do not answer');
  assert.throws(() => demo.servoSetup('diagnose', { confirmSingleServo: true }), /physical robot/);
  assert.equal((await demo.command('GetJoystickMovementTiming')).runtime, null);
  assert.deepEqual(await demo.command('GetServoCount'), { servo_count: 16 });
  await assert.rejects(demo.command('SetServoCount', [254]));
  const saved = await demo.command('SetBoardCommunication', ['gpio']);
  assert.equal(saved.active.channel, 'usb', 'saving does not switch the active connection');
  assert.equal(saved.restart_required, true);
  assert.equal(saved.configured.baudrate, 9600);
  assert.equal(saved.active.baudrate, null, 'USB HID has no UART baud rate');
  demo.restartProgram();
  assert.equal((await demo.command('GetBoardCommunication')).restart_required, false);
});
