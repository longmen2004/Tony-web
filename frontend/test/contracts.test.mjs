import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createDemo } from '../public/demo.mjs';
import { esc, pageFromPath, pages, moveParams, servoTargets, validRecord, safeCameraUrl, hasCommand, capability, imuAxes, actionPresets } from '../public/ui-core.mjs';
import { renderers } from '../public/views.mjs';
const require = createRequire(import.meta.url);
const definitions = require('../../backend/src/domain/commands/index.cjs');
const { validateCommand } = require('../../backend/src/domain/validateCommand.cjs');
const catalog = Object.entries(definitions).map(([method, details]) => ({ method, ...details }));

test('all six pages and legacy bookmarks resolve to a renderer', () => {
  assert.equal(pages.length, 6);
  assert.ok(!pages.some(page => page.id === 'sensors'), 'Sensors is no longer in the main navigation');
  for (const page of pages) {
    assert.equal(pageFromPath(page.path), page.id);
    assert.equal(typeof renderers[page.id], 'function');
  }
  assert.equal(pageFromPath('/sensors/'), 'settings');
  assert.equal(pageFromPath('/motion.html'), 'actions');
  assert.equal(pageFromPath('/controls.html'), 'control');
});

test('saved joint positions produce the real gateway payload and preserve IDs', () => {
  const demo = createDemo();
  const targets = servoTargets([500, 388, 500], 3);
  const params = moveParams(targets, 1000);
  assert.deepEqual(params, [1000, 3, 1, 500, 2, 388, 3, 500]);
  assert.doesNotThrow(() => validateCommand('SetBusServoPulse', params, demo.hardware));
  for (const action of actionPresets) assert.doesNotThrow(() => validateCommand('RunActionFrom', [action.library, action.action, 3]));
  assert.doesNotThrow(() => validateCommand('SetBusServoPulse', [1000, 1, 6, 10], demo.hardware));
  assert.throws(() => validateCommand('SetBusServoPulse', [1000, 1, 6, 1001], demo.hardware), /from 0 to 1000/);
});

test('controller-specific unsupported methods stay disabled', () => {
  const demo = createDemo();
  assert.equal(hasCommand(catalog, 'GetBusServosPulse', demo.hardware), true);
  const unsupported = catalog.filter(c => c.unsupportedBackends?.includes('bus_servo_controller'));
  assert.ok(unsupported.length > 0);
  for (const c of unsupported) assert.equal(capability(c.method, catalog, demo.hardware), 'unsupported');
  assert.equal(capability('GetServoTemperature', catalog, demo.hardware), 'missing');
  demo.hardware.hardware.imu.backend = 'disabled';
  assert.equal(hasCommand(catalog, 'StartIMUCalibration', demo.hardware), false);
});

test('local library rejects malformed poses and action paths', () => {
  const pose = { kind: 'pose', name: 'Standing', duration: 1000, targets: [[1, 500], [2, 400]] };
  assert.equal(validRecord(pose), true);
  for (const patch of [{ duration: -1 }, { targets: [[1, 1001]] }, { targets: [[1, 500], [1, 600]] }, { name: '' }, { targets: [[1, null]] }]) assert.equal(validRecord({ ...pose, ...patch }), false);
  assert.equal(validRecord({ kind: 'action', name: 'Wave', library: 'ActionGroups', action: 'wave' }), true);
  assert.equal(validRecord({ kind: 'action', name: 'Wave', library: '../secret', action: 'wave' }), false);
});

test('camera links cannot redirect to another host or use credentials or script URLs', () => {
  assert.equal(safeCameraUrl('http://192.168.0.205:8080/?action=stream', '192.168.0.205'), 'http://192.168.0.205:8080/?action=stream');
  for (const value of ['javascript:alert(1)', 'http://external.invalid/stream', 'http://pi:secret@192.168.0.205/stream', '//192.168.0.205/stream', 'http://192.168.0.205.evil.invalid/']) assert.equal(safeCameraUrl(value, '192.168.0.205'), null);
});

test('all views render offline without invented telemetry and escape saved content', () => {
  const s = { demo: false, hardware: null, robot: null, positions: [], imu: null, catalog, records: [{ id: 'x', kind: 'action', name: '<img src=x onerror=alert(1)>', library: 'ActionGroups', action: 'wave' }], logs: [], history: [[], [], []], selectedServo: 1, steps: 1, actionFilter: 'All', actionSearch: '', repeats: 1, catalogSearch: '', latency: null };
  for (const render of Object.values(renderers)) assert.equal(typeof render(s), 'string');
  const actionHtml = renderers.actions(s);
  assert.ok(actionHtml.includes('&lt;img'));
  assert.ok(!actionHtml.includes('<img src=x'));
  assert.ok(renderers.overview(s).includes('API unavailable'));
  assert.ok(renderers.settings(s).includes('Your connection'), 'General is connection-only');
  assert.ok(!renderers.settings(s).includes('Servo temperature'), 'feedback is not mixed into General');
  assert.ok(renderers.settings({ ...s, settingsTab: 'imu' }).includes('Start gyroscope calibration'));
  assert.equal(esc('"<>&\''), '&quot;&lt;&gt;&amp;&#39;');
  assert.deepEqual(imuAxes(null), { accel: [], gyro: [] });
});

test('demo state remains local and does not make any network request', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = () => { throw new Error('Demo must never contact a robot'); };
  try {
    const demo = createDemo();
    await demo.command('SetBusServoPulse', [1000, 1, 1, 550]);
    assert.equal((await demo.command('GetBusServosPulse'))[0], 550);
    await demo.command('SetAutoStandUp', [true]);
    assert.equal((await demo.command('GetAutoStandUpStatus')).enabled, true);
    assert.ok(imuAxes(await demo.command('GetIMUData')).accel.length === 3);
    assert.equal((await demo.command('RunActionFrom', ['ActionGroups', 'wave', 1])).demo, true);
  } finally { globalThis.fetch = originalFetch; }
});

test('Overview renders slim Status Bar, TonyPi 16-joint schematic, live sparklines, compact Hardware list, and no inline styles', () => {
  const demo = createDemo();
  const s = {
    demo: false,
    robot: { id: 'R1', model: 'TonyPi', ip: '192.168.0.205', status: 'online' },
    hardware: demo.hardware,
    positions: Array.from({ length: 16 }, (_, i) => 480 + i),
    imu: { corrected_robot_accel_g: [0.01, -0.02, 1.0], corrected_robot_gyro_dps: [0.1, 0.2, 0.3] },
    imuAngles: { roll: -1.1, pitch: -0.6, yaw: 2.4 },
    imuAnglesHistory: { roll: [0, -0.5, -1.1], pitch: [0, -0.3, -0.6], yaw: [0, 1.2, 2.4] },
    latency: 358,
    latencyHistory: [120, 210, 358],
    catalog,
    records: [],
    logs: [],
    history: [[], [], []]
  };
  const html = renderers.overview(s);
  assert.ok(!/ style="/.test(html), 'strict CSP: no inline style attributes');
  assert.ok(html.includes('ov-status-bar') && html.includes('192.168.0.205') && html.includes('358 ms') && html.includes('tone-slow'), 'status bar shows IP and slow ping warning');
  assert.ok(html.includes('tp-schematic') && html.includes('ID 01') && html.includes('ID 16') && html.includes('480'), 'TonyPi schematic renders all 16 live joints');
  assert.ok(!html.includes('robot-studio.svg') && !html.includes('Servo positions'), 'cartoon image and duplicate 16-box table removed');
  assert.ok(!html.includes('Quick start') && !html.includes('Joint health') && !html.includes('Recent activity'), 'Quick start, Joint health and Recent activity removed');
  assert.ok(html.includes('Link latency') && html.includes('IMU orientation') && html.includes('R -1.1°') && html.includes('P -0.6°') && html.includes('Y +2.4°'), 'live sparklines rendered');
  assert.ok(!html.includes('component-search'), 'Hardware search hidden for <= 12 items');
});
