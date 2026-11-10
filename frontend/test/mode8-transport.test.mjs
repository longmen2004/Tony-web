// Mode 8 "Autonomous Transport": the dedicated Control rail, the exact Start / Stop Task lifecycle it
// reuses (controls/mode-controller.mjs), the honesty of what it claims, and the fact that fall
// recovery does not cover it. Everything is simulated. No request leaves the test process.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { control } from '../public/pages/control.mjs';
import { modeSettings } from '../public/components/mode-settings.mjs';
import { transportGuide, TRANSPORT_ROUTES } from '../public/components/transport.mjs';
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
    recovery: { enabled: true, supported_modes: [1, 2, 3, 4] }, page: 'control', robotMode: 8, controlMethod: 'pc',
    controlRunning: false, ...extra };
}
const page = extra => control(pageState(extra));
const offline = { demo: false, robot: { status: 'offline' }, hardware: null };

// Live (non-demo) controller. Records every robot RPC (command) and gateway request (api).
// gate[name] holds a request open until the test releases it.
function harness({ robotMode = 8, gate = {} } = {}) {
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

// Nothing Mode 8 does may use a colour, tag, LAB, target, head, action or recovery RPC. The Pi
// starts Mode 8 itself (the gateway sends LoadFunc / StartFunc) and runs its own action groups.
const FORBIDDEN_RPCS = ['SetPoint', 'SetThreshold', 'GetRGBValue', 'SetLABValue', 'SaveLABValue', 'GetLABValue',
  'SetColor', 'SetTargetColor', 'SetTag', 'SetTarget', 'SetTransport', 'GetTransportStatus',
  'centerHead', 'CenterHead', 'set_pwm_servo', 'RunActionFrom', 'RunActionWithSpeed', 'RunAction', 'LoadFunc', 'StartFunc',
  'SetAutoStandUp', STATUS_METHOD, APPROVAL_METHODS.approve, APPROVAL_METHODS.decline];

// ---------- Render ----------

test('Mode 8 shows the large live camera, the global bar and a dedicated Transport rail', () => {
  const html = page();
  assert.ok(html.includes('control-camera-view'), 'large live camera stays');
  assert.ok(html.includes('data-op="start-preview"'), 'existing camera component, with Start camera');
  for (const op of ['mode-start', 'mode-stop', 'confirm-auto', 'confirm-reboot']) assert.ok(html.includes(`data-op="${op}"`), op);
  assert.match(html, /class="mode-settings transport-guide"/);
  assert.match(html, /<h3 id="transport-title">Autonomous Transport<\/h3>/);
  assert.match(html, /<button class="button primary" data-op="mode-start"[^>]*>.*Start Transport<\/button>/);
  assert.match(html, /transport-actions">[\s\S]*data-op="mode-stop"[^>]*>■ Stop Task<\/button>/);
  assert.equal(robotModes.find(m => m.id === 8).description, 'The robot carries red, green and blue blocks to AprilTag 1, 2 and 3 by itself.');
});

test('the camera stays live in Mode 8: a started live stream renders as the camera image', () => {
  const html = control({ ...pageState({ demo: false, robot: { id: 'R1', ip: '192.168.0.205', status: 'online' }, hardware: {} }),
    controlRunning: true, preview: true, streamUrl: 'http://192.168.0.205:8080/?action=stream' });
  assert.match(html, /<img id="camera-feed" src="http:\/\/192\.168\.0\.205:8080\/\?action=stream"/);
  assert.match(html, /Transport · function output/);
});

test('colour cards show exactly red → Tag 1, green → Tag 2, blue → Tag 3 (tag36h11), as information only', () => {
  assert.deepEqual(TRANSPORT_ROUTES.map(({ color, tagId }) => [color, tagId]), [['red', 1], ['green', 2], ['blue', 3]]);
  assert.ok(Object.isFrozen(TRANSPORT_ROUTES) && TRANSPORT_ROUTES.every(Object.isFrozen));
  const rail = transportGuide(pageState());
  const cards = [...rail.matchAll(/<li class="transport-card" data-color="(\w+)" data-tag-id="(\d)">([\s\S]*?)<\/li>/g)]
    .map(m => [m[1], Number(m[2]), text(m[3]).trim()]);
  assert.deepEqual(cards, [['red', 1, 'Red block → Tag ID 1'], ['green', 2, 'Green block → Tag ID 2'], ['blue', 3, 'Blue block → Tag ID 3']]);
  assert.match(text(rail), /Tag family: tag36h11\. The colours and tags cannot be changed from this page\./);
  assert.ok(!/data-op=|<input|<select|<button/.test(rail.slice(rail.indexOf('transport-cards'), rail.indexOf('transport-other'))), 'cards are not controls');
});

test('preparation checklist covers area, posture, calibration, blocks, tags and supervision', () => {
  const rail = transportGuide(pageState());
  const list = text(rail.slice(rail.indexOf('transport-checklist'), rail.indexOf('</ul>', rail.indexOf('transport-checklist'))));
  for (const item of [/large, clear, flat area/, /standing upright/, /camera is calibrated and the red, green and blue LAB colour profiles are saved/,
    /Red, green and blue sponge blocks/, /tag36h11 AprilTags ID 1, ID 2 and ID 3 are printed clearly, placed flat and safely/,
    /supervises the robot the whole time and can reach ■ Stop Task/])
    assert.match(list, item);
});

test('intended workflow is ordered and labelled as intended, not as live progress', () => {
  const rail = transportGuide(pageState());
  const steps = [...rail.slice(rail.indexOf('transport-steps')).matchAll(/<li>([\s\S]*?)<\/li>/g)].slice(0, 6).map(m => text(m[1]));
  assert.equal(steps.length, 6);
  assert.match(steps[0], /nearest red, green or blue block, scanning with its head/);
  assert.match(steps[1], /Walk, turn and side-step/);
  assert.match(steps[2], /Pick the block up/);
  assert.match(steps[3], /red → ID 1, green → ID 2, blue → ID 3/);
  assert.match(steps[4], /Put the block down/);
  assert.match(steps[5], /may start again/);
  assert.match(text(rail), /What the robot is meant to do/);
  assert.match(text(rail), /The page cannot show which step the robot is on\./);
});

test('status text is truthful for each state and never claims progress or completion', () => {
  assert.match(text(page()), /Not running\. Finish the checklist, then press Start Transport to run Mode 8 on the robot\./);
  assert.match(text(page({ busy: true })), /Request in progress/);
  assert.match(text(page({ controlRunning: true })), /Started: Mode 8 is running on the robot\. .*this page receives no colour, step or progress results/);
  assert.match(text(page({ controlRunning: true, preview: true, cameraError: true })), /camera stream is unavailable\. Transport may still be running on the robot: press Stop Task/);
  assert.match(text(page(offline)), /Not connected/);
  assert.match(text(page({ controlRunning: true })), /Transport started/, 'button label shows the running state');
  for (const extra of [{}, { controlRunning: true }, { busy: true }, offline]) {
    const status = transportGuide(pageState(extra)).match(/<p id="transport-status"[^>]*>([\s\S]*?)<\/p>/)[1];
    assert.doesNotMatch(status, /deliver(ed|ing)|complete|finished|carrying|picked|placed|\d+\s*%|\d+\s*(of|\/)\s*\d+|current colou?r|searching for (red|green|blue)/i, JSON.stringify(extra));
  }
});

test('Start is disabled while running, busy or disconnected; Stop Task stays available whenever connected', () => {
  const start = html => html.match(/<button class="button primary" data-op="mode-start"[^>]*>/g);
  assert.ok(start(page()).every(b => !b.includes('disabled')));
  for (const extra of [{ controlRunning: true }, { busy: true }, offline])
    assert.ok(start(page(extra)).every(b => b.includes('disabled')), JSON.stringify(extra));
  const stop = transportGuide(pageState({ busy: true, controlRunning: true })).match(/<button class="mode-stop" data-op="mode-stop"[^>]*>/)[0];
  assert.ok(!stop.includes('disabled'), 'Stop Task is never blocked by a request in progress');
  assert.match(transportGuide(pageState(offline)), /data-op="mode-stop" disabled/);
});

test('prominent warning: autonomous whole-body and arm movement, repeated cycles, software stop', () => {
  const rail = transportGuide(pageState());
  const warning = text(rail.match(/<p class="transport-warning" role="note">([\s\S]*?)<\/p>/)[1]);
  assert.match(warning, /The robot moves its whole body and arms by itself\./);
  assert.match(warning, /walks, turns, side-steps, scans with its head, bends and grips without asking/);
  assert.match(warning, /may start another cycle instead of stopping/);
  assert.match(warning, /Stop Task is a software stop, not an instant emergency stop/);
  assert.ok(rail.indexOf('transport-warning') < rail.indexOf('transport-actions'), 'warning shown before the Start button');
});

test('the Pi-side AprilTag limitation is stated briefly, as a robot software limitation, not a web error', () => {
  const rail = transportGuide(pageState());
  const note = text(rail.match(/<p id="transport-limitation"[^>]*>([\s\S]*?)<\/p>/)[1]);
  assert.match(note, /Delivery to the tag is not verified\./);
  assert.match(note, /known limitation in the robot's own software \(Transport\.py on the Pi\), not a website error/);
  assert.match(note, /may pick up a block but not finish the delivery/);
  assert.ok(note.length < 400, 'brief');
  for (const extra of [{}, { controlRunning: true }]) {
    const t = text(transportGuide(pageState(extra)));
    assert.doesNotMatch(t, /delivery (is )?(verified|confirmed|works)|delivered successfully|end-to-end (delivery )?(verified|works)/i);
  }
  assert.doesNotMatch(rail, /class="[^"]*\berror\b/, 'not styled as a website error');
});

test('Mode 8 invents no settings, telemetry or extra operations, and states the API limits', async () => {
  const html = page({ controlRunning: true });
  for (const forbidden of ['<input', '<select', 'data-op="mode-target"', 'data-op="ball-', 'data-op="line-', 'data-op="walk"', 'data-head=', 'data-control-method', 'mode-lab', 'recovery-approval', '<progress', 'role="progressbar"'])
    assert.ok(!html.includes(forbidden), forbidden);
  const rail = transportGuide(pageState({ controlRunning: true }));
  const ops = [...rail.matchAll(/data-op="([^"]+)"/g)].map(m => m[1]);
  assert.deepEqual([...new Set(ops)].sort(), ['mode-start', 'mode-stop'], 'only the existing lifecycle operations');
  for (const op of ops) assert.ok(modeOperations.includes(op), `${op} is handled by the mode controller`);
  assert.match(text(rail), /does not send results \(colour, step, progress or "finished"\) to this page/);
  assert.match(text(rail), /no settings on this page.*cannot pick a colour, run one colour only, or change which tag each colour goes to/);
  // The component is HTML only: it never talks to the robot or the gateway.
  const source = await readFile(new URL('../public/components/transport.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /\b(command|api|requestApi|fetch|setInterval|setTimeout)\s*\(/);
});

test('the Transport rail stays out of every other mode; Modes 1-7 rails are unchanged', () => {
  for (let id = 1; id <= 18; id++) assert.equal(modeSettings({ robotMode: id }).includes('transport-guide'), id === 8, `mode ${id}`);
  assert.match(page({ robotMode: 1 }), /data-control-method="pc"/);
  assert.match(page({ robotMode: 2 }), /kick-ball/);
  assert.match(page({ robotMode: 3 }), /gesture-guide/);
  assert.match(page({ robotMode: 4 }), /line-guide/);
  assert.match(page({ robotMode: 5 }), /data-op="mode-target"/, 'Mode 5 keeps its generic tracking target');
  assert.match(page({ robotMode: 6 }), /face-guide/);
  assert.match(page({ robotMode: 7 }), /tag-guide/);
  assert.ok(modeSettings({ robotMode: 9 }).includes('data-op="mode-lab-save"'), 'Mode 9 LAB settings unchanged');
});

// ---------- Fall recovery is not supported ----------

test('a prominent notice says AUTO stand up does not cover Mode 8 (Pi recovery is Modes 1-4 only)', () => {
  for (const [recovery, now] of [[{ enabled: true, supported_modes: [1, 2, 3, 4] }, 'On'], [{ enabled: false }, 'Off'], [null, 'unavailable']]) {
    const html = page({ recovery });
    assert.match(html, /<div id="transport-recovery-notice" class="transport-recovery" role="alert"><strong>AUTO stand up does not cover Transport\.<\/strong>/);
    assert.match(text(html), new RegExp(`Pi fall recovery currently supports Mode 1, Mode 2, Mode 3 and Mode 4 only\\. Even with the global AUTO stand up setting On \\(now: ${now}\\), the robot will not stand up by itself if it falls during Mode 8\\.`));
    assert.match(text(html), /press ■ Stop Task , then stand it up by hand/);
    assert.ok(html.includes('data-op="confirm-auto"'), 'the global AUTO stand up control stays visible');
  }
  const rail = transportGuide(pageState());
  assert.ok(rail.indexOf('transport-recovery-notice') < rail.indexOf('transport-status') && rail.indexOf('transport-recovery-notice') < rail.indexOf('transport-steps'));
});

test('Mode 8 is never followed by recovery: no polling, approve/decline or input lock', async () => {
  assert.deepEqual(RECOVERY_MODES, [1, 2, 3, 4]);
  assert.ok(!RECOVERY_MODES.includes(8));
  assert.equal(recoveryOwned({ robotMode: 8, controlRunning: true, modeOwned: true }), false);
  const commands = [], dialogs = [];
  const state = { page: 'control', robotMode: 8, controlRunning: true, modeOwned: true, demo: true, catalog: [], recovery: null };
  const monitor = createRecoveryMonitor({ state, render: () => {}, toast: () => {}, releaseInputs: () => {},
    openDialog: () => dialogs.push('open'), closeDialog: () => {}, command: async (m, p) => { commands.push([m, p]); return null; } });
  // Even if a robot claimed Mode 8 support and an awaiting_approval phase, the page stays out of it.
  for (const phase of ['pausing', 'standing_up', 'awaiting_approval']) {
    const status = { enabled: true, phase, supported_modes: [1, 2, 3, 4, 8], recovery_id: 'c'.repeat(32), recovering: phase !== 'awaiting_approval',
      awaiting_approval: phase === 'awaiting_approval', controls_held: true, last_decision: null };
    state.recovery = status;
    assert.equal(monitor.apply(status), false, phase);
  }
  await tick();
  assert.equal(state.recoveryLock, false);
  assert.deepEqual(dialogs, []);
  assert.deepEqual(commands, [], 'no GetAutoStandUpStatus / ApproveRecovery / DeclineRecovery or any other RPC');
  // The Mode 8 rail itself has no recovery approval controls.
  assert.doesNotMatch(transportGuide(pageState({ controlRunning: true })), /data-op="recovery-/);
});

// ---------- Exact lifecycle ----------

test('Start Transport sends exactly one gateway start for mode 8, opens the camera and starts the heartbeat', async () => {
  const h = harness();
  await h.controller.operation('mode-start'); // the data-op on the rail button
  assert.deepEqual(h.errors, []);
  assert.deepEqual(h.api, [
    ['POST', '/api/robots/R1/control', { action: 'start', mode: 8, method: 'pc' }],
    ['GET', '/api/robots/R1/program-status', null]
  ]);
  assert.deepEqual(h.commands, [['GetCameraStreamUrl', []]], 'the only robot RPC is the camera address read');
  for (const method of FORBIDDEN_RPCS) assert.ok(!h.commands.some(([m]) => m === method), method);
  assert.equal(h.state.controlRunning, true); assert.equal(h.state.modeOwned, true); assert.equal(h.state.behaviorMode, 8);
  assert.equal(h.state.preview, true); assert.equal(h.state.streamUrl, 'http://192.168.0.205:8080/?action=stream');
  assert.equal(h.heartbeat.on, true); assert.equal(h.heartbeat.starts, 1);
  assert.ok(h.toasts.includes('Transport started. The robot moves by itself and may repeat; supervise it. Mode 8 has no fall recovery.'));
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

test('Stop Task during a pending Start wins: the late reply never marks Mode 8 running or starts the heartbeat', async () => {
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

test('switching away from a running Mode 8 stops it first (plain stop, no stand) and never starts the new mode', async () => {
  for (const to of [1, 2, 3, 4, 5, 6, 7, 9]) {
    const h = harness();
    await h.controller.start();
    h.api.length = 0;
    await h.controller.select(to);
    assert.equal(h.state.robotMode, to);
    assert.deepEqual(h.controlBodies(), [{ action: 'stop' }], `to ${to}`);
    assert.equal(h.state.controlRunning, false); assert.equal(h.heartbeat.on, false);
  }
});

test('switching into Mode 8 from a running mode stops that mode and does not start Transport', async () => {
  for (const from of [1, 2, 3, 4, 5, 6, 7]) {
    const h = harness({ robotMode: from });
    await h.controller.start();
    h.api.length = 0;
    await h.controller.select(8);
    assert.equal(h.state.robotMode, 8, `from ${from}`);
    assert.deepEqual(h.controlBodies(), [{ action: 'stop' }], `from ${from}`);
    assert.equal(h.state.controlRunning, false); assert.equal(h.heartbeat.on, false);
  }
});

test('selecting Mode 8 while idle sends nothing; Start is the only way to run it', async () => {
  const h = harness({ robotMode: 1 });
  await h.controller.select(8);
  assert.equal(h.state.robotMode, 8);
  assert.deepEqual(h.controlBodies(), []);
  assert.equal(h.state.controlRunning, false); assert.equal(h.heartbeat.starts, 0);
});

test('Reset and Reboot still stop Mode 8 through the existing lifecycle', async () => {
  for (const op of ['mode-reset', 'confirm-reboot']) {
    const h = harness();
    await h.controller.start();
    h.api.length = 0;
    await h.controller.operation(op);
    assert.deepEqual(h.controlBodies(), [{ action: op === 'mode-reset' ? 'reset' : 'reboot' }], op);
    assert.equal(h.state.controlRunning, false); assert.equal(h.heartbeat.on, false);
  }
});

test('Mode 8 tracking / LAB operations are ignored: nothing is sent', async () => {
  const h = harness();
  await h.controller.start();
  h.api.length = 0; h.commands.length = 0;
  for (const op of ['mode-target', 'mode-lab-apply', 'mode-lab-save']) await h.controller.operation(op);
  assert.deepEqual(h.api, []); assert.deepEqual(h.commands, []);
});

test('demo Start / Stop Task for Mode 8 simulate LoadFunc(8) and stand_slow, with no head, colour or tag RPC', async () => {
  const commands = [];
  const state = { demo: true, page: 'control', robotMode: 8, controlMethod: 'pc', controlRunning: false, busy: false, revision: 0, recovery: { enabled: true } };
  const controller = createModeController({ state, render: () => {}, toast: () => {}, openEditor: () => {},
    runWrite: async (l, task) => task(() => {}), command: async (m, p = []) => { commands.push([m, p]); return []; },
    api: async () => { throw new Error('no gateway in demo'); },
    releaseBody: () => {}, stopHead: () => {}, centerHead: async () => { commands.push(['centerHead', []]); }, startHeartbeat: () => {}, stopHeartbeat: () => {} });
  await controller.start();
  assert.deepEqual(commands.map(([m]) => m), ['StopFunc', 'StopActionGroup', 'UnloadFunc', 'LoadFunc', 'StartFunc']);
  assert.deepEqual(commands.find(([m]) => m === 'LoadFunc')[1], [8]);
  commands.length = 0;
  await controller.stop();
  assert.deepEqual(commands, [['StopFunc', []], ['StopActionGroup', ['stopActionGroup']], ['UnloadFunc', []], ['RunActionFrom', ['ActionGroups', 'stand_slow', 1]]]);
});
