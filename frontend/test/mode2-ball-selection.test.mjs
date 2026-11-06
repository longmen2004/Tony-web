// Mode 2 Manual / Automatic ball selection: draft state, Find ball replies, stale-result
// rejection, invalidation, Apply contract and letterbox-aware click mapping.
// Everything is simulated: the gateway call is a fake `api`, robot commands a fake `command`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { control } from '../public/pages/control.mjs';
import { modeSettings, kickBallSettings, ballOverlay } from '../public/components/mode-settings.mjs';
import { createModeController } from '../public/controls/mode-controller.mjs';
import {
  createBallSelection, freshBallSelection, clearBallSelection, selectedPoint, applyBlocker,
  contentBox, clickToPoint, CANDIDATE_MAX_AGE_MS, noMatchText
} from '../public/controls/ball-selection.mjs';
import { createDemo } from '../public/demo.mjs';

const tick = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
const text = html => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const found = (x, y) => ({ found: true, frame: { width: 640, height: 480 }, candidate: { x, y, center: { x, y }, bounds: { left: x - .05, top: y - .05, right: x + .05, bottom: y + .05 } } });

function setup(extra = {}) {
  const demo = createDemo();
  const state = { demo: false, robot: { id: 'R1', ip: '10.0.0.9', status: 'online' }, hardware: demo.hardware, catalog: [], positions: [], recovery: { enabled: false },
    page: 'control', robotMode: 2, controlMethod: 'pc', controlRunning: true, modeOwned: true, busy: false, epoch: 1, revision: 0,
    preview: true, streamUrl: 'http://10.0.0.9:8080/?action=stream', cameraError: false, ballSelection: freshBallSelection(), ...extra };
  const calls = [], apiCalls = [], toasts = [], timers = [];
  let clock = 1000, renders = 0;
  let reply = () => found(.7, .3);
  const selection = createBallSelection({
    state, render: () => { renders++; }, toast: message => toasts.push(message), now: () => clock,
    setTimer: (fn, ms) => timers.push([fn, ms]),
    api: async (path, options) => { apiCalls.push([path, JSON.parse(options.body)]); return reply(); }
  });
  const controller = createModeController({
    state, render: () => {}, toast: message => toasts.push(message), openEditor: () => {}, closeEditor: () => {},
    releaseBody: () => {}, stopHead: () => {}, centerHead: async () => {}, startHeartbeat: () => {}, stopHeartbeat: () => {},
    invalidateSelection: () => selection.invalidate(), selectionApplied: point => selection.applied(point), now: () => clock,
    readNumber: id => id === 'mode-threshold' ? 0.3 : NaN,
    runWrite: async (_label, task) => { await task(() => {}); },
    command: async (method, params = []) => { calls.push([method, params]); return method === 'GetRGBValue' ? [200, 30, 20] : []; },
    api: async (path, options) => { calls.push(['control', JSON.parse(options.body).action]); return {}; }
  });
  return { state, selection, controller, calls, apiCalls, toasts, timers, setReply: fn => { reply = fn; }, advance: ms => { clock += ms; }, renders: () => renders };
}

// ---------- Manual ----------

test('Manual: Select ball arms, a click picks a draft point, Clear removes it; nothing is sent', () => {
  const { state, selection, calls, apiCalls } = setup();
  assert.equal(selection.pick({ x: .3, y: .4 }), false, 'a click before Select ball is ignored');
  assert.equal(selectedPoint(state.ballSelection), null);
  selection.arm();
  assert.equal(state.ballSelection.armed, true);
  assert.match(text(kickBallSettings(state)), /Click the center of the ball in the camera view/);
  assert.match(control(state), /control-camera-view selecting/);
  assert.equal(selection.pick({ x: .3, y: .4 }), true);
  assert.equal(state.ballSelection.armed, false, 'one click per Select ball');
  assert.deepEqual(selectedPoint(state.ballSelection), { x: .3, y: .4 });
  const html = kickBallSettings(state);
  assert.match(html, /id="mode-target-x"[^>]*value="0.30"/); assert.match(html, /id="mode-target-y"[^>]*value="0.40"/);
  assert.match(text(html), /Selected point: X 0\.30 · Y 0\.40\. Nothing is sent until Apply/);
  assert.match(ballOverlay(state), /class="ball-marker" style="left:30\.00%;top:40\.00%"/);
  selection.clear();
  assert.equal(selectedPoint(state.ballSelection), null);
  assert.deepEqual(calls, []); assert.deepEqual(apiCalls, [], 'Manual never calls the gateway');
});

test('Manual: the point survives unrelated renders and typing both coordinates counts', () => {
  const { state, selection } = setup();
  selection.arm(); selection.pick({ x: .25, y: .75 });
  for (let i = 0; i < 3; i++) kickBallSettings(state); // re-renders read state only
  assert.deepEqual(selectedPoint(state.ballSelection), { x: .25, y: .75 });
  selection.type(.6, NaN);
  assert.equal(selectedPoint(state.ballSelection), null, 'half a coordinate is no selection');
  selection.type(.6, .1);
  assert.deepEqual(selectedPoint(state.ballSelection), { x: .6, y: .1 });
  selection.type(1.4, .1);
  assert.equal(selectedPoint(state.ballSelection), null, 'out of range is no selection');
});

test('Select and Find need a started mode with a camera frame', () => {
  for (const extra of [{ controlRunning: false }, { preview: false }, { cameraError: true }, { streamUrl: null }]) {
    const { state, selection, toasts, apiCalls } = setup(extra);
    selection.arm();
    assert.equal(state.ballSelection.armed, false, JSON.stringify(extra));
    state.ballSelection.method = 'auto';
    selection.find();
    assert.deepEqual(apiCalls, []); assert.equal(toasts.length, 2);
  }
  const idle = kickBallSettings(setup({ controlRunning: false }).state);
  assert.match(idle, /data-op="ball-select"[^>]*disabled/);
});

// ---------- Automatic ----------

test('Automatic: Find ball posts only the color and shows the returned point and box', async () => {
  const { state, selection, apiCalls, calls, timers } = setup();
  assert.equal(selection.setMethod('auto'), false, 'method is locked while running');
  state.controlRunning = false; state.modeOwned = false;
  assert.equal(selection.setMethod('auto'), true);
  assert.equal(selection.setColor('green'), true);
  state.controlRunning = true; state.modeOwned = true;
  await selection.find();
  assert.deepEqual(apiCalls, [['/api/robots/R1/ball-candidate', { color: 'green' }]]);
  assert.deepEqual(selectedPoint(state.ballSelection, 1000), { x: .7, y: .3 }, 'the returned point, not a fixed center');
  const html = kickBallSettings(state);
  assert.match(text(html), /Candidate found: X 0\.70 · Y 0\.30/);
  assert.match(html, /id="mode-target-x"[^>]*value="0.70"[^>]*readonly/);
  assert.match(ballOverlay(state), /class="ball-box" style="left:65\.00%;top:25\.00%;width:10\.00%;height:10\.00%"/);
  assert.match(ballOverlay(state), /data-frame-width="640" data-frame-height="480"/);
  assert.equal(timers.length, 1, 'one expiry timer, no polling loop');
  assert.deepEqual(calls, [], 'Find sends no robot command');
});

test('Automatic: no match, ambiguity and gateway errors leave Apply disabled', async () => {
  const cases = [
    [() => ({ found: false, reason: 'none' }), /No matching ball found/],
    [() => ({ found: false, reason: 'ambiguous', count: 2 }), /2 similar red round shapes/],
    [() => { throw new Error('The camera did not send a snapshot within 4 s'); }, /Find ball failed: The camera did not send a snapshot/],
    [() => ({ found: true, candidate: { x: 'a' } }), /does not understand/]
  ];
  for (const [reply, pattern] of cases) {
    const { state, selection, setReply } = setup({ ballSelection: { ...freshBallSelection(), method: 'auto' } });
    setReply(reply);
    await selection.find();
    assert.equal(selectedPoint(state.ballSelection), null);
    assert.match(text(kickBallSettings(state)), pattern);
    assert.match(kickBallSettings(state), /data-op="mode-target"[^>]*disabled/);
  }
  assert.match(noMatchText({ reason: 'no-solid-interior' }, 'blue'), /no solid blue area/);
});

test('a candidate expires; Apply then asks for Find again', async () => {
  const { state, selection, timers, advance } = setup({ ballSelection: { ...freshBallSelection(), method: 'auto' } });
  await selection.find();
  assert.equal(applyBlocker(state, 1000), '');
  assert.equal(applyBlocker(state, 1000 + CANDIDATE_MAX_AGE_MS + 1), 'The candidate is too old. Press Find ball again.');
  advance(CANDIDATE_MAX_AGE_MS + 100); timers[0][0]();
  assert.equal(state.ballSelection.auto.status, 'expired');
  assert.match(text(kickBallSettings(state)), /expired\. Press Find ball again/);
});

test('late Find replies are ignored after Stop, color change, robot change or a newer Find', async () => {
  for (const change of ['stop', 'color', 'robot', 'newer', 'clear']) {
    const { state, selection, controller, setReply } = setup({ ballSelection: { ...freshBallSelection(), method: 'auto' } });
    const pending = deferred();
    setReply(() => pending.promise);
    const first = selection.find();
    await tick();
    if (change === 'stop') await controller.stop();
    if (change === 'color') { state.controlRunning = false; state.modeOwned = false; selection.setColor('blue'); state.controlRunning = true; }
    if (change === 'robot') state.epoch++;
    if (change === 'clear') selection.clear();
    if (change === 'newer') { state.ballSelection.auto.status = 'idle'; setReply(() => ({ found: false, reason: 'none' })); await selection.find(); }
    pending.resolve(found(.2, .8));
    await first;
    assert.equal(selectedPoint(state.ballSelection, 1000), null, change);
  }
});

// ---------- Invalidation and Apply ----------

test('Stop, Start, mode change and robot reset clear the selection', async () => {
  for (const op of ['stop', 'start', 'select']) {
    const { state, selection, controller } = setup();
    selection.arm(); selection.pick({ x: .3, y: .3 });
    if (op === 'stop') await controller.stop();
    if (op === 'start') { state.controlRunning = false; await controller.start(); }
    if (op === 'select') await controller.select(5);
    assert.equal(selectedPoint(state.ballSelection), null, op);
  }
  const reset = clearBallSelection({ ...freshBallSelection({ method: 'auto', color: 'blue' }), auto: { status: 'found', candidate: { x: .1, y: .1 }, receivedAt: 1 } });
  assert.equal(reset.method, 'auto'); assert.equal(reset.color, 'blue'); assert.equal(selectedPoint(reset, 1), null);
});

test('Apply sends the picked point: SetPoint(2,[x,y]) then SetThreshold(2,0.3); a new point needs a new pick', async () => {
  const { state, selection, controller, calls } = setup({ ballSelection: { ...freshBallSelection(), method: 'auto', color: 'red' } });
  await controller.operation('mode-target');
  assert.deepEqual(calls, [], 'blocked without a candidate');
  await selection.find();
  await controller.operation('mode-target');
  assert.deepEqual(calls, [['SetPoint', [2, [.7, .3]]], ['SetThreshold', [2, .3]], ['GetRGBValue', [2]]]);
  assert.equal(selectedPoint(state.ballSelection), null, 'the candidate is used up');
  assert.match(text(kickBallSettings(state)), /Target applied at X 0\.70 · Y 0\.30/);
  calls.length = 0;
  await controller.operation('mode-target');
  assert.deepEqual(calls, [], 'no second Apply of an old point');
});

test('Apply with a stale candidate sends nothing', async () => {
  const { selection, controller, calls, advance, toasts } = setup({ ballSelection: { ...freshBallSelection(), method: 'auto' } });
  await selection.find();
  advance(CANDIDATE_MAX_AGE_MS + 1);
  await controller.operation('mode-target');
  assert.deepEqual(calls, []); assert.match(toasts.at(-1), /too old/);
});

test('method and color radios are disabled while running, with the reason', () => {
  const html = kickBallSettings(setup({ ballSelection: { ...freshBallSelection(), method: 'auto' } }).state);
  assert.match(html, /name="ball-method" value="manual"[^>]*disabled/);
  assert.match(html, /name="ball-color" value="red" checked disabled/);
  assert.match(text(html), /Stop Mode 2 to change the method or color/);
  const idle = kickBallSettings(setup({ controlRunning: false, modeOwned: false, ballSelection: { ...freshBallSelection(), method: 'auto' } }).state);
  assert.ok(!/name="ball-method"[^>]*disabled/.test(idle));
  for (const color of ['red', 'green', 'blue']) assert.match(idle, new RegExp(`name="ball-color" value="${color}"`));
  assert.match(text(idle), /color matching, not object recognition/);
});

test('the demo candidate is labelled as simulated', async () => {
  const { state, selection } = setup({ demo: true, streamUrl: null, ballSelection: { ...freshBallSelection(), method: 'auto' } });
  const demoSelection = createBallSelection({ state, render: () => {}, toast: () => {}, demoCandidate: async () => ({ ...found(.4, .5), demo: true }) });
  await demoSelection.find();
  assert.match(text(kickBallSettings(state)), /demo: simulated, no real picture/);
  assert.match(ballOverlay(state), /Demo candidate/);
  assert.ok(selection);
});

// ---------- Mapping ----------

test('click mapping respects object-fit: contain letterboxing', () => {
  // 800 x 450 box showing a 640 x 480 picture: 600 px wide, 100 px bars left and right.
  const rect = { left: 10, top: 20, width: 800, height: 450 };
  assert.deepEqual(contentBox(rect, 640, 480), { left: 100, top: 0, width: 600, height: 450 });
  assert.deepEqual(clickToPoint(rect, 640, 480, 10 + 100 + 300, 20 + 225), { x: .5, y: .5 });
  assert.deepEqual(clickToPoint(rect, 640, 480, 10 + 100 + 150, 20 + 45), { x: .25, y: .1 });
  assert.equal(clickToPoint(rect, 640, 480, 10 + 50, 20 + 200), null, 'click on the black bar');
  // Unknown picture size (demo placeholder): the whole box.
  assert.deepEqual(clickToPoint(rect, 0, 0, 10 + 400, 20 + 45), { x: .5, y: .1 });
});

// ---------- Other modes unchanged ----------

test('Mode 5 Apply still reads its fields; Mode 1 and others get no ball selection', async () => {
  const { state, calls } = setup({ robotMode: 5 });
  const controller = createModeController({
    state, render: () => {}, toast: () => {}, openEditor: () => {}, closeEditor: () => {}, releaseBody: () => {}, stopHead: () => {},
    centerHead: async () => {}, startHeartbeat: () => {}, stopHeartbeat: () => {},
    readNumber: id => ({ 'mode-target-x': .5, 'mode-target-y': .5, 'mode-threshold': .3 })[id],
    runWrite: async (_l, task) => { await task(() => {}); }, command: async (m, p = []) => { calls.push([m, p]); return []; }
  });
  await controller.operation('mode-target');
  assert.deepEqual(calls.slice(0, 2), [['SetPoint', [5, [.5, .5]]], ['SetThreshold', [5, .3]]]);
  for (const id of [1, 3, 5, 9, 13]) {
    const html = control({ ...setup().state, robotMode: id });
    assert.ok(!html.includes('ball-method') && !html.includes('data-ball-overlay') && !html.includes('data-op="ball-'), `mode ${id}`);
  }
  assert.ok(!modeSettings({ robotMode: 5, controlRunning: true }).includes('ball-'));
});
