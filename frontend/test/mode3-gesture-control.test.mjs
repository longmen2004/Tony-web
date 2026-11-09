// Mode 3 "Gesture control": the beginner guide on the Control page and Mode 3 fall recovery
// (banner, compact popup, approval dialog, Continue / Stay stopped). Simulated only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { control } from '../public/pages/control.mjs';
import { createDemo } from '../public/demo.mjs';
import { createRecoveryMonitor, recoveryModesText, APPROVAL_METHODS } from '../public/controls/recovery-monitor.mjs';
import { recoveryPopup, approvalDialogText, recoveryStatus } from '../public/components/recovery-status.mjs';
import { recoveryPanel } from '../public/components/recovery-panel.mjs';
import { createModeController } from '../public/controls/mode-controller.mjs';

const ID = 'fedcba9876543210fedcba9876543210';
const WORKING = ['pausing', 'preparing', 'standing_up', 'verifying', 'retrying'];
const pi = (phase, extra = {}) => ({
  enabled: true, phase, recovering: WORKING.includes(phase), last_error: null, supported_modes: [1, 2, 3],
  recovery_mode: 3, recovery_id: ['monitoring', 'disabled'].includes(phase) ? null : ID, attempt: 1, max_attempts: 3,
  awaiting_approval: phase === 'awaiting_approval', controls_held: !['monitoring', 'disabled'].includes(phase),
  requires_fresh_input: true, last_decision: null, ...extra
});
const decided = decision => ({ recovery_id: ID, decision, time: 1 });
const text = html => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

function page(extra = {}) {
  const demo = createDemo();
  return control({ demo: true, robot: demo.robot, hardware: demo.hardware, catalog: [], positions: [], busy: false,
    recovery: { enabled: true, supported_modes: [1, 2, 3] }, page: 'control', robotMode: 3, controlRunning: false, ...extra });
}

function harness(reply = () => null) {
  const calls = { commands: [], toasts: [], stopped: 0 };
  const state = { page: 'control', robotMode: 3, controlRunning: true, modeOwned: true, demo: true, catalog: [], recovery: null };
  const monitor = createRecoveryMonitor({
    state, render: () => {}, toast: t => calls.toasts.push(t), releaseInputs: () => {}, openDialog: () => {}, closeDialog: () => {},
    command: async (method, params) => { calls.commands.push([method, params]); return reply(method); },
    markStopped: () => { calls.stopped++; state.controlRunning = false; state.modeOwned = false; }
  });
  const feed = status => { state.recovery = status; return monitor.apply(status); };
  return { state, monitor, feed, calls };
}

// ---------- Mode 3 guide ----------

test('Mode 3 keeps the camera and global controls and shows the real gesture workflow', () => {
  const html = page(), words = text(html);
  assert.ok(html.includes('control-camera-view'), 'large live camera stays');
  for (const op of ['mode-start', 'mode-stop', 'confirm-auto', 'confirm-reboot']) assert.ok(html.includes(`data-op="${op}"`), op);
  assert.match(html, /class="mode-settings gesture-guide"/);
  assert.match(words, /Hold up only your index finger, steady/);
  assert.match(words, /mostly straight line: up, down, left or right/);
  assert.match(words, /more than 10 recorded points/);
  assert.match(words, /Open all five fingers/);
  assert.match(words, /10 points or fewer the trace is only cleared/);
  assert.match(words, /Line up ↑ Walk forward/);
  assert.match(words, /Line down ↓ Walk backward/);
  assert.match(words, /Line left \/ right ↔ Step sideways/);
  assert.match(words, /Diagonal ⤢ Ignored/);
  assert.match(words, /One hand only, fully inside the camera view/);
  assert.match(words, /Even light on the hand/);
  assert.match(html, /class="gesture-warning" role="note"><strong>The robot walks as soon as you open your hand/);
  assert.match(words, /not an instant emergency stop/);
  assert.match(words, /does not send its trace or gesture state/);
  assert.match(words, /Press Start to begin/);
  assert.match(text(page({ controlRunning: true })), /Started: the robot is watching for one hand/);
});

test('Mode 3 invents no controls or telemetry, and the guide stays out of other modes', () => {
  const html = page({ controlRunning: true });
  for (const forbidden of ['data-op="walk"', 'data-head=', 'data-op="mode-target"', 'data-op="ball-', 'data-control-method', '<input', '<select'])
    assert.ok(!html.includes(forbidden), forbidden);
  for (const id of [1, 2, 4, 5, 9, 13]) assert.ok(!page({ robotMode: id }).includes('gesture-guide'), `guide leaked into mode ${id}`);
  assert.match(page({ robotMode: 2 }), /kick-ball/, 'Mode 2 rail unchanged');
  assert.match(page({ robotMode: 1 }), /data-control-method="pc"/, 'Mode 1 rail unchanged');
});

test('the AUTO stand up line follows what the robot reports', () => {
  assert.match(text(page()), /AUTO stand up covers Mode 3 on this robot \(currently On\).*Continue watches for gestures again with a fresh trace; Stay stopped ends the session/);
  assert.match(text(page({ recovery: { enabled: false, supported_modes: [1, 2, 3] } })), /currently Off/);
  assert.match(text(page({ recovery: { enabled: true, supported_modes: [1, 2] } })), /does not report fall recovery for Mode 3/);
  assert.match(text(page({ recovery: { enabled: true } })), /does not report fall recovery for Mode 3/, 'old Pi: Mode 1 only');
  assert.match(text(page({ recovery: null })), /AUTO stand up status is unavailable/);
});

test('AUTO stand up confirmation and the Actions panel list only the modes the robot reports', async () => {
  assert.equal(recoveryModesText({ supported_modes: [1, 2, 3] }), 'Mode 1 · Control, Mode 2 · Kick ball, Mode 3 · Gesture control');
  assert.equal(recoveryModesText({ supported_modes: [1, 2] }), 'Mode 1 · Control, Mode 2 · Kick ball');
  assert.equal(recoveryModesText({}), 'Mode 1 · Control', 'older Pi without a list');
  assert.equal(recoveryModesText({ supported_modes: [1, 5] }), 'Mode 1 · Control', 'a mode this website cannot follow is not claimed');
  let body = '';
  const state = { demo: true, robot: { id: 'r' }, robotMode: 3, busy: false, recovery: { enabled: false, supported_modes: [1, 2, 3] } };
  const controller = createModeController({ state, command: async () => ({}), runWrite: async (l, task) => task(() => {}),
    render: () => {}, toast: () => {}, openEditor: (title, html) => { body = html; }, closeEditor: () => {},
    releaseBody: () => {}, stopHead: () => {}, centerHead: async () => {}, startHeartbeat: () => {}, stopHeartbeat: () => {} });
  controller.operation('confirm-auto');
  assert.match(text(body), /Covers \(as reported by the robot\): Mode 1 · Control, Mode 2 · Kick ball, Mode 3 · Gesture control\./);
  state.recovery = { enabled: false, supported_modes: [1, 2] };
  controller.operation('confirm-auto');
  assert.ok(!/Gesture/.test(body), 'Mode 3 not claimed when not reported');
  assert.match(text(recoveryPanel({ recovery: { enabled: true, supported_modes: [1, 2, 3] }, catalog: [] })), /Covers Mode 1 · Control, Mode 2 · Kick ball, Mode 3 · Gesture control/);
});

// ---------- Mode 3 fall recovery ----------

test('Mode 3 recovery: every phase names Gesture control in the popup and banner', () => {
  const messages = { pausing: /Fall detected/, preparing: /stand_slow/, standing_up: /stand up/, verifying: /upright/,
    retrying: /Trying again/, awaiting_approval: /Continue or Stay stopped/, failed: /Could not recover/, cancelled: /cancelled/ };
  for (const [phase, message] of Object.entries(messages)) {
    const h = harness(); h.feed(pi(phase));
    const popup = text(recoveryPopup(h.state));
    assert.match(popup, /Mode Mode 3 · Gesture control/, phase);
    assert.match(popup, message, phase);
    assert.equal(h.state.recoveryLock, true, phase);
    const html = page({ ...h.state });
    assert.match(html, new RegExp(`data-recovery-phase="${phase}"`), phase);
    assert.ok(html.indexOf('recovery-banner') < html.indexOf('gesture-guide'), 'banner above the guide');
  }
  const h = harness(); h.feed(pi('standing_up'));
  assert.match(text(page({ ...h.state })), /Gesture control is suspended: hand gestures are ignored and the unfinished trace was discarded/);
});

test('Mode 3 approval wording: fresh trace on Continue, Stay stopped ends the session', () => {
  const h = harness(); h.feed(pi('awaiting_approval'));
  const html = recoveryStatus(h.state, { supported: true });
  assert.match(html, /aria-label="Mode 3 · Gesture control: continue after recovery\?"/);
  assert.match(html, /data-op="recovery-continue"(?![^>]*disabled)[^>]*>Continue</);
  assert.match(html, /data-op="recovery-stay"(?![^>]*disabled)[^>]*>Stay stopped</);
  const words = text(html);
  assert.match(words, /Continue resumes gesture monitoring with a fresh, empty trace/);
  assert.match(words, /Stay stopped ends this Gesture control session/);
  assert.ok(!/press the keys again|Apply ball target|gamepad/.test(words), 'no Mode 1 / Mode 2 wording');
  const dialog = approvalDialogText({ robotMode: 3 });
  assert.equal(dialog.eyebrow, 'MODE 3 · FALL RECOVERY');
  assert.match(dialog.body, /resumes gesture monitoring with a fresh, empty trace/);
  assert.match(dialog.body, /Continue itself does not move the robot/);
  assert.match(dialog.body, /ends this Gesture control session/);
  assert.ok(!/key presses|ball/.test(dialog.body));
  assert.match(approvalDialogText({ robotMode: 1 }).body, /fresh key presses/, 'Mode 1 wording unchanged');
});

test('Continue sends ApproveRecovery once and tells the user to start a fresh trace', async () => {
  const h = harness(method => method === APPROVAL_METHODS.approve ? pi('monitoring', { last_decision: decided('approved') }) : null);
  h.feed(pi('awaiting_approval'));
  assert.equal(h.monitor.dialogWanted, true);
  await h.monitor.approve();
  assert.deepEqual(h.calls.commands, [['ApproveRecovery', [ID]]]);
  assert.equal(h.state.recoveryLock, false);
  assert.match(h.state.recoveryView.notice, /watches for gestures again with a fresh, empty trace.*nothing traced before the fall will run/);
  assert.equal(recoveryPopup(h.state), '');
});

test('Stay stopped sends DeclineRecovery and ends the Mode 3 session on the page', async () => {
  const h = harness(method => method === APPROVAL_METHODS.decline ? pi('cancelled', { last_decision: decided('declined') }) : null);
  h.feed(pi('awaiting_approval'));
  await h.monitor.decline();
  assert.deepEqual(h.calls.commands, [['DeclineRecovery', [ID]]]);
  assert.equal(h.calls.stopped, 1);
  assert.equal(h.state.controlRunning, false);
  assert.match(h.state.recoveryView.notice, /stays stopped.*Press Start to begin a new session/);
});

test('Mode 3 recovery appears only when the robot reports Mode 3 support', () => {
  const h = harness();
  assert.equal(h.feed(pi('awaiting_approval', { supported_modes: [1, 2] })), false);
  assert.equal(h.state.recoveryLock, false);
  assert.equal(recoveryPopup(h.state), '');
  assert.ok(!page({ ...h.state }).includes('recovery-banner'));
  h.feed(pi('standing_up')); h.feed(pi('monitoring'));
  assert.match(h.state.recoveryView.notice, /unfinished gesture trace was discarded/);
});
