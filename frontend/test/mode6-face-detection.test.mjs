// Mode 6 "Face detection": the dedicated Control rail, the exact Start / Stop lifecycle it
// reuses (controls/mode-controller.mjs), and the fact that fall recovery does not cover it.
// Everything is simulated. No request leaves the test process.
import test from 'node:test';
import assert from 'node:assert/strict';
import { control } from '../public/pages/control.mjs';
import { modeSettings } from '../public/components/mode-settings.mjs';
import { faceDetectionGuide } from '../public/components/face-detection.mjs';
import { robotModes } from '../public/controls/modes.mjs';
import { createModeController, modeOperations } from '../public/controls/mode-controller.mjs';
import { createRecoveryMonitor, recoveryOwned, RECOVERY_MODES, APPROVAL_METHODS } from '../public/controls/recovery-monitor.mjs';
import { createDemo } from '../public/demo.mjs';

const tick = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
const text = html => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

function pageState(extra = {}) {
  const demo = createDemo();
  return { demo: true, robot: demo.robot, hardware: demo.hardware, catalog: [], positions: [], busy: false,
    recovery: { enabled: true, supported_modes: [1, 2, 3, 4] }, page: 'control', robotMode: 6, controlMethod: 'pc',
    controlRunning: false, ...extra };
}
const page = extra => control(pageState(extra));

// Live (non-demo) controller. Records every robot RPC (command) and gateway request (api).
// gate[name] holds a request open until the test releases it.
function harness({ robotMode = 6, gate = {} } = {}) {
  const commands = [], api = [], toasts = [], errors = [];
  const heartbeat = { on: false, starts: 0, stops: 0 };
  const state = { demo: false, robot: { id: 'R1', ip: '192.168.0.205', status: 'online' }, hardware: {}, page: 'control',
    robotMode, controlMethod: 'pc', controlRunning: false, modeOwned: false, busy: false, revision: 0,
    recovery: { enabled: true, supported_modes: [1, 2, 3, 4] }, programStatus: null };
  async function runWrite(label, task, { stop = false, message = 'Command accepted.' } = {}) {
    if (state.busy && !stop) { toasts.push('busy'); return; }
    const revision = ++state.revision; state.busy = true;
    const guard = () => { if (revision !== state.revision) throw Object.assign(new Error('cancelled'), { code: 'COMMAND_CANCELLED' }); };
    try { await task(guard); guard(); toasts.push(message); } catch (error) { errors.push(error); }
    finally { if (revision === state.revision) state.busy = false; }
  }
  const controller = createModeController({
    state, runWrite, render: () => {}, toast: (t, kind) => toasts.push(kind === 'error' ? `error:${t}` : t),
    command: async (method, params = []) => {
      commands.push([method, params]);
      if (method === 'GetCameraStreamUrl') return { stream_url: 'http://192.168.0.205:8080/?action=stream' };
      return [];
    },
    api: async (url, options = {}) => {
      const body = options.body ? JSON.parse(options.body) : null;
      api.push([options.method || 'GET', url, body]);
      if (body && gate[body.action]) await gate[body.action];
      if (url.endsWith('/program-status')) return { program: 'active', gamepadService: 'inactive' };
      return body?.action === 'start' ? { started: true, mode: body.mode, method: null } : { autoStandUp: true };
    },
    openEditor: (title, html, submit) => submit(), closeEditor: () => {},
    releaseBody: () => {}, stopHead: () => {},
    centerHead: async () => { commands.push(['centerHead', []]); },
    startHeartbeat: () => { heartbeat.on = true; heartbeat.starts++; },
    stopHeartbeat: () => { heartbeat.on = false; heartbeat.stops++; }
  });
  const controlBodies = () => api.filter(([, url]) => url.endsWith('/control')).map(([, , body]) => body);
  return { state, controller, commands, api, toasts, errors, heartbeat, controlBodies };
}

const FORBIDDEN_RPCS = ['SetPoint', 'SetThreshold', 'GetRGBValue', 'SetLABValue', 'SaveLABValue', 'GetLABValue',
  'centerHead', 'CenterHead', 'set_pwm_servo', 'RunActionFrom', 'RunActionWithSpeed', 'LoadFunc', 'StartFunc',
  APPROVAL_METHODS.approve, APPROVAL_METHODS.decline];

// ---------- Render ----------

test('Mode 6 shows the large live camera, the global bar and a dedicated Face detection rail', () => {
  const html = page();
  assert.ok(html.includes('control-camera-view'), 'large live camera stays');
  assert.ok(html.includes('id="camera-feed"') === false && html.includes('data-op="start-preview"'), 'existing camera component, with Start camera');
  for (const op of ['mode-start', 'mode-stop', 'confirm-auto', 'confirm-reboot']) assert.ok(html.includes(`data-op="${op}"`), op);
  assert.match(html, /class="mode-settings face-guide"/);
  assert.match(html, /<button class="button primary" data-op="mode-start"[^>]*>.*Start Face Detection<\/button>/);
  assert.match(html, /face-actions">[\s\S]*data-op="mode-stop"[^>]*>■ Stop<\/button>/);
  assert.match(text(html), /looks for a face in its camera picture and waves when it finds one/);
  assert.match(text(html), /does not recognise who the person is/);
  assert.match(text(html), /Stop is a software stop, not an instant emergency stop/);
  assert.equal(robotModes.find(m => m.id === 6).description, 'The robot looks for a face and waves when it finds one.');
});

test('the camera stays live in Mode 6: a started live stream renders as the camera image', () => {
  const html = control({ ...pageState({ demo: false, robot: { id: 'R1', ip: '192.168.0.205', status: 'online' }, hardware: {} }),
    controlRunning: true, preview: true, streamUrl: 'http://192.168.0.205:8080/?action=stream' });
  assert.match(html, /<img id="camera-feed" src="http:\/\/192\.168\.0\.205:8080\/\?action=stream"/);
  assert.match(html, /Face detection · function output/);
});

test('status text is truthful for each state', () => {
  assert.match(text(page()), /Ready\. Press Start Face Detection to run Mode 6 on the robot\./);
  assert.match(text(page({ busy: true })), /Request in progress/);
  assert.match(text(page({ controlRunning: true })), /Started: the robot is running its face detection program\. .*this page receives no face results/);
  assert.match(text(page({ controlRunning: true, preview: true, cameraError: true })), /camera stream is unavailable\. Face detection may still be running on the robot: press Stop/);
  assert.match(text(page({ demo: false, robot: { status: 'offline' }, hardware: null })), /Not connected/);
  assert.match(text(page({ controlRunning: true })), /Face detection started/, 'button label shows the running state');
});

test('Start is disabled while running, busy or disconnected; Stop stays available whenever connected', () => {
  const start = html => html.match(/<button class="button primary" data-op="mode-start"[^>]*>/g);
  assert.ok(start(page()).every(b => !b.includes('disabled')));
  for (const extra of [{ controlRunning: true }, { busy: true }, { demo: false, robot: { status: 'offline' }, hardware: null }])
    assert.ok(start(page(extra)).every(b => b.includes('disabled')), JSON.stringify(extra));
  const stop = faceDetectionGuide(pageState({ busy: true, controlRunning: true })).match(/<button class="mode-stop" data-op="mode-stop"[^>]*>/)[0];
  assert.ok(!stop.includes('disabled'), 'Stop is never blocked by a request in progress');
  assert.match(faceDetectionGuide(pageState({ demo: false, robot: { status: 'offline' }, hardware: null })), /data-op="mode-stop" disabled/);
});

test('Mode 6 invents no settings, telemetry or extra operations', () => {
  const html = page({ controlRunning: true });
  for (const forbidden of ['<input', '<select', 'data-op="mode-target"', 'data-op="ball-', 'data-op="line-', 'data-op="walk"', 'data-head=', 'data-control-method', 'mode-lab'])
    assert.ok(!html.includes(forbidden), forbidden);
  const rail = faceDetectionGuide(pageState({ controlRunning: true }));
  const ops = [...rail.matchAll(/data-op="([^"]+)"/g)].map(m => m[1]);
  assert.deepEqual([...new Set(ops)].sort(), ['mode-start', 'mode-stop'], 'only the existing lifecycle operations');
  for (const op of ops) assert.ok(modeOperations.includes(op), `${op} is handled by the mode controller`);
  assert.doesNotMatch(text(rail), /\b\d+ faces?\b|face count:|confidence|faces? found:/i, 'no invented face telemetry');
  assert.match(text(rail), /does not send face results/);
  assert.match(text(rail), /no settings on this page/);
});

test('the Face detection rail stays out of every other mode; Modes 1-5 rails are unchanged', () => {
  for (let id = 1; id <= 18; id++) assert.equal(modeSettings({ robotMode: id }).includes('face-guide'), id === 6, `mode ${id}`);
  assert.match(page({ robotMode: 1 }), /data-control-method="pc"/);
  assert.match(page({ robotMode: 2 }), /kick-ball/);
  assert.match(page({ robotMode: 3 }), /gesture-guide/);
  assert.match(page({ robotMode: 4 }), /line-guide/);
  assert.match(page({ robotMode: 5 }), /data-op="mode-target"/, 'Mode 5 keeps its generic tracking target');
  assert.equal(modeSettings({ robotMode: 10 }), '<p class="mode-hint">Use Start to run this mode. Stop and Reset robot stay available above the camera.</p>');
});

// ---------- Fall recovery is not supported ----------

test('a prominent notice says Pi fall recovery covers Modes 1-4 only, even with AUTO stand up On', () => {
  for (const [recovery, now] of [[{ enabled: true, supported_modes: [1, 2, 3, 4] }, 'On'], [{ enabled: false }, 'Off'], [null, 'unavailable']]) {
    const html = page({ recovery });
    assert.match(html, /<div id="face-recovery-notice" class="face-recovery" role="alert"><strong>No fall recovery in Face detection\.<\/strong>/);
    assert.match(text(html), new RegExp(`Pi fall recovery currently supports Mode 1, Mode 2, Mode 3 and Mode 4 only\\. Even with the global AUTO stand up setting On \\(now: ${now}\\), the robot will not stand up by itself if it falls during Mode 6\\.`));
    assert.match(text(html), /press ■ Stop , then stand it up by hand/);
  }
  // The notice comes before the instructions, right under the intro.
  const rail = faceDetectionGuide(pageState());
  assert.ok(rail.indexOf('face-recovery-notice') < rail.indexOf('face-status') && rail.indexOf('face-recovery-notice') < rail.indexOf('face-steps'));
});

test('Mode 6 shows no recovery banner, is never followed and never answers a recovery', async () => {
  assert.deepEqual(RECOVERY_MODES, [1, 2, 3, 4]);
  assert.ok(!page({ controlRunning: true }).includes('recovery-approval'));
  assert.equal(recoveryOwned({ robotMode: 6, controlRunning: true, modeOwned: true }), false);
  // Even if a robot reported Mode 6 and an awaiting_approval phase, the page stays out of it.
  const commands = [], dialogs = [];
  const state = { page: 'control', robotMode: 6, controlRunning: true, modeOwned: true, demo: true, catalog: [], recovery: null };
  const monitor = createRecoveryMonitor({ state, render: () => {}, toast: () => {}, releaseInputs: () => {},
    openDialog: () => dialogs.push('open'), closeDialog: () => {}, command: async (m, p) => { commands.push([m, p]); return null; } });
  for (const phase of ['pausing', 'standing_up', 'awaiting_approval']) {
    const status = { enabled: true, phase, supported_modes: [1, 2, 3, 4, 6], recovery_id: 'a'.repeat(32), recovering: phase !== 'awaiting_approval',
      awaiting_approval: phase === 'awaiting_approval', controls_held: true, last_decision: null };
    state.recovery = status;
    assert.equal(monitor.apply(status), false, phase);
  }
  await tick();
  assert.equal(state.recoveryLock, false);
  assert.deepEqual(dialogs, []);
  assert.deepEqual(commands, [], 'no ApproveRecovery / DeclineRecovery or any other RPC');
});

// ---------- Exact lifecycle ----------

test('Start Face Detection sends exactly one gateway start for mode 6, opens the camera and starts the heartbeat', async () => {
  const h = harness();
  await h.controller.operation('mode-start'); // the data-op on the rail button
  assert.deepEqual(h.errors, []);
  assert.deepEqual(h.api, [
    ['POST', '/api/robots/R1/control', { action: 'start', mode: 6, method: 'pc' }],
    ['GET', '/api/robots/R1/program-status', null]
  ]);
  assert.deepEqual(h.commands, [['GetCameraStreamUrl', []]], 'the only robot RPC is the camera address read');
  for (const method of FORBIDDEN_RPCS) assert.ok(!h.commands.some(([m]) => m === method), method);
  assert.equal(h.state.controlRunning, true); assert.equal(h.state.modeOwned, true); assert.equal(h.state.behaviorMode, 6);
  assert.equal(h.state.preview, true); assert.equal(h.state.streamUrl, 'http://192.168.0.205:8080/?action=stream');
  assert.equal(h.heartbeat.on, true); assert.equal(h.heartbeat.starts, 1);
  assert.ok(h.toasts.includes('Face detection started. Watch the camera and the robot; Mode 6 has no fall recovery.'));
});

test('Stop Task sends reset so the robot stops and runs stand_slow, then stops the heartbeat', async () => {
  const h = harness();
  await h.controller.start();
  h.api.length = 0; h.commands.length = 0;
  await h.controller.operation('mode-stop');
  assert.deepEqual(h.api, [['POST', '/api/robots/R1/control', { action: 'reset' }]]);
  assert.deepEqual(h.commands, []);
  assert.equal(h.heartbeat.on, false);
  assert.equal(h.state.controlRunning, false); assert.equal(h.state.modeOwned, false);
});

test('double Start sends a single start: busy and running both block the second one', async () => {
  const gate = deferred();
  const h = harness({ gate: { start: gate.promise } });
  const first = h.controller.start();
  const second = h.controller.start(); // while the first request is still in flight
  await tick();
  gate.resolve(); await Promise.all([first, second]);
  await h.controller.start(); // already running
  assert.equal(h.controlBodies().filter(b => b.action === 'start').length, 1);
  assert.ok(h.toasts.includes('busy'));
  assert.equal(h.heartbeat.starts, 1);
  assert.equal(h.state.controlRunning, true);
});

test('Stop during a pending Start wins: the late start reply never marks Mode 6 running or starts the heartbeat', async () => {
  const gate = deferred();
  const h = harness({ gate: { start: gate.promise } });
  const starting = h.controller.start();
  await tick();
  await h.controller.stop();
  gate.resolve(); await starting;
  assert.deepEqual(h.controlBodies().map(b => b.action), ['start', 'reset']);
  assert.equal(h.state.controlRunning, false); assert.equal(h.state.modeOwned, false);
  assert.equal(h.heartbeat.on, false); assert.equal(h.heartbeat.starts, 0);
  assert.ok(!h.commands.some(([m]) => m === 'GetCameraStreamUrl'), 'cancelled start does not continue');
  assert.ok(h.errors.every(e => e.code === 'COMMAND_CANCELLED'));
});

test('switching away from a running Mode 6 stops it first and never starts the new mode', async () => {
  const h = harness();
  await h.controller.start();
  h.api.length = 0;
  await h.controller.select(4);
  assert.equal(h.state.robotMode, 4);
  assert.deepEqual(h.controlBodies(), [{ action: 'stop' }]);
  assert.equal(h.state.controlRunning, false); assert.equal(h.heartbeat.on, false);
});

test('switching into Mode 6 from a running mode stops that mode and does not start Face detection', async () => {
  for (const from of [1, 2, 3, 4, 5]) {
    const h = harness({ robotMode: from });
    await h.controller.start();
    h.api.length = 0;
    await h.controller.select(6);
    assert.equal(h.state.robotMode, 6, `from ${from}`);
    assert.deepEqual(h.controlBodies(), [{ action: 'stop' }], `from ${from}`);
    assert.equal(h.state.controlRunning, false); assert.equal(h.heartbeat.on, false);
  }
});

test('Reset and Reboot still stop Mode 6 through the existing lifecycle', async () => {
  for (const op of ['mode-reset', 'confirm-reboot']) {
    const h = harness();
    await h.controller.start();
    h.api.length = 0;
    await h.controller.operation(op);
    assert.deepEqual(h.controlBodies(), [{ action: op === 'mode-reset' ? 'reset' : 'reboot' }], op);
    assert.equal(h.state.controlRunning, false); assert.equal(h.heartbeat.on, false);
  }
});

test('Mode 6 tracking / LAB operations are ignored: nothing is sent', async () => {
  const h = harness();
  await h.controller.start();
  h.api.length = 0; h.commands.length = 0;
  for (const op of ['mode-target', 'mode-lab-apply', 'mode-lab-save']) await h.controller.operation(op);
  assert.deepEqual(h.api, []); assert.deepEqual(h.commands, []);
});

test('demo Start for Mode 6 simulates the same generic sequence with LoadFunc(6)', async () => {
  const commands = [];
  const state = { demo: true, page: 'control', robotMode: 6, controlMethod: 'pc', controlRunning: false, busy: false, revision: 0, recovery: { enabled: true } };
  const controller = createModeController({ state, render: () => {}, toast: () => {}, openEditor: () => {},
    runWrite: async (l, task) => task(() => {}), command: async (m, p = []) => { commands.push([m, p]); return []; },
    api: async () => { throw new Error('no gateway in demo'); },
    releaseBody: () => {}, stopHead: () => {}, centerHead: async () => { commands.push(['centerHead', []]); }, startHeartbeat: () => {}, stopHeartbeat: () => {} });
  await controller.start();
  assert.deepEqual(commands.map(([m]) => m), ['StopFunc', 'StopActionGroup', 'UnloadFunc', 'LoadFunc', 'StartFunc']);
  assert.deepEqual(commands.find(([m]) => m === 'LoadFunc')[1], [6]);
});
