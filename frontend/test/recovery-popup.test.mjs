// Compact Auto stand-up recovery popup (Modes 1 and 2), Mode 2 banner reachability and the
// mode-specific approval dialog wording. Only existing status fields are used; nothing reaches a robot.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRecoveryMonitor, APPROVAL_METHODS } from '../public/controls/recovery-monitor.mjs';
import { recoveryPopup, approvalDialogText, recoveryStatus } from '../public/components/recovery-status.mjs';
import { control } from '../public/pages/control.mjs';
import { createDemo } from '../public/demo.mjs';

const ID = '0123456789abcdef0123456789abcdef';
const pi = (phase, extra = {}) => ({
  enabled: true, phase, recovering: ['pausing', 'preparing', 'standing_up', 'verifying', 'retrying'].includes(phase),
  last_error: null, supported_modes: [1, 2], recovery_id: ['monitoring', 'disabled'].includes(phase) ? null : ID,
  attempt: 1, max_attempts: 3, awaiting_approval: phase === 'awaiting_approval',
  controls_held: phase !== 'monitoring' && phase !== 'disabled', last_decision: null, ...extra
});

function harness(robotMode = 1) {
  let renders = 0;
  const state = { page: 'control', robotMode, controlMethod: 'pc', controlRunning: true, modeOwned: true, demo: true,
    catalog: [], recovery: null, ballSelection: { method: 'manual' } };
  const monitor = createRecoveryMonitor({
    state, command: async () => null, render: () => { renders++; }, toast: () => {},
    releaseInputs: () => {}, openDialog: () => {}, closeDialog: () => {}
  });
  const feed = status => { state.recovery = status; return monitor.apply(status); };
  return { state, monitor, feed, renders: () => renders };
}
const text = html => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const pageHtml = state => { const demo = createDemo(); return control({ robot: demo.robot, hardware: demo.hardware, positions: [], busy: false, ...state }); };

test('Mode 1: the popup shows mode, Auto stand-up state, phase, attempt and a short message', () => {
  const h = harness(1);
  assert.equal(recoveryPopup(h.state), '', 'idle: nothing');
  h.feed(pi('standing_up'));
  const html = recoveryPopup(h.state);
  assert.match(html, /data-recovery-popup="standing_up"/);
  const words = text(html);
  assert.match(words, /Mode Mode 1 · Control/);
  assert.match(words, /Auto stand-up On/);
  assert.match(words, /Phase Standing up/);
  assert.match(words, /Attempt 1 of 3/);
  assert.match(words, /Attempting to stand up\./);
  // Non-modal, no focus stealing: no dialog, no autofocus, no tabindex tricks.
  assert.ok(!/<dialog|autofocus|tabindex/.test(html));
  assert.match(html, /data-op="recovery-popup-dismiss"[^>]*aria-label="Hide this recovery status/);
});

test('every relevant phase shows the popup; monitoring / disabled do not', () => {
  const phases = { pausing: /Fall detected/, preparing: /stand_slow/, standing_up: /stand up/, verifying: /upright/,
    retrying: /Trying again/, awaiting_approval: /Continue or Stay stopped/, failed: /Could not recover/, cancelled: /cancelled/ };
  for (const [phase, message] of Object.entries(phases)) {
    const h = harness(1); h.feed(pi(phase));
    assert.match(text(recoveryPopup(h.state)), message, phase);
  }
  const held = harness(1); held.feed(pi('monitoring', { controls_held: true }));
  assert.match(text(recoveryPopup(held.state)), /Phase Controls held by the robot/);
  for (const phase of ['monitoring', 'disabled']) { const h = harness(1); h.feed(pi(phase)); assert.equal(recoveryPopup(h.state), '', phase); }
  const retry = harness(1); retry.feed(pi('retrying', { attempt: 1 }));
  assert.match(text(recoveryPopup(retry.state)), /Attempt 2 of 3/, 'retry shows the next attempt');
  const off = harness(2); off.feed(pi('failed', { enabled: false }));
  assert.match(text(recoveryPopup(off.state)), /Auto stand-up Off/);
});

test('Mode 2: popup and banner name Kick ball; approval stays reachable on the Mode 2 page', () => {
  const h = harness(2);
  h.feed(pi('verifying'));
  assert.match(text(recoveryPopup(h.state)), /Mode 2 · Kick ball/);
  let html = pageHtml(h.state);
  assert.match(html, /class="recovery-banner active"[^>]*data-recovery-phase="verifying"/);
  assert.match(text(html), /Kick Ball is paused and no ball target is sent/);
  assert.ok(html.indexOf('recovery-banner') < html.indexOf('kick-ball'), 'banner above the Mode 2 rail');
  h.feed(pi('awaiting_approval'));
  html = pageHtml(h.state);
  assert.match(html, /aria-label="Mode 2 · Kick ball: continue after recovery\?"/);
  assert.match(html, /data-op="recovery-continue"(?![^>]*disabled)[^>]*>Continue</);
  assert.match(html, /data-op="recovery-stay"(?![^>]*disabled)[^>]*>Stay stopped</);
  assert.match(text(html), /select or find the ball again and press Apply ball target/);
  assert.ok(!/press the keys again/.test(text(html)), 'no Mode 1 keyboard wording in Mode 2');
  // Other modes still show no recovery banner.
  assert.ok(!pageHtml({ ...h.state, robotMode: 5 }).includes('recovery-banner'));
});

test('dismiss hides the popup for the current phase only; a new phase shows it again', () => {
  const h = harness(1);
  h.feed(pi('preparing'));
  h.monitor.dismissPopup();
  assert.equal(recoveryPopup(h.state), '', 'hidden for this phase');
  assert.equal(h.state.recoveryLock, true, 'dismissing does not release the recovery lock');
  assert.ok(h.renders() > 0);
  h.feed(pi('preparing', { attempt: 1 })); // same phase again: still hidden
  assert.equal(recoveryPopup(h.state), '');
  h.feed(pi('standing_up'));
  assert.match(recoveryPopup(h.state), /data-recovery-popup="standing_up"/, 'new phase shows again');
  // Dismissing the popup is not the approval dialog's dismissal.
  h.feed(pi('awaiting_approval'));
  h.monitor.dismissPopup();
  assert.equal(recoveryPopup(h.state), '');
  assert.equal(h.monitor.dialogWanted, true, 'the approval question is unaffected');
  assert.match(recoveryStatus(h.state, { supported: true }), /data-op="recovery-continue"/, 'banner keeps the buttons');
});

test('the popup disappears when recovery resolves or the mode is no longer owned', () => {
  const h = harness(2);
  h.feed(pi('standing_up'));
  assert.notEqual(recoveryPopup(h.state), '');
  h.feed(pi('monitoring'));
  assert.equal(recoveryPopup(h.state), '', 'resolved');
  assert.equal(h.state.recoveryLock, false);
  assert.match(h.state.recoveryView.notice, /Kick Ball/, 'Mode 2 end notice');
  assert.ok(!/press the keys again/.test(h.state.recoveryView.notice));
  const m1 = harness(1);
  m1.feed(pi('standing_up')); m1.feed(pi('monitoring'));
  assert.match(m1.state.recoveryView.notice, /press the keys again/, 'Mode 1 end notice unchanged');
  const stopped = harness(1);
  stopped.feed(pi('pausing'));
  stopped.state.controlRunning = false; stopped.feed(pi('pausing', { attempt: 2 }));
  assert.equal(recoveryPopup(stopped.state), '', 'not owned: nothing');
  stopped.monitor.reset();
  assert.equal(recoveryPopup(stopped.state), '');
});

test('the approval dialog wording follows the active mode', () => {
  const m1 = approvalDialogText({ robotMode: 1 });
  assert.equal(m1.eyebrow, 'MODE 1 · FALL RECOVERY');
  assert.match(m1.body, /fresh key presses or gamepad input/);
  assert.match(m1.body, /ends this Control session/);
  const m2 = approvalDialogText({ robotMode: 2 });
  assert.equal(m2.eyebrow, 'MODE 2 · FALL RECOVERY');
  assert.match(m2.body, /Kick Ball is paused/);
  assert.match(m2.body, /select or find the ball and press <strong>Apply ball target<\/strong>; the old target is never reused/);
  assert.ok(!/key presses|gamepad|MODE 1|Control session/.test(m2.eyebrow + m2.body), 'no Mode 1 wording in Mode 2');
  assert.ok(APPROVAL_METHODS.approve === 'ApproveRecovery', 'approval contract unchanged');
});
