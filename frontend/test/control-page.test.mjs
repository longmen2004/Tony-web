// Tests for the redesigned Control page: layout rules, mode controller and head control.
// Everything is simulated. No request leaves the test process.
import test from 'node:test';
import assert from 'node:assert/strict';
import { control } from '../public/pages/control.mjs';
import { robotModes, activeModes, modeGroups, manualPC } from '../public/controls/modes.mjs';
import { createModeController } from '../public/controls/mode-controller.mjs';
import { createHeadControl } from '../public/controls/head-control.mjs';
import { DEFAULT_KEYBINDS, addKeybind, removeKeybind, findKeybindByCode } from '../public/controls/control-keybinds.mjs';
import { createDemo } from '../public/demo.mjs';

const tick = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };

function pageState(extra = {}) {
  const demo = createDemo();
  return { demo: true, robot: demo.robot, hardware: demo.hardware, catalog: [], positions: [], recovery: { enabled: false },
    page: 'control', robotMode: 1, controlMethod: 'pc', controlRunning: false, busy: false, ...extra };
}

// ---------- Layout ----------

test('Control page shows Mode 1 full-width without a mode sidebar; every mode keeps the camera visible', () => {
  assert.equal(robotModes.length, 18, 'all robot function IDs keep their names');
  assert.deepEqual(activeModes.map(m => m.id), [1]);
  assert.deepEqual(modeGroups.flatMap(g => g.ids), [1]);
  const mode1 = control(pageState({ robotMode: 1 }));
  assert.ok(mode1.includes('mode-layout single-mode'), 'Mode 1 uses full-width single-mode layout');
  assert.ok(!mode1.includes('class="mode-sidebar"'), 'no mode sidebar in Mode 1');
  assert.ok(!mode1.includes('data-robot-mode="2"'), 'other modes are not offered');
  for (const mode of robotModes) {
    const html = control(pageState({ robotMode: mode.id }));
    assert.ok(html.includes('control-camera-view'), `camera missing in mode ${mode.id}`);
    assert.ok(html.includes('data-op="mode-start"'), `Start missing in mode ${mode.id}`);
    assert.ok(html.includes('data-op="mode-stop"'), `Stop missing in mode ${mode.id}`);
    assert.ok(!html.includes('data-op="confirm-auto"') && !html.includes('data-op="confirm-reboot"'), 'global auto/reboot bar removed from Control');
    // Reset robot and Restart program are merged into the one Reboot system button.
    assert.ok(!html.includes('data-op="mode-reset"') && !html.includes('data-op="confirm-restart"'));
  }
});

test('mode 1 has Manual PC and Gamepad tabs with no MODE 01 card; Robot Controls shows shortcuts only in Manual PC', () => {
  const pc = control(pageState({ controlMethod: 'pc' }));
  const gamepad = control(pageState({ controlMethod: 'gamepad' }));
  for (const html of [pc, gamepad]) {
    assert.ok(html.includes('data-control-method="pc"') && html.includes('data-control-method="gamepad"'));
    assert.ok(!html.includes('MODE 01'), 'MODE 01 heading removed');
  }
  assert.ok(pc.includes('Robot Controls') && pc.includes('Move Body') && pc.includes('Slide') && pc.includes('Move Head'));
  assert.ok(pc.includes('data-op="head-center"') && pc.includes('data-op="movement-stop"'));
  assert.ok(!/step.count/i.test(pc), 'step count must be removed');
  assert.ok(!gamepad.includes('Robot Controls') && !gamepad.includes('data-op="walk"'));
  assert.ok(gamepad.includes('Physical gamepad'));
  for (const id of [2, 4, 9, 13]) assert.ok(!control(pageState({ robotMode: id })).includes('data-head='), `head controls leaked into mode ${id}`);
});

test('controls are disabled until Start, and Start is disabled while running', () => {
  const idle = control(pageState());
  assert.match(idle, /data-op="run-keybind"[^>]*disabled/);
  assert.match(idle, /data-op="mode-start"(?![^>]*disabled)/);
  const running = control(pageState({ controlRunning: true }));
  assert.match(running, /data-op="run-keybind"(?![^>]*disabled)/);
  assert.match(running, /data-op="mode-start"[^>]*disabled/);
  assert.equal(manualPC({ page: 'control', robotMode: 1, controlMethod: 'pc', controlRunning: false }), false);
  assert.equal(manualPC({ page: 'control', robotMode: 1, controlMethod: 'pc', controlRunning: true }), true);
  assert.equal(manualPC({ page: 'control', robotMode: 1, controlMethod: 'gamepad', controlRunning: true }), false);
});

test('only reliably supported mode settings are offered', () => {
  for (const id of [2, 5]) assert.ok(control(pageState({ robotMode: id })).includes('data-op="mode-target"'));
  assert.ok(control(pageState({ robotMode: 9 })).includes('data-op="mode-lab-save"'));
  const line = control(pageState({ robotMode: 4 }));
  assert.ok(!line.includes('mode-target') && !line.includes('mode-threshold'), 'line following setters are unreliable');
  for (const id of [3, 6, 7, 8, 10, 11, 12, 13, 14, 15, 16, 17, 18]) assert.ok(!control(pageState({ robotMode: id })).includes('<input'), `mode ${id} should have no settings`);
});

test('Control page removes AUTO stand up and Reboot bar', () => {
  const html = control(pageState({ recovery: { enabled: true } }));
  assert.ok(!html.includes('data-op="confirm-auto"'));
  assert.ok(!html.includes('data-op="confirm-reboot"'));
  assert.ok(!html.includes('id="auto-standup"'));
});

// ---------- Mode controller ----------

// A small copy of app.js runWrite: one request at a time, Stop may interrupt.
function harness({ demo = true, gate = {}, failCenter = false, recovery = { enabled: true } } = {}) {
  const calls = [], toasts = [], errors = [], apiCalls = [];
  let heartbeat = false, editor = null;
  const state = { demo, robot: { id: 'R1', ip: '192.168.0.205' }, page: 'control', robotMode: 1, controlMethod: 'pc',
    controlRunning: false, modeOwned: false, busy: false, revision: 0, recovery, programStatus: null };
  async function runWrite(label, task, { stop = false } = {}) {
    if (state.busy && !stop) { toasts.push('busy'); return; }
    const revision = ++state.revision; state.busy = true;
    const guard = () => { if (revision !== state.revision) throw new Error('cancelled'); };
    try { await task(guard); guard(); } catch (error) { errors.push(error); }
    finally { if (revision === state.revision) state.busy = false; }
  }
  const controller = createModeController({
    state, runWrite, render: () => {}, toast: (text, kind) => toasts.push(kind === 'error' ? `error:${text}` : text),
    command: async (method, params = []) => {
      calls.push(method === 'RunActionFrom' ? `RunActionFrom:${params[1]}` : method);
      if (gate[method]) await gate[method];
      if (method === 'SetAutoStandUp') return { enabled: params[0] };
      return [];
    },
    api: async (url, options) => { apiCalls.push(JSON.parse(options?.body || '{}').action || url); return { autoStandUp: true }; },
    openEditor: (title, html, submit) => { editor = { title, html, submit }; },
    closeEditor: () => {},
    releaseBody: () => calls.push('releaseBody'), stopHead: () => calls.push('stopHead'),
    centerHead: async () => { calls.push('centerHead'); if (failCenter) throw new Error('servo busy'); },
    startHeartbeat: () => { heartbeat = true; }, stopHeartbeat: () => { heartbeat = false; }
  });
  return { state, controller, calls, toasts, errors, apiCalls, heartbeat: () => heartbeat, editor: () => editor };
}

test('selecting a mode never starts it', async () => {
  const h = harness();
  await h.controller.select(5);
  assert.equal(h.state.robotMode, 5);
  assert.equal(h.state.controlRunning, false);
  assert.ok(!h.calls.includes('LoadFunc') && !h.calls.includes('StartFunc'));
});

test('selecting another mode stops the running task first, without starting the new one', async () => {
  const h = harness();
  await h.controller.start();
  assert.equal(h.state.controlRunning, true);
  h.calls.length = 0;
  await h.controller.select(7);
  assert.equal(h.state.robotMode, 7);
  assert.equal(h.state.controlRunning, false);
  assert.ok(h.calls.includes('StopFunc') && h.calls.includes('UnloadFunc'));
  assert.ok(!h.calls.includes('StartFunc'));
  assert.equal(h.heartbeat(), false);
});

test('Start runs the selected mode, centers the head for Manual PC and keeps the heartbeat', async () => {
  const pc = harness();
  await pc.controller.start();
  assert.deepEqual(pc.errors, []);
  assert.ok(pc.calls.includes('LoadFunc') && pc.calls.includes('StartFunc') && pc.calls.includes('centerHead'));
  assert.equal(pc.heartbeat(), true);
  const vision = harness(); vision.state.robotMode = 5;
  await vision.controller.start();
  assert.ok(!vision.calls.includes('centerHead'));
});

test('a failed head centering is a warning, not a failed Start', async () => {
  const h = harness({ failCenter: true });
  await h.controller.start();
  assert.equal(h.state.controlRunning, true);
  assert.equal(h.heartbeat(), true);
  assert.ok(h.toasts.some(t => t.startsWith('error:Head centering')));
});

test('Stop during a pending Start leaves nothing marked as running', async () => {
  const load = deferred();
  const h = harness({ gate: { LoadFunc: load.promise } });
  const starting = h.controller.start();
  await tick();
  const stopping = h.controller.stop();
  load.resolve();
  await Promise.all([starting, stopping]);
  assert.equal(h.state.controlRunning, false);
  assert.equal(h.state.busy, false);
  assert.equal(h.heartbeat(), false);
});

test('Reset requests stand_slow and keeps the AUTO stand up setting', async () => {
  const h = harness({ recovery: { enabled: true } });
  await h.controller.start();
  await h.controller.reset();
  assert.ok(h.calls.includes('RunActionFrom:stand_slow'));
  assert.ok(!h.calls.includes('SetAutoStandUp'));
  assert.equal(h.state.recovery.enabled, true);
  assert.equal(h.state.controlRunning, false);
});

test('AUTO stand up and Restart program change nothing until confirmed', async () => {
  const h = harness({ demo: false, recovery: { enabled: false } });
  h.controller.operation('confirm-auto');
  assert.match(h.editor().title, /Enable AUTO stand up/);
  assert.ok(!h.calls.includes('SetAutoStandUp'));
  await h.editor().submit();
  assert.ok(h.calls.includes('SetAutoStandUp'));
  assert.equal(h.state.recovery.enabled, true);

  h.controller.operation('confirm-restart');
  assert.match(h.editor().title, /Restart robot program/);
  assert.deepEqual(h.apiCalls, []);
  await h.editor().submit();
  assert.deepEqual(h.apiCalls, ['restart']);
});

test('Reboot system changes nothing until confirmed, warns to support the robot, then sends one reboot', async () => {
  const h = harness({ demo: false });
  h.controller.operation('confirm-reboot');
  assert.match(h.editor().title, /Reboot the whole system/);
  assert.match(h.editor().html, /Hold or support the robot first/);
  assert.deepEqual(h.apiCalls, []);
  await h.editor().submit();
  assert.deepEqual(h.apiCalls, ['reboot']);
  assert.equal(h.state.controlRunning, false);
});

// ---------- Head control ----------

function headHarness({ enabled = () => true } = {}) {
  const writes = [], timers = [];
  let position = { pan: 1500, tilt: 1500 }, pending = null;
  const head = createHeadControl({
    enabled, read: () => position,
    write: async (axis, target) => { writes.push([axis, target]); if (pending) await pending.promise; },
    updated: (axis, target) => { position = { ...position, [axis]: target }; },
    schedule: fn => { timers.push(fn); return fn; }, unschedule: fn => { const i = timers.indexOf(fn); if (i >= 0) timers.splice(i, 1); }
  });
  return { head, writes, timers, position: () => position, block: () => { pending = deferred(); return pending; } };
}

test('holding a head arrow moves gradually and releasing stops it', async () => {
  const h = headHarness();
  h.head.start('left'); await tick();
  await h.timers.shift()(); await tick();
  await h.timers.shift()(); await tick();
  assert.deepEqual(h.writes, [['pan', 1520], ['pan', 1540], ['pan', 1560]]);
  await h.head.stop();
  assert.equal(h.timers.length, 0);
  assert.equal(h.head.active, false);
  h.head.start('down'); await tick();
  assert.deepEqual(h.writes.at(-1), ['tilt', 1480]);
});

test('head targets stay within PWM limits and disabled control sends nothing', async () => {
  const h = headHarness();
  h.position().pan = 2495;
  h.head.start('left'); await tick();
  assert.deepEqual(h.writes, [['pan', 2500]]);
  await h.head.stop();
  const off = headHarness({ enabled: () => false });
  off.head.start('up'); await tick();
  assert.deepEqual(off.writes, []);
});

test('head stop waits for the in-flight write so Center cannot be overtaken', async () => {
  const h = headHarness();
  const gate = h.block();
  h.head.start('up'); await tick();
  let stopped = false;
  const stopping = h.head.stop().then(() => { stopped = true; });
  await tick();
  assert.equal(stopped, false);
  gate.resolve(); await stopping;
  assert.equal(stopped, true);
  assert.equal(h.timers.length, 0, 'no further step after release');
});

test('Manual PC provides Walking speed popover (0.0–1.0) in the camera header', () => {
  const closed = control(pageState({ controlRunning: true, ikSpeedOpen: false }));
  assert.ok(!closed.includes('data-speed='), 'no speed profile buttons');
  assert.ok(!/>Slow\b|>Fast\b/.test(closed));
  assert.ok(!closed.includes('id="walking-speed-panel"'), 'no inline walking speed panel in Manual PC');
  assert.ok(closed.includes('data-op="ik-speed-toggle"'), 'settings button in camera header');
  assert.ok(!closed.includes('id="ik-speed-popover"'), 'popover hidden until opened');

  const open = control(pageState({ controlRunning: true, ikSpeedOpen: true }));
  assert.ok(open.includes('id="ik-speed-popover"'));
  assert.equal(open.match(/data-ik-speed-range="/g).length, 6);
  assert.ok(open.includes('data-op="ik-speed-save-all"'));
  assert.ok(open.includes('0.0–1.0'));
});

test('custom keybinds: add, reject reserved keys, find by code, remove, and render in Robot Controls without inline styles', () => {
  const bad = addKeybind(DEFAULT_KEYBINDS, { key: 'w', action: 'cross_hurdle' });
  assert.ok(bad.error, 'W is reserved for movement');
  const added = addKeybind(DEFAULT_KEYBINDS, { key: '1', action: 'cross_hurdle', label: 'cross_hurdle' });
  assert.equal(added.error, null);
  assert.equal(findKeybindByCode(added.list, 'Digit1')?.action, 'cross_hurdle');

  const pc = control(pageState({ controlMethod: 'pc', controlRunning: true, controlKeybinds: added.list, carryMode: { enabled: true } }));
  assert.ok(pc.includes('Robot Controls') && pc.includes('Custom Actions') && pc.includes('+ Bind Action'));
  assert.ok(pc.includes('<kbd>I</kbd><span>Keep Up</span>') && pc.includes('<kbd>1</kbd><span>cross_hurdle</span>'));
  assert.ok(pc.includes('Carry ON'));
  assert.ok(!pc.includes('style="'), 'strict CSP: no inline style attributes');

  const afterRemove = removeKeybind(added.list, added.entry.id);
  assert.equal(findKeybindByCode(afterRemove, 'Digit1'), null);

  const gp = control(pageState({ controlMethod: 'gamepad', controlRunning: true, carryMode: { enabled: true } }));
  assert.ok(gp.includes('data-op="carry-keep-up"') && gp.includes('data-op="carry-keep-down"') && gp.includes('data-op="kick-left-shot"') && gp.includes('data-op="kick-right-shot"'));
  assert.ok(!gp.includes('style="'), 'strict CSP: no inline style attributes');
});

test('Mode 5 Color tracking renders compact single bar with swatch, threshold slider, pin overlay, and no inline styles', () => {
  const idle = control(pageState({ robotMode: 5, controlRunning: false }));
  assert.ok(idle.includes('class="m5-bar"'));
  assert.match(idle, /id="mode-threshold"[^>]*type="range"/);
  assert.ok(idle.includes('id="mode-target-x"') && idle.includes('id="mode-target-y"'));
  assert.match(idle, /data-op="mode-target"[^>]*disabled/);
  assert.ok(!idle.includes('style="'), 'strict CSP: no inline style attributes');

  const tracking = control(pageState({ robotMode: 5, controlRunning: true, visionDraft: { x: 0.36, y: 0.24, threshold: 0.3, picked: true }, pickedColor: [210, 45, 38] }));
  assert.ok(tracking.includes('control-camera-view selecting'));
  assert.ok(tracking.includes('m5-pin-overlay tracking'));
  assert.ok(tracking.includes('cx="36.00" cy="24.00"'));
  assert.ok(tracking.includes('fill="rgb(210, 45, 38)"'));
  assert.ok(tracking.includes('Update tracking'));
  assert.ok(!tracking.includes('style="'), 'strict CSP: no inline style attributes');
});
