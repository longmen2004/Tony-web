// Mode 4 "Line following": the Control page panel (workflow details in mode4-line-selection.test.mjs) and Mode 4 fall recovery
// (banner, compact popup, approval dialog, Continue / Stay stopped), shown ONLY when the robot
// reports supported_modes including 4. Simulated only; nothing reaches a robot.
import test from 'node:test';
import assert from 'node:assert/strict';
import { control } from '../public/pages/control.mjs';
import { createDemo } from '../public/demo.mjs';
import { createRecoveryMonitor, recoveryModesText, APPROVAL_METHODS } from '../public/controls/recovery-monitor.mjs';
import { recoveryPopup, approvalDialogText, recoveryStatus } from '../public/components/recovery-status.mjs';
import { recoveryPanel } from '../public/components/recovery-panel.mjs';
import { createModeController } from '../public/controls/mode-controller.mjs';

const ID = '44444444444444444444444444444444';
const WORKING = ['pausing', 'preparing', 'standing_up', 'verifying', 'retrying'];
const pi = (phase, extra = {}) => ({
  enabled: true, phase, recovering: WORKING.includes(phase), last_error: null, supported_modes: [1, 2, 3, 4],
  recovery_mode: 4, recovery_id: ['monitoring', 'disabled'].includes(phase) ? null : ID, attempt: 1, max_attempts: 3,
  awaiting_approval: phase === 'awaiting_approval', controls_held: !['monitoring', 'disabled'].includes(phase),
  requires_fresh_input: true, last_decision: null, ...extra
});
const decided = decision => ({ recovery_id: ID, decision, time: 1 });
const text = html => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

function page(extra = {}) {
  const demo = createDemo();
  return control({ demo: true, robot: demo.robot, hardware: demo.hardware, catalog: [], positions: [], busy: false,
    recovery: { enabled: true, supported_modes: [1, 2, 3, 4] }, page: 'control', robotMode: 4, controlRunning: false, ...extra });
}

function harness(reply = () => null, robotMode = 4) {
  const calls = { commands: [], toasts: [], stopped: 0, released: 0 };
  const state = { page: 'control', robotMode, controlRunning: true, modeOwned: true, demo: true, catalog: [], recovery: null };
  const monitor = createRecoveryMonitor({
    state, render: () => {}, toast: t => calls.toasts.push(t), releaseInputs: () => { calls.released++; }, openDialog: () => {}, closeDialog: () => {},
    command: async (method, params) => { calls.commands.push([method, params]); return reply(method); },
    markStopped: () => { calls.stopped++; state.controlRunning = false; state.modeOwned = false; }
  });
  const feed = status => { state.recovery = status; return monitor.apply(status); };
  return { state, monitor, feed, calls };
}

// ---------- Mode 4 guide ----------

test('Mode 4 keeps the camera and global controls and explains the real line-following workflow', () => {
  const html = page(), words = text(html);
  assert.ok(html.includes('control-camera-view'), 'large live camera stays');
  for (const op of ['mode-start', 'mode-stop', 'confirm-auto', 'confirm-reboot']) assert.ok(html.includes(`data-op="${op}"`), op);
  assert.match(html, /class="mode-settings line-guide"/);
  assert.match(words, /Lay the line. One solid, matte line in a single colour/);
  assert.match(words, /Place the robot. Stand it on the line, facing along it/);
  assert.match(words, /Even light with no strong shadows or glare/);
  assert.match(words, /red boxes mark the line pieces it sees/);
  assert.match(words, /Line in the centre Walk forward/);
  assert.match(words, /Line to the right Small turn right/);
  assert.match(words, /Line to the left Small turn left/);
  assert.match(words, /No line seen Stands still/);
  assert.match(words, /does not search for a lost line/);
  // The old misleading claim is gone: the line IS chosen from this page now.
  assert.ok(!/not set from this page/i.test(words), 'no "line colour is not set from this page"');
  assert.match(html, /class="line-warning" role="note"><strong>The robot starts walking as soon as it has the line colour/);
  assert.match(words, /not an instant emergency stop/);
  assert.match(words, /does not send its line position or a “line lost” state/);
  assert.match(words, /Start only opens Mode 4 camera processing and waits for line selection; the robot does not walk yet/);
  assert.match(text(page({ controlRunning: true, preview: true })), /Mode 4 started: waiting for line selection. The robot does not walk until you apply a line/);
});

test('Mode 4 invents no unrelated controls or telemetry, and its panel stays out of other modes', () => {
  const html = page({ controlRunning: true, preview: true });
  for (const forbidden of ['data-op="walk"', 'data-head=', 'data-op="mode-target"', 'mode-threshold', 'data-op="ball-',
    'data-control-method', 'data-op="mode-lab', '<select', 'gesture-guide', 'kick-ball'])
    assert.ok(!html.includes(forbidden), forbidden);
  for (const id of [1, 2, 3, 5, 9, 13]) {
    const other = page({ robotMode: id, controlRunning: true, preview: true });
    for (const leak of ['line-guide', 'data-op="line-', 'line-threshold', 'data-line-overlay']) assert.ok(!other.includes(leak), `${leak} leaked into mode ${id}`);
  }
  assert.match(page({ robotMode: 3 }), /gesture-guide/, 'Mode 3 rail unchanged');
  assert.match(page({ robotMode: 2 }), /kick-ball/, 'Mode 2 rail unchanged');
  assert.match(page({ robotMode: 1 }), /data-control-method="pc"/, 'Mode 1 rail unchanged');
  assert.match(page({ robotMode: 5 }), /data-op="mode-target"/, 'Mode 5 settings unchanged');
});

test('the Mode 4 AUTO stand up line follows supported_modes', () => {
  assert.match(text(page()), /AUTO stand up covers Mode 4 on this robot \(currently On\).*does not resume by itself.*Continue lets it follow the line again from a fresh camera view; Stay stopped ends the session/);
  assert.match(text(page({ recovery: { enabled: false, supported_modes: [1, 2, 3, 4] } })), /currently Off/);
  assert.match(text(page({ recovery: { enabled: true, supported_modes: [1, 2, 3] } })), /does not report fall recovery for Mode 4/, 'current live Pi');
  assert.match(text(page({ recovery: { enabled: true } })), /does not report fall recovery for Mode 4/, 'old Pi: Mode 1 only');
  assert.match(text(page({ recovery: null })), /AUTO stand up status is unavailable/);
});

test('AUTO coverage text names Mode 4 only when the robot reports it', () => {
  assert.equal(recoveryModesText({ supported_modes: [1, 2, 3, 4] }), 'Mode 1 · Control, Mode 2 · Kick ball, Mode 3 · Gesture control, Mode 4 · Line following');
  assert.equal(recoveryModesText({ supported_modes: [1, 2, 3] }), 'Mode 1 · Control, Mode 2 · Kick ball, Mode 3 · Gesture control');
  let body = '';
  const state = { demo: true, robot: { id: 'r' }, robotMode: 4, busy: false, recovery: { enabled: false, supported_modes: [1, 2, 3, 4] } };
  const controller = createModeController({ state, command: async () => ({}), runWrite: async (l, task) => task(() => {}),
    render: () => {}, toast: () => {}, openEditor: (title, html) => { body = html; }, closeEditor: () => {},
    releaseBody: () => {}, stopHead: () => {}, centerHead: async () => {}, startHeartbeat: () => {}, stopHeartbeat: () => {} });
  controller.operation('confirm-auto');
  assert.match(text(body), /Covers \(as reported by the robot\): .*Mode 4 · Line following\./);
  state.recovery = { enabled: false, supported_modes: [1, 2, 3] };
  controller.operation('confirm-auto');
  assert.ok(!/Line following/.test(body), 'Mode 4 not claimed when not reported');
  assert.match(text(recoveryPanel({ recovery: { enabled: true, supported_modes: [1, 4] }, catalog: [] })), /Covers Mode 1 · Control, Mode 4 · Line following/);
  assert.ok(!/Line following/.test(recoveryPanel({ recovery: { enabled: true, supported_modes: [1, 2, 3] }, catalog: [] })));
});

// ---------- Mode 4 fall recovery ----------

test('Mode 4 recovery: every phase names Mode 4 · Line following in the popup and banner', () => {
  const messages = { pausing: /Fall detected/, preparing: /stand_slow/, standing_up: /stand up/, verifying: /upright/,
    retrying: /Trying again/, awaiting_approval: /Continue or Stay stopped/, failed: /Could not recover/, cancelled: /cancelled/ };
  for (const [phase, message] of Object.entries(messages)) {
    const h = harness(); h.feed(pi(phase));
    const popup = text(recoveryPopup(h.state));
    assert.match(popup, /Mode Mode 4 · Line following/, phase);
    assert.match(popup, message, phase);
    assert.equal(h.state.recoveryLock, true, phase);
    assert.equal(h.calls.released, 1, `${phase}: inputs released once`);
    const html = page({ ...h.state });
    assert.match(html, new RegExp(`data-recovery-phase="${phase}"`), phase);
    assert.match(text(html), /Fall recovery · .* Mode 4 · Line following/, phase);
    assert.ok(html.indexOf('recovery-banner') < html.indexOf('line-guide'), 'banner above the guide');
  }
  const h = harness(); h.feed(pi('standing_up'));
  assert.match(text(page({ ...h.state })), /Line following is paused: the robot does not follow the line while it recovers/);
  const held = harness(); held.feed(pi('monitoring', { controls_held: true }));
  assert.match(text(recoveryPopup(held.state)), /Mode Mode 4 · Line following.*Controls held by the robot/);
});

test('Mode 4 approval wording: no automatic resume, fresh start on Continue, Stay stopped ends the session', () => {
  const h = harness(); h.feed(pi('awaiting_approval'));
  const html = recoveryStatus(h.state, { supported: true });
  assert.match(html, /aria-label="Mode 4 · Line following: continue after recovery\?"/);
  assert.match(html, /data-op="recovery-continue"(?![^>]*disabled)[^>]*>Continue</);
  assert.match(html, /data-op="recovery-stay"(?![^>]*disabled)[^>]*>Stay stopped</);
  const words = text(html);
  assert.match(words, /Line following does not resume by itself/);
  assert.match(words, /Continue asks the robot once to follow the line again from a fresh camera view/);
  assert.match(words, /line position seen before the fall is not reused/);
  assert.match(words, /Stay stopped ends this Line following session/);
  assert.ok(!/press the keys again|Apply ball target|gamepad|gesture/i.test(words), 'no Mode 1 / 2 / 3 wording');
  assert.ok(!/resum(ed|es) automatically/i.test(words.replace(/Resuming automatically/g, '')), 'never claims automatic resume');

  const dialog = approvalDialogText({ robotMode: 4 });
  assert.equal(dialog.eyebrow, 'MODE 4 · FALL RECOVERY');
  assert.match(dialog.body, /<strong>Mode 4 · Line following<\/strong>/);
  assert.match(dialog.body, /does not resume by itself/);
  assert.match(dialog.body, /asks the robot once to follow the line again, starting from a fresh camera view/);
  assert.match(dialog.body, /line position seen before the fall is not reused/);
  assert.match(dialog.body, /ends this Line following session/);
  assert.ok(!/key presses|ball|gesture/i.test(dialog.body));
  // Other modes keep their own wording and never mention Line following.
  for (const id of [1, 2, 3]) assert.ok(!/Line following/.test(approvalDialogText({ robotMode: id }).body), `mode ${id}`);
  assert.match(approvalDialogText({ robotMode: 1 }).body, /fresh key presses/);
});

test('Continue sends ApproveRecovery exactly once and does not claim automatic resume', async () => {
  const h = harness(method => method === APPROVAL_METHODS.approve ? pi('monitoring', { last_decision: decided('approved') }) : null);
  h.feed(pi('awaiting_approval'));
  assert.equal(h.monitor.dialogWanted, true);
  const first = h.monitor.approve();
  await h.monitor.approve(); // a double click while sending is ignored
  await first;
  assert.deepEqual(h.calls.commands, [['ApproveRecovery', [ID]]]);
  assert.equal(h.state.recoveryLock, false);
  assert.equal(h.state.controlRunning, true, 'Mode 4 session continues');
  assert.match(h.state.recoveryView.notice, /the robot confirmed\. Line following starts again from a fresh camera view; the line position seen before the fall is not reused/);
  assert.ok(!/automatic/i.test(h.state.recoveryView.notice));
  assert.equal(recoveryPopup(h.state), '');
  await h.monitor.approve(); // nothing pending any more: nothing sent
  assert.equal(h.calls.commands.length, 1);
});

test('Stay stopped sends DeclineRecovery once and ends the Mode 4 session on the page', async () => {
  const h = harness(method => method === APPROVAL_METHODS.decline ? pi('cancelled', { last_decision: decided('declined') }) : null);
  h.feed(pi('awaiting_approval'));
  await h.monitor.decline();
  assert.deepEqual(h.calls.commands, [['DeclineRecovery', [ID]]]);
  assert.equal(h.calls.stopped, 1);
  assert.equal(h.state.controlRunning, false);
  assert.equal(h.state.recoveryLock, false);
  assert.equal(h.state.recoveryView.stage, null, 'no stale recovery stage remains');
  assert.match(h.state.recoveryView.notice, /stays stopped.*Press Start to begin a new session/);
});

test('Mode 4 recovery is ignored unless the robot reports supported_modes including 4', () => {
  for (const supported_modes of [[1, 2, 3], [1], undefined]) {
    const h = harness();
    assert.equal(h.feed(pi('awaiting_approval', { supported_modes })), false, String(supported_modes));
    assert.equal(h.state.recoveryLock, false);
    assert.equal(h.calls.released, 0, 'inputs untouched');
    assert.equal(h.monitor.dialogWanted, false);
    assert.equal(recoveryPopup(h.state), '');
    assert.ok(!page({ ...h.state }).includes('recovery-banner'));
  }
  const h = harness(); h.feed(pi('standing_up')); h.feed(pi('monitoring'));
  assert.match(h.state.recoveryView.notice, /Recovery ended\. Check in the camera that the line is in front of the robot; the line position seen before the fall is not reused/);
});

test('a Mode 4 recovery status never shows Line following wording in other modes', () => {
  for (const id of [1, 2, 3]) {
    const h = harness(() => null, id); h.feed(pi('standing_up'));
    const words = text(recoveryPopup(h.state)) + text(recoveryStatus(h.state));
    assert.ok(!/Line following/.test(words), `mode ${id}`);
  }
  // Generic modes never get a recovery banner, even when the robot reports them.
  const h = harness(() => null, 5);
  assert.equal(h.feed(pi('standing_up', { supported_modes: [1, 2, 3, 4, 5] })), false);
  assert.ok(!page({ ...h.state, robotMode: 5 }).includes('recovery-banner'));
});
