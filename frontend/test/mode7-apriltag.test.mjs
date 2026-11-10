// Mode 7 "AprilTag detection": the dedicated Control rail, the exact Start / Stop Task lifecycle it
// reuses (controls/mode-controller.mjs), and the fact that fall recovery does not cover it.
// Everything is simulated. No request leaves the test process.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { control } from '../public/pages/control.mjs';
import { modeSettings } from '../public/components/mode-settings.mjs';
import { aprilTagGuide, APRILTAG_ACTIONS } from '../public/components/apriltag-detection.mjs';
import { robotModes } from '../public/controls/modes.mjs';
import { createModeController, modeOperations } from '../public/controls/mode-controller.mjs';
import { createRecoveryMonitor, recoveryOwned, RECOVERY_MODES, APPROVAL_METHODS, STATUS_METHOD } from '../public/controls/recovery-monitor.mjs';
import { createDemo } from '../public/demo.mjs';

const tick = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
const text = html => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

function pageState(extra = {}) {
  const demo = createDemo();
  return { demo: true, robot: demo.robot, hardware: demo.hardware, catalog: [], positions: [], busy: false,
    recovery: { enabled: true, supported_modes: [1, 2, 3, 4] }, page: 'control', robotMode: 7, controlMethod: 'pc',
    controlRunning: false, ...extra };
}
const page = extra => control(pageState(extra));
const offline = { demo: false, robot: { status: 'offline' }, hardware: null };

// Live (non-demo) controller. Records every robot RPC (command) and gateway request (api).
// gate[name] holds a request open until the test releases it.
function harness({ robotMode = 7, gate = {} } = {}) {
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

// Nothing Mode 7 does may use a tag, LAB, target, head or recovery RPC. The Pi starts Mode 7
// itself (the gateway sends LoadFunc / StartFunc), and centres the head on its own.
const FORBIDDEN_RPCS = ['SetPoint', 'SetThreshold', 'GetRGBValue', 'SetLABValue', 'SaveLABValue', 'GetLABValue',
  'centerHead', 'CenterHead', 'set_pwm_servo', 'RunActionFrom', 'RunActionWithSpeed', 'RunAction', 'LoadFunc', 'StartFunc',
  'SetAutoStandUp', STATUS_METHOD, APPROVAL_METHODS.approve, APPROVAL_METHODS.decline];

// ---------- Render ----------

test('Mode 7 shows the large live camera, the global bar and a dedicated AprilTag rail', () => {
  const html = page();
  assert.ok(html.includes('control-camera-view'), 'large live camera stays');
  assert.ok(html.includes('data-op="start-preview"'), 'existing camera component, with Start camera');
  for (const op of ['mode-start', 'mode-stop', 'confirm-auto', 'confirm-reboot']) assert.ok(html.includes(`data-op="${op}"`), op);
  assert.match(html, /class="mode-settings tag-guide"/);
  assert.match(html, /<button class="button primary" data-op="mode-start"[^>]*>.*Start AprilTag Mode<\/button>/);
  assert.match(html, /tag-actions">[\s\S]*data-op="mode-stop"[^>]*>■ Stop Task<\/button>/);
  assert.match(text(html), /outlines each tag and writes its ID and family/);
  assert.match(text(html), /The robot centres its head/);
  assert.match(text(html), /Hold one printed tag flat and still in front of the camera/);
  assert.equal(robotModes.find(m => m.id === 7).description, 'The robot reads AprilTags and does an action for tag ID 1, 2 or 3.');
});

test('action cards show exactly ID 1 bow, ID 2 stepping (march in place), ID 3 twist; other IDs do nothing', () => {
  assert.deepEqual(APRILTAG_ACTIONS.map(({ id, action }) => [id, action]), [[1, 'bow'], [2, 'stepping'], [3, 'twist']]);
  assert.ok(Object.isFrozen(APRILTAG_ACTIONS) && APRILTAG_ACTIONS.every(Object.isFrozen));
  const rail = aprilTagGuide(pageState());
  const cards = [...rail.matchAll(/<li class="tag-card" data-tag-id="(\d)">([\s\S]*?)<\/li>/g)].map(m => [Number(m[1]), text(m[2]).trim()]);
  assert.deepEqual(cards.map(([id]) => id), [1, 2, 3]);
  assert.match(cards[0][1], /^ID 1 Bow .* bow$/);
  assert.match(cards[1][1], /^ID 2 March in place .*steps on the spot.* stepping$/);
  assert.match(cards[2][1], /^ID 3 Twist .* twist$/);
  assert.match(text(rail), /Any other tag ID: the robot draws it on the camera but does nothing\./);
  assert.ok(!/data-op=/.test(rail.slice(rail.indexOf('tag-cards'), rail.indexOf('tag-other'))), 'cards are information, not buttons');
});

test('the camera stays live in Mode 7: a started live stream renders as the camera image', () => {
  const html = control({ ...pageState({ demo: false, robot: { id: 'R1', ip: '192.168.0.205', status: 'online' }, hardware: {} }),
    controlRunning: true, preview: true, streamUrl: 'http://192.168.0.205:8080/?action=stream' });
  assert.match(html, /<img id="camera-feed" src="http:\/\/192\.168\.0\.205:8080\/\?action=stream"/);
  assert.match(html, /AprilTag detection · function output/);
});

test('status text is truthful for each state', () => {
  assert.match(text(page()), /Ready\. Press Start AprilTag Mode to run Mode 7 on the robot\./);
  assert.match(text(page({ busy: true })), /Request in progress/);
  assert.match(text(page({ controlRunning: true })), /Started: the robot is looking for AprilTags\. .*this page receives no tag results/);
  assert.match(text(page({ controlRunning: true, preview: true, cameraError: true })), /camera stream is unavailable\. AprilTag mode may still be running on the robot: press Stop Task/);
  assert.match(text(page(offline)), /Not connected/);
  assert.match(text(page({ controlRunning: true })), /AprilTag mode started/, 'button label shows the running state');
});

test('Start is disabled while running, busy or disconnected; Stop Task stays available whenever connected', () => {
  const start = html => html.match(/<button class="button primary" data-op="mode-start"[^>]*>/g);
  assert.ok(start(page()).every(b => !b.includes('disabled')));
  for (const extra of [{ controlRunning: true }, { busy: true }, offline])
    assert.ok(start(page(extra)).every(b => b.includes('disabled')), JSON.stringify(extra));
  const stop = aprilTagGuide(pageState({ busy: true, controlRunning: true })).match(/<button class="mode-stop" data-op="mode-stop"[^>]*>/)[0];
  assert.ok(!stop.includes('disabled'), 'Stop Task is never blocked by a request in progress');
  assert.match(aprilTagGuide(pageState(offline)), /data-op="mode-stop" disabled/);
});

test('warning covers autonomous and repeated movement, one tag at a time, and the software stop', () => {
  const rail = text(aprilTagGuide(pageState()));
  assert.match(rail, /The robot moves by itself in this mode\./);
  assert.match(rail, /a tag left in view can make the robot repeat the action/);
  assert.match(rail, /Show only one tag at a time: only the first tag found is used\./);
  assert.match(rail, /Stop Task is a software stop, not an instant emergency stop/);
  assert.match(rail, /The robot stops and stands \(stand_slow\)/);
});

test('Mode 7 invents no settings, telemetry or extra operations, and states the API limits', async () => {
  const html = page({ controlRunning: true });
  for (const forbidden of ['<input', '<select', 'data-op="mode-target"', 'data-op="ball-', 'data-op="line-', 'data-op="walk"', 'data-head=', 'data-control-method', 'mode-lab', 'recovery-approval'])
    assert.ok(!html.includes(forbidden), forbidden);
  const rail = aprilTagGuide(pageState({ controlRunning: true }));
  const ops = [...rail.matchAll(/data-op="([^"]+)"/g)].map(m => m[1]);
  assert.deepEqual([...new Set(ops)].sort(), ['mode-start', 'mode-stop'], 'only the existing lifecycle operations');
  for (const op of ops) assert.ok(modeOperations.includes(op), `${op} is handled by the mode controller`);
  assert.doesNotMatch(text(rail), /tag (id|family|position|angle)\s*[:=]\s*\d|detected\s*:|last tag|current tag|confidence|\btag36h11\b/i, 'no invented tag telemetry');
  assert.match(text(rail), /does not send tag results \(ID, family, position, angle or whether a tag is seen\)/);
  assert.match(text(rail), /no settings on this page/);
  // The component is HTML only: it never talks to the robot or the gateway.
  const source = await readFile(new URL('../public/components/apriltag-detection.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /\b(command|api|requestApi|fetch)\s*\(/);
});

test('the AprilTag rail stays out of every other mode; Modes 1-6 rails are unchanged', () => {
  for (let id = 1; id <= 18; id++) assert.equal(modeSettings({ robotMode: id }).includes('tag-guide'), id === 7, `mode ${id}`);
  assert.match(page({ robotMode: 1 }), /data-control-method="pc"/);
  assert.match(page({ robotMode: 2 }), /kick-ball/);
  assert.match(page({ robotMode: 3 }), /gesture-guide/);
  assert.match(page({ robotMode: 4 }), /line-guide/);
  assert.match(page({ robotMode: 5 }), /data-op="mode-target"/, 'Mode 5 keeps its generic tracking target');
  assert.match(page({ robotMode: 6 }), /face-guide/);
  assert.match(page({ robotMode: 8 }), /transport-guide/, 'Mode 8 has its own panel (mode8-transport.test.mjs)');
  assert.equal(modeSettings({ robotMode: 10 }), '<p class="mode-hint">Use Start to run this mode. Stop and Reset robot stay available above the camera.</p>');
});

// ---------- Fall recovery is not supported ----------

test('a prominent notice says AUTO stand up does not cover Mode 7 (Pi recovery is Modes 1-4 only)', () => {
  for (const [recovery, now] of [[{ enabled: true, supported_modes: [1, 2, 3, 4] }, 'On'], [{ enabled: false }, 'Off'], [null, 'unavailable']]) {
    const html = page({ recovery });
    assert.match(html, /<div id="tag-recovery-notice" class="tag-recovery" role="alert"><strong>AUTO stand up does not cover AprilTag mode\.<\/strong>/);
    assert.match(text(html), new RegExp(`Pi fall recovery currently supports Mode 1, Mode 2, Mode 3 and Mode 4 only\\. Even with the global AUTO stand up setting On \\(now: ${now}\\), the robot will not stand up by itself if it falls during Mode 7\\.`));
    assert.match(text(html), /press ■ Stop Task , then stand it up by hand/);
    assert.ok(html.includes('data-op="confirm-auto"'), 'the global AUTO stand up control stays visible');
  }
  const rail = aprilTagGuide(pageState());
  assert.ok(rail.indexOf('tag-recovery-notice') < rail.indexOf('tag-status') && rail.indexOf('tag-recovery-notice') < rail.indexOf('tag-steps'));
});

test('Mode 7 is never followed by recovery: no polling, approve/decline or input lock', async () => {
  assert.deepEqual(RECOVERY_MODES, [1, 2, 3, 4]);
  assert.ok(!RECOVERY_MODES.includes(7));
  assert.equal(recoveryOwned({ robotMode: 7, controlRunning: true, modeOwned: true }), false);
  const commands = [], dialogs = [];
  const state = { page: 'control', robotMode: 7, controlRunning: true, modeOwned: true, demo: true, catalog: [], recovery: null };
  const monitor = createRecoveryMonitor({ state, render: () => {}, toast: () => {}, releaseInputs: () => {},
    openDialog: () => dialogs.push('open'), closeDialog: () => {}, command: async (m, p) => { commands.push([m, p]); return null; } });
  // Even if a robot claimed Mode 7 support and an awaiting_approval phase, the page stays out of it.
  for (const phase of ['pausing', 'standing_up', 'awaiting_approval']) {
    const status = { enabled: true, phase, supported_modes: [1, 2, 3, 4, 7], recovery_id: 'b'.repeat(32), recovering: phase !== 'awaiting_approval',
      awaiting_approval: phase === 'awaiting_approval', controls_held: true, last_decision: null };
    state.recovery = status;
    assert.equal(monitor.apply(status), false, phase);
  }
  await tick();
  assert.equal(state.recoveryLock, false);
  assert.deepEqual(dialogs, []);
  assert.deepEqual(commands, [], 'no GetAutoStandUpStatus / ApproveRecovery / DeclineRecovery or any other RPC');
});

// ---------- Exact lifecycle ----------

test('Start AprilTag Mode sends exactly one gateway start for mode 7, opens the camera and starts the heartbeat', async () => {
  const h = harness();
  await h.controller.operation('mode-start'); // the data-op on the rail button
  assert.deepEqual(h.errors, []);
  assert.deepEqual(h.api, [
    ['POST', '/api/robots/R1/control', { action: 'start', mode: 7, method: 'pc' }],
    ['GET', '/api/robots/R1/program-status', null]
  ]);
  assert.deepEqual(h.commands, [['GetCameraStreamUrl', []]], 'the only robot RPC is the camera address read');
  for (const method of FORBIDDEN_RPCS) assert.ok(!h.commands.some(([m]) => m === method), method);
  assert.equal(h.state.controlRunning, true); assert.equal(h.state.modeOwned, true); assert.equal(h.state.behaviorMode, 7);
  assert.equal(h.state.preview, true); assert.equal(h.state.streamUrl, 'http://192.168.0.205:8080/?action=stream');
  assert.equal(h.heartbeat.on, true); assert.equal(h.heartbeat.starts, 1);
  assert.ok(h.toasts.includes('AprilTag mode started. Show one tag (ID 1, 2 or 3) to the camera; Mode 7 has no fall recovery.'));
});

test('Stop Task sends reset (stop, then stand_slow on the gateway) and stops the heartbeat', async () => {
  const h = harness();
  await h.controller.start();
  h.api.length = 0; h.commands.length = 0;
  await h.controller.operation('mode-stop');
  assert.deepEqual(h.api, [['POST', '/api/robots/R1/control', { action: 'reset' }]]);
  assert.deepEqual(h.commands, []);
  assert.equal(h.heartbeat.on, false);
  assert.equal(h.state.controlRunning, false); assert.equal(h.state.modeOwned, false);
  assert.ok(h.toasts.includes('Task stopped; stand_slow requested.'));
});

test('Stop Task works while a request is in progress and before anything started', async () => {
  const h = harness();
  h.state.busy = true;
  await h.controller.stop();
  assert.deepEqual(h.controlBodies(), [{ action: 'reset' }]);
  assert.equal(h.heartbeat.starts, 0);
});

test('double Start sends a single start: busy and running both block the second one', async () => {
  const gate = deferred();
  const h = harness({ gate: { start: gate.promise } });
  const first = h.controller.start();
  const second = h.controller.start(); // double-click while the first request is still in flight
  await tick();
  gate.resolve(); await Promise.all([first, second]);
  await h.controller.start(); // already running
  assert.equal(h.controlBodies().filter(b => b.action === 'start').length, 1);
  assert.ok(h.toasts.includes('busy'));
  assert.equal(h.heartbeat.starts, 1);
  assert.equal(h.state.controlRunning, true);
});

test('Stop Task during a pending Start wins: the late reply never marks Mode 7 running or starts the heartbeat', async () => {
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

test('switching away from a running Mode 7 stops it first (plain stop, no stand) and never starts the new mode', async () => {
  for (const to of [1, 2, 3, 4, 5, 6, 8]) {
    const h = harness();
    await h.controller.start();
    h.api.length = 0;
    await h.controller.select(to);
    assert.equal(h.state.robotMode, to);
    assert.deepEqual(h.controlBodies(), [{ action: 'stop' }], `to ${to}`);
    assert.equal(h.state.controlRunning, false); assert.equal(h.heartbeat.on, false);
  }
});

test('switching into Mode 7 from a running mode stops that mode and does not start AprilTag mode', async () => {
  for (const from of [1, 2, 3, 4, 5, 6]) {
    const h = harness({ robotMode: from });
    await h.controller.start();
    h.api.length = 0;
    await h.controller.select(7);
    assert.equal(h.state.robotMode, 7, `from ${from}`);
    assert.deepEqual(h.controlBodies(), [{ action: 'stop' }], `from ${from}`);
    assert.equal(h.state.controlRunning, false); assert.equal(h.heartbeat.on, false);
  }
});

test('Reset and Reboot still stop Mode 7 through the existing lifecycle', async () => {
  for (const op of ['mode-reset', 'confirm-reboot']) {
    const h = harness();
    await h.controller.start();
    h.api.length = 0;
    await h.controller.operation(op);
    assert.deepEqual(h.controlBodies(), [{ action: op === 'mode-reset' ? 'reset' : 'reboot' }], op);
    assert.equal(h.state.controlRunning, false); assert.equal(h.heartbeat.on, false);
  }
});

test('Mode 7 tracking / LAB operations are ignored: nothing is sent', async () => {
  const h = harness();
  await h.controller.start();
  h.api.length = 0; h.commands.length = 0;
  for (const op of ['mode-target', 'mode-lab-apply', 'mode-lab-save']) await h.controller.operation(op);
  assert.deepEqual(h.api, []); assert.deepEqual(h.commands, []);
});

test('demo Start / Stop Task for Mode 7 simulate LoadFunc(7) and stand_slow, with no head or tag RPC', async () => {
  const commands = [];
  const state = { demo: true, page: 'control', robotMode: 7, controlMethod: 'pc', controlRunning: false, busy: false, revision: 0, recovery: { enabled: true } };
  const controller = createModeController({ state, render: () => {}, toast: () => {}, openEditor: () => {},
    runWrite: async (l, task) => task(() => {}), command: async (m, p = []) => { commands.push([m, p]); return []; },
    api: async () => { throw new Error('no gateway in demo'); },
    releaseBody: () => {}, stopHead: () => {}, centerHead: async () => { commands.push(['centerHead', []]); }, startHeartbeat: () => {}, stopHeartbeat: () => {} });
  await controller.start();
  assert.deepEqual(commands.map(([m]) => m), ['StopFunc', 'StopActionGroup', 'UnloadFunc', 'LoadFunc', 'StartFunc']);
  assert.deepEqual(commands.find(([m]) => m === 'LoadFunc')[1], [7]);
  commands.length = 0;
  await controller.stop();
  assert.deepEqual(commands, [['StopFunc', []], ['StopActionGroup', ['stopActionGroup']], ['UnloadFunc', []], ['RunActionFrom', ['ActionGroups', 'stand_slow', 1]]]);
});
