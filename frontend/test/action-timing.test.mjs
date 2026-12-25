// Action durations: Gamepad saved/applied display, Manual PC capability, Run one action.
// Everything is simulated. No request leaves the test process.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createDemo } from '../public/demo.mjs';
import { control } from '../public/pages/control.mjs';
import { joystickRows, limitsFor, checkDuration, shownMin, keyboardTiming, keyboardTimingFor, keyboardSupported } from '../public/controls/action-timing.mjs';
import { walkingSpeedPanel } from '../public/components/action-timing.mjs';
const require = createRequire(import.meta.url);
const definitions = require('../../backend/src/domain/commands/index.cjs');
const catalog = Object.entries(definitions).map(([method, details]) => ({ method, ...details }));

const item = (seconds, min, max, original) => ({ duration_seconds: seconds, minimum_seconds: min, maximum_seconds: max, original_seconds: original });
const timing = (runtime, revision = 'rev-new') => ({ revision, persisted: true, applies: 'next_movement', runtime, actions: {
  go_forward: item(1.5, 0.5, 3, 0.5), back_fast: item(1, 0.85, 3, 1), turn_left: item(1, 0.85, 3, 1),
  turn_right: item(1, 0.85, 3, 1), left_move: item(1.3, 1.105, 3.9000000000000004, 1.3), right_move: item(1.3, 1.105, 3.9000000000000004, 1.3) } });
const applied = seconds => Object.fromEntries(['go_forward', 'back_fast', 'turn_left', 'turn_right', 'left_move', 'right_move'].map(a => [a, { duration_seconds: seconds }]));

function pageState(extra = {}) {
  const demo = createDemo();
  return { demo: false, robot: { id: 'R1', status: 'online' }, hardware: demo.hardware, catalog, positions: [], recovery: { enabled: false },
    page: 'control', robotMode: 1, controlMethod: 'pc', controlRunning: true, busy: false, ...extra };
}

// ---------- Gamepad ----------

test('runtime:null never shows saved values as applied', () => {
  const rows = joystickRows(timing(null));
  assert.equal(rows.length, 6);
  assert.ok(rows.every(row => row.status === 'unknown' && row.applied === null));
  const html = walkingSpeedPanel(pageState({ controlMethod: 'gamepad', joystickTiming: { data: timing(null) } }));
  assert.ok(html.includes('runtime: null'));
  assert.ok(html.includes('Applied value unknown'));
});

test('applied vs saved: matching revision, a pending revision, and nothing loaded yet', () => {
  const same = joystickRows(timing({ connected: true, active: true, applied_revision: 'rev-new', applied_actions: applied(1.5) }));
  assert.equal(same[0].status, 'applied');
  const pending = joystickRows(timing({ connected: true, active: true, applied_revision: 'rev-old', applied_actions: applied(1) }));
  assert.equal(pending[0].status, 'pending');
  assert.equal(pending[0].applied, 1, 'the running movement keeps its timing');
  assert.equal(pending[0].saved, 1.5);
  const html = walkingSpeedPanel(pageState({ controlMethod: 'gamepad', joystickTiming: { data: timing({ connected: true, active: true, phase: 'walking', applied_revision: 'rev-old', applied_actions: applied(1) }) } }));
  assert.ok(html.includes('different: new settings apply after release, standing and a new movement'));
  assert.equal(joystickRows(timing({ connected: true, applied_revision: null, applied_actions: null }))[0].status, 'not_loaded');
});

test('labels say "Action duration (seconds)", longer is slower, and never m/s', () => {
  const html = walkingSpeedPanel(pageState({ controlMethod: 'gamepad', joystickTiming: { data: timing(null) } }));
  assert.ok(html.includes('Action duration (seconds)'));
  assert.ok(/Longer is slower/i.test(html));
  assert.ok(!/m\/s|metres per second|meters per second/i.test(html + control(pageState())));
  assert.ok(!/data-op="mode-start"[^>]*data-control-method/.test(html), 'the panel cannot start the robot');
});

test('each action uses its own getter limits, not the forward limits', () => {
  const data = timing(null);
  assert.deepEqual(limitsFor('go_forward', data), { min: 0.5, max: 3, source: 'robot' });
  assert.deepEqual(limitsFor('left_move', data), { min: 1.105, max: 3.9000000000000004, source: 'robot' });
  assert.equal(checkDuration(3.5, limitsFor('left_move', data)), '', '3.5 s is valid for left_move');
  assert.notEqual(checkDuration(3.5, limitsFor('go_forward', data)), '');
  assert.equal(checkDuration(0.5, limitsFor('go_forward', data)), '', 'inclusive lower bound');
  assert.equal(checkDuration(3, limitsFor('go_forward', data)), '', 'inclusive upper bound');
  assert.notEqual(checkDuration(1, limitsFor('left_move', data)), '');
  assert.deepEqual(limitsFor('go_forward', null), { min: 0.5, max: 3, source: 'contract' });
  assert.equal(limitsFor('go_forward_one_step', data), null, 'unknown limits are left to the robot');
  assert.equal(shownMin(1.105), 1.105);
  assert.ok(shownMin(1.0200000000000002) >= 1.0200000000000002, 'shown minimum is never below the Pi limit');
});

// ---------- Manual PC ----------

test('Manual PC and Gamepad use Walking speed popover (0.0–1.0); walkingSpeedPanel keeps its table contract', () => {
  assert.equal(keyboardSupported(pageState()), true, 'gateway offers GetJoystickMovementTiming and Get/SetMovementTiming');
  assert.equal(keyboardSupported(pageState({ catalog: catalog.filter(c => c.method !== 'SetMovementTiming') })), false);
  const data = { data: timing(null) };
  const pc = control(pageState({ joystickTiming: data, ikSpeedOpen: true }));
  const gamepad = control(pageState({ controlMethod: 'gamepad', joystickTiming: data, ikSpeedOpen: true }));
  for (const html of [pc, gamepad]) {
    assert.ok(!html.includes('id="walking-speed-panel"'), 'no bottom walking speed panel on Mode 1');
    assert.ok(html.includes('data-op="ik-speed-toggle"'), 'settings button next to camera');
    assert.equal(html.match(/data-ik-speed-range="/g).length, 6, 'six IK speed sliders in popover');
    assert.ok(html.includes('data-op="ik-speed-save-all"'), 'single Save button in popover');
    assert.ok(!html.includes('runtime: null'), 'no joystick runtime clutter on Mode 1');
    assert.ok(!html.includes('data-speed='));
  }
  assert.ok(pc.includes('Robot Controls') && pc.includes('Move Body') && pc.includes('data-op="head-center"') && pc.includes('data-op="run-keybind"'));
  assert.ok(gamepad.includes('Gamepad Controls') && gamepad.includes('DualShock gamepad button layout'));
  assert.ok(gamepad.includes('Custom Actions (SELECT + Button)') && gamepad.includes('data-op="gp-bind-add"'));
  assert.ok(!gamepad.includes('style="'), 'strict CSP: no inline styles in Gamepad view');

  const panel = walkingSpeedPanel(pageState({ controlMethod: 'gamepad', joystickTiming: data }));
  assert.equal(panel.match(/id="walking-speed-panel"/g).length, 1);
  assert.equal(panel.match(/data-action-duration="/g).length, 6);
  assert.ok(panel.includes('One setting for keyboard (W/A/S/D and the movement buttons) and gamepad walking'));
  assert.ok(panel.includes('Keyboard + gamepad'));
  assert.match(panel, /1\.5 s · ×3\.00<small>from the next key press/);
  assert.match(panel, /1\.3 s · ×1\.00<small>from the next key press/);
  assert.ok(!/data-joystick-duration|pc-duration-panel/.test(pc + gamepad), 'no separate per-device inputs');
  // A saved forward value beyond the keyboard range says what the keyboard uses.
  const slow = timing(null); slow.actions.go_forward.duration_seconds = 2.5;
  assert.match(walkingSpeedPanel(pageState({ joystickTiming: { data: slow } })), /1\.5 s · ×3\.00<small>keyboard maximum \(saved 2\.5 s\)/);
  // A gateway without the keyboard timing requests says so instead of a value.
  const noKeys = walkingSpeedPanel(pageState({ catalog: catalog.filter(c => c.method !== 'SetMovementTiming'), joystickTiming: data }));
  assert.ok(noKeys.includes('this gateway cannot set keyboard timing') && !noKeys.includes('Keyboard + gamepad'));
});

test('keyboard timing = saved duration / original, limited to the robot factor range 0.85-3.0', () => {
  assert.deepEqual(keyboardTiming({ duration_seconds: 1, original_seconds: 0.5 }), { seconds: 1, original: 0.5, factor: 2, keyboardSeconds: 1, limited: false });
  assert.deepEqual(keyboardTiming({ duration_seconds: 3, original_seconds: 0.5 }), { seconds: 3, original: 0.5, factor: 3, keyboardSeconds: 1.5, limited: true });
  assert.equal(keyboardTiming({ duration_seconds: 1 }), null);
  const data = timing(null);
  assert.deepEqual([keyboardTimingFor(data, 'forward').action, keyboardTimingFor(data, 'shift_right').action, keyboardTimingFor(data, 'rotate_left').factor], ['go_forward', 'right_move', 1]);
  assert.equal(keyboardTimingFor(data, 'jump'), null);
});

test('Adjust speed profiles and Run one action are no longer on the Control page', () => {
  for (const html of [control(pageState()), control(pageState({ controlMethod: 'gamepad' }))]) {
    assert.ok(!html.includes('Adjust speed profiles') && !html.includes('id="timing-panel"') && !html.includes('data-op="timing-save"'));
    assert.ok(!html.includes('Run one action') && !html.includes('single-action'));
  }
  // The Slow / Normal / Fast selector is gone too: Walking speed sets the keyboard.
  assert.ok(!control(pageState()).includes('data-speed='));
});

test('demo Run once needs Mode 1 and follows the Pi phases; Stop skips to end and stand', async () => {
  const demo = createDemo();
  await assert.rejects(demo.command('ActionForDuration', ['go_forward', 1]), /Start Mode 1/);
  await demo.command('LoadFunc', [1]); await demo.command('StartFunc');
  await assert.rejects(demo.command('ActionForDuration', ['go_forward', 3.5]), /between 0.500 and 3.000/);
  const started = await demo.command('ActionForDuration', ['go_forward', 0.5]);
  assert.equal(started.active, true);
  assert.equal(started.duration_semantics, 'single_action');
  assert.equal(started.phase, 'starting', 'gait start comes before the selected action');
  await assert.rejects(demo.command('ActionForDuration', ['go_forward', 1]), /busy/);
  const stopping = await demo.command('StopPCMovement', []);
  assert.equal(stopping.active, true, 'stop finishes the current segment first');
});
