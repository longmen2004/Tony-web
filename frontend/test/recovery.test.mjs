// Mode 1 fall recovery: stages, input lock and the approval flow
// (Pi contract: pi_pc_movement/MODE1_RECOVERY_APPROVAL.md). Nothing reaches a robot.
import test from 'node:test';
import assert from 'node:assert/strict';
import { recoveryStage, approvalContract, canApprove, decisionFor, createRecoveryMonitor, APPROVAL_METHODS } from '../public/controls/recovery-monitor.mjs';
import { createDemoRecovery } from '../public/demo-recovery.mjs';
import { createModeController } from '../public/controls/mode-controller.mjs';
import { manualPC } from '../public/controls/modes.mjs';
import { control } from '../public/pages/control.mjs';
import { createDemo } from '../public/demo.mjs';

const tick = () => new Promise(resolve => setImmediate(resolve));
const ID = '0123456789abcdef0123456789abcdef', ID2 = 'fedcba9876543210fedcba9876543210';

// A status exactly as the approval-capable Pi (mode1_recovery.py status()) reports it.
const pi = (phase, extra = {}) => ({
  enabled: true, armed: false, phase, recovering: ['pausing', 'preparing', 'standing_up', 'verifying', 'retrying'].includes(phase),
  detected_pose: 'front', pending: phase === 'pausing', last_error: null, supported_modes: [1],
  recovery_id: ['monitoring', 'cancelled', 'disabled'].includes(phase) ? null : ID, attempt: 1, max_attempts: 3,
  awaiting_approval: phase === 'awaiting_approval', controls_held: phase !== 'monitoring' && phase !== 'disabled',
  requires_fresh_input: true, last_decision: null, ...extra
});
const decided = (decision, id = ID) => ({ recovery_id: id, decision, time: 1761226000 });
// A status from the OLDER installed recovery (automatic resumption, no approval fields).
const older = (phase, extra = {}) => ({ enabled: true, phase, recovering: !['monitoring', 'failed', 'cancelled'].includes(phase), supported_modes: [1], last_error: null, ...extra });
const liveCatalog = [{ method: 'GetAutoStandUpStatus' }, { method: APPROVAL_METHODS.approve }, { method: APPROVAL_METHODS.decline }];

function rejected(reason) { const error = new Error('Robot rejected ' + reason); error.code = 'ROBOT_REJECTED'; error.details = { reason }; return error; }

// A monitor with recorded calls instead of DOM and network.
function harness({ demo = true, catalog = [], reply, statusAfter } = {}) {
  const calls = { release: 0, open: 0, close: 0, stopped: 0, toasts: [], commands: [] };
  const state = { page: 'control', robotMode: 1, controlMethod: 'pc', controlRunning: true, modeOwned: true, demo, catalog, recovery: null };
  const monitor = createRecoveryMonitor({
    state,
    command: async (method, params = []) => {
      calls.commands.push([method, ...params]);
      if (method === 'GetAutoStandUpStatus') return typeof statusAfter === 'function' ? statusAfter() : statusAfter;
      return reply ? reply(method, params) : null;
    },
    render: () => {}, toast: (text, kind) => calls.toasts.push(kind === 'error' ? `error:${text}` : text),
    releaseInputs: () => { calls.release++; }, openDialog: () => { calls.open++; }, closeDialog: () => { calls.close++; },
    markStopped: () => { calls.stopped++; state.controlRunning = false; state.modeOwned = false; }
  });
  const feed = status => { state.recovery = status; return monitor.apply(status); };
  const sent = method => calls.commands.filter(c => c[0] === method).length;
  return { state, monitor, calls, feed, sent };
}

test('Mode 2 recovery is shown only when the Pi reports support and approval clears the old ball target', async () => {
  let cleared = 0;
  const h = harness({ reply: () => pi('monitoring', {
    supported_modes: [1, 2], recovery_mode: 2, last_decision: decided('approved')
  }) });
  h.state.robotMode = 2;
  // Old Pi: Mode 2 is not supported, so no lock or popup is invented.
  assert.equal(h.feed(pi('awaiting_approval')), false);
  assert.equal(h.state.recoveryLock, false);
  const monitor = createRecoveryMonitor({
    state: h.state,
    command: async () => pi('monitoring', { supported_modes: [1, 2], recovery_mode: 2, last_decision: decided('approved') }),
    render: () => {}, toast: () => {}, releaseInputs: () => {}, openDialog: () => {}, closeDialog: () => {},
    approved: mode => { assert.equal(mode, 2); cleared++; }
  });
  h.state.recovery = pi('awaiting_approval', { supported_modes: [1, 2], recovery_mode: 2 });
  monitor.apply(h.state.recovery);
  assert.equal(h.state.recoveryLock, true);
  await monitor.approve();
  assert.equal(cleared, 1);
  assert.equal(h.state.recoveryLock, false);
  assert.match(h.state.recoveryView.notice, /select or find the ball again.*Apply ball target/);
  // A reload after approval still receives the Pi's persistent waiting state.
  monitor.reset();
  monitor.apply(pi('monitoring', { supported_modes: [1, 2], recovery_mode: 2, resume_requires_fresh_target: true }));
  assert.equal(cleared, 2);
  assert.match(h.state.recoveryView.notice, /paused after recovery.*Apply ball target/);
});
function pageBase() {
  const demo = createDemo();
  return { demo: true, robot: demo.robot, hardware: demo.hardware, catalog: [], positions: [], busy: false };
}
const page = (h, extra = {}) => control({ ...pageBase(), ...h.state, ...extra });

test('robot phases map to the required stages', () => {
  const labels = Object.fromEntries(['pausing', 'preparing', 'standing_up', 'verifying', 'awaiting_approval', 'failed'].map(p => [p, recoveryStage(pi(p)).label]));
  assert.deepEqual(labels, { pausing: 'Fall detected', preparing: 'Preparing', standing_up: 'Standing up', verifying: 'Verifying upright', awaiting_approval: 'Awaiting approval', failed: 'Recovery failed' });
  // During "retrying" the Pi still reports the failed attempt; the page shows the next one.
  assert.equal(recoveryStage(pi('retrying', { attempt: 1 })).label, 'Retrying — attempt 2 of 3');
  assert.equal(recoveryStage(pi('retrying', { attempt: 2 })).attempt, 3);
  assert.equal(recoveryStage(pi('retrying', { attempt: 0, max_attempts: null })).label, 'Retrying — attempt ?');
  for (const status of [pi('monitoring'), pi('disabled'), {}, null, older('monitoring')]) assert.equal(recoveryStage(status), null);
  // Controls held without a recovery phase (AUTO turned off after a failure) is shown too.
  assert.equal(recoveryStage(pi('disabled', { controls_held: true })).phase, 'held');
  assert.equal(recoveryStage(pi('awaiting_approval')).id, ID);
});

test('approval is offered only when the robot reports the contract AND the gateway registers both requests', () => {
  assert.equal(approvalContract(pi('awaiting_approval')), true);
  assert.equal(approvalContract(older('verifying')), false, 'older Pi software');
  const live = recovery => ({ demo: false, recovery });
  assert.equal(canApprove({ ...live(pi('awaiting_approval')), catalog: liveCatalog }), true);
  assert.equal(canApprove({ ...live(pi('awaiting_approval')), catalog: [{ method: 'GetAutoStandUpStatus' }] }), false, 'gateway without the requests');
  assert.equal(canApprove({ ...live(older('resuming')), catalog: liveCatalog }), false, 'robot without the contract');
  assert.equal(canApprove({ demo: true, catalog: [], recovery: pi('awaiting_approval') }), true);
  assert.equal(decisionFor(pi('monitoring', { last_decision: decided('approved') }), ID), 'approved');
  assert.equal(decisionFor(pi('monitoring', { last_decision: decided('approved', ID2) }), ID), null, 'another recovery');
});

test('recovery pauses inputs once; duplicate statuses change nothing; Stop and camera stay', () => {
  const h = harness();
  assert.equal(manualPC(h.state), true);
  assert.equal(h.feed(pi('pausing')), true);
  assert.equal(h.state.recoveryLock, true);
  assert.equal(manualPC(h.state), false, 'keyboard, head and button inputs blocked');
  assert.equal(h.calls.release, 1, 'held keys/pointer cleared and renewals stopped');
  assert.equal(h.feed(pi('pausing')), false, 'duplicate status ignored');
  h.feed(pi('preparing')); h.feed(pi('standing_up'));
  assert.equal(h.calls.release, 1, 'inputs are cleared on entry only');
  assert.equal(h.calls.toasts.length, 1);
  const html = page(h);
  assert.match(html, /Fall recovery · Standing up/);
  assert.match(html, /<li class="done">Fall detected<\/li><li class="done">Preparing<\/li><li class="current">Standing up<\/li>/);
  assert.match(html, /data-op="run-keybind"[^>]*disabled/);
  assert.match(html, /data-op="head-center"[^>]*disabled/);
  assert.match(html, /data-op="mode-stop"(?![^>]*disabled)/, 'Stop stays available');
  assert.ok(html.includes('control-camera-view'), 'camera stays visible');
});

test('the question opens once, only when awaiting approval and no longer recovering', () => {
  const h = harness();
  h.feed(pi('verifying'));
  h.feed(pi('awaiting_approval', { recovering: true }));   // worker still finishing
  assert.equal(h.calls.open, 0);
  assert.match(page(h), /Finishing the recovery/);
  h.feed(pi('awaiting_approval'));
  assert.equal(h.calls.open, 1);
  h.feed(pi('awaiting_approval', { armed: true }));
  assert.equal(h.calls.open, 1, 'duplicate poll does not reopen');
  h.monitor.dismiss();                                       // × / Esc: NOT approval
  h.feed(pi('awaiting_approval', { last_error: 'note' }));
  assert.equal(h.calls.open, 1, 'dismissed question is not reopened by later polls');
  assert.equal(h.state.recoveryLock, true, 'closing does not unlock');
  assert.equal(h.sent(APPROVAL_METHODS.approve), 0, 'closing sends nothing');
  assert.match(page(h), /Robot recovered\. Continue operations\?/, 'the question stays in the page');
});

test('a late "close" event after the website closed the dialog is not a dismissal', () => {
  const h = harness();
  h.feed(pi('awaiting_approval'));
  h.monitor.invalidate();      // website closes the dialog (Stop pressed)
  h.monitor.dismiss();         // ...and the browser delivers the "close" event afterwards
  h.state.controlRunning = false; h.state.modeOwned = false; h.feed(pi('cancelled'));
  h.state.controlRunning = true; h.state.modeOwned = true;   // Start again
  h.feed(pi('pausing', { recovery_id: ID2 }));
  h.feed(pi('awaiting_approval', { recovery_id: ID2 }));
  assert.equal(h.calls.open, 2, 'the next recovery still asks');
});

test('Continue sends one approval for the current ID and unlocks only after the robot confirms', async () => {
  let approved = false;
  const h = harness({ reply: (method, [id]) => {
    assert.equal(method, APPROVAL_METHODS.approve); assert.equal(id, ID); approved = true;
    return pi('monitoring', { last_decision: decided('approved') });
  } });
  h.feed(pi('awaiting_approval'));
  const pending = h.monitor.approve();
  assert.equal(h.state.recoveryView.decision, 'approving');
  assert.equal(h.state.recoveryLock, true, 'still paused while waiting for the robot');
  assert.ok(h.calls.close >= 1, 'question closed; progress shown in the banner');
  assert.match(page(h), /Sending…/);
  await pending;
  assert.equal(approved, true);
  assert.equal(h.state.recoveryLock, false);
  assert.equal(manualPC(h.state), true, 'controls back');
  assert.match(h.state.recoveryView.notice, /Press the keys again/, 'fresh input required');
  assert.equal(h.sent(APPROVAL_METHODS.approve), 1);
  assert.equal(h.calls.release, 1, 'no input is replayed');
});

test('approval that leaves controls held keeps the page paused', () => {
  const h = harness();
  h.feed(pi('awaiting_approval'));
  h.feed(pi('monitoring', { controls_held: true, last_decision: decided('approved') }));
  assert.equal(h.state.recoveryLock, true);
  assert.equal(h.state.recoveryView.stage.phase, 'held');
  h.feed(pi('monitoring', { controls_held: false, last_decision: decided('approved') }));
  assert.equal(h.state.recoveryLock, false, 'unlocked once controls_held is false');
});

test('Stay stopped sends one decline; the page marks the mode stopped', async () => {
  const h = harness({ reply: method => { assert.equal(method, APPROVAL_METHODS.decline); return pi('cancelled', { last_decision: decided('declined') }); } });
  h.feed(pi('awaiting_approval'));
  await h.monitor.decline();
  assert.equal(h.calls.stopped, 1, 'Control shown as stopped (the robot stopped it)');
  assert.equal(h.state.controlRunning, false);
  assert.equal(h.state.recoveryLock, false);
  assert.match(h.state.recoveryView.notice, /stays stopped.*Start to begin a new session/);
  assert.equal(h.sent(APPROVAL_METHODS.decline), 1);
  assert.match(page(h), /stays stopped as you asked/, 'notice still shown after the mode stopped');
});

test('a timeout is reconciled with last_decision and never re-sent', async () => {
  // Applied, reply lost → status shows last_decision approved → unlock, one request.
  let applied = false;
  const lost = harness({ reply: () => { applied = true; throw new Error('timeout'); },
    statusAfter: () => applied ? pi('monitoring', { last_decision: decided('approved') }) : pi('awaiting_approval') });
  lost.feed(pi('awaiting_approval'));
  await lost.monitor.approve();
  assert.equal(lost.state.recoveryLock, false);
  assert.equal(lost.sent(APPROVAL_METHODS.approve), 1);
  // Not applied (yet) → uncertain: still paused, not re-sent, question not reopened.
  const dropped = harness({ reply: () => { throw new Error('timeout'); }, statusAfter: () => pi('awaiting_approval') });
  dropped.feed(pi('awaiting_approval'));
  await dropped.monitor.approve();
  assert.equal(dropped.state.recoveryView.decision, 'uncertain');
  assert.equal(dropped.state.recoveryLock, true);
  assert.match(dropped.state.recoveryView.notice, /could not be confirmed.*not sent again/);
  assert.match(page(dropped), /data-op="recovery-refresh"/, 'Check status offered');
  dropped.feed(pi('awaiting_approval', { last_error: 'x' }));
  await tick();
  assert.equal(dropped.sent(APPROVAL_METHODS.approve), 1, 'no automatic retry');
  assert.equal(dropped.calls.open, 1, 'not reopened automatically');
  // The delayed request arrives later: a normal poll settles it.
  dropped.feed(pi('monitoring', { last_decision: decided('approved') }));
  assert.equal(dropped.state.recoveryLock, false);
  assert.equal(dropped.state.recoveryView.decision, null);
  // Status unreadable as well: still paused, still one request.
  const offline = harness({ reply: () => { throw new Error('offline'); }, statusAfter: () => { throw new Error('offline'); } });
  offline.feed(pi('awaiting_approval'));
  await offline.monitor.approve();
  assert.equal(offline.state.recoveryLock, true);
  assert.equal(offline.sent(APPROVAL_METHODS.approve), 1);
});

test('robot rejections, stale IDs and a busy gateway are certain answers', async () => {
  const notUpright = harness({ reply: () => { throw rejected('Robot is no longer upright; continuation remains blocked'); }, statusAfter: () => pi('awaiting_approval') });
  notUpright.feed(pi('awaiting_approval'));
  await notUpright.monitor.approve();
  assert.match(notUpright.state.recoveryView.notice, /did not accept “Continue”: Robot is no longer upright/);
  assert.equal(notUpright.state.recoveryView.decision, null, 'not uncertain');
  assert.equal(notUpright.state.recoveryLock, true);
  notUpright.feed(pi('awaiting_approval', { last_error: 'y' }));
  assert.equal(notUpright.calls.open, 1, 'the refused question does not pop up again');
  assert.match(page(notUpright), /data-op="recovery-continue"/, 'the user may choose again by hand');

  const stale = harness({ reply: () => { throw rejected('Stale recovery_id or recovery is not awaiting approval'); }, statusAfter: () => pi('pausing', { recovery_id: ID2 }) });
  stale.feed(pi('awaiting_approval'));
  await stale.monitor.approve();
  assert.equal(stale.state.recoveryView.stage.id, ID2);
  assert.equal(stale.state.recoveryLock, true);

  const busy = harness({ reply: () => { const e = new Error('Another command request is still running'); e.code = 'ROBOT_BUSY'; throw e; }, statusAfter: () => pi('awaiting_approval') });
  busy.feed(pi('awaiting_approval'));
  await busy.monitor.approve();
  assert.match(busy.state.recoveryView.notice, /was not sent/);
  assert.equal(busy.state.recoveryView.decision, null);
});

test('Stop, Reset, mode changes and AUTO off invalidate a pending question', async () => {
  const h = harness({ reply: () => assert.fail('must not be sent') });
  h.feed(pi('awaiting_approval'));
  h.monitor.invalidate();
  assert.ok(h.calls.close >= 1, 'question closed');
  h.state.recoveryView.lastKey = null;
  h.feed(pi('awaiting_approval'));
  assert.equal(h.calls.open, 1, 'not reopened for the invalidated ID');
  await h.monitor.approve();
  assert.equal(h.sent(APPROVAL_METHODS.approve), 0);
  // The robot cancels it by itself (heartbeat lost) while the page still owns Mode 1.
  const self = harness();
  self.feed(pi('awaiting_approval'));
  self.feed(pi('cancelled', { last_decision: decided('cancelled') }));
  assert.match(self.state.recoveryView.notice, /cancelled by the robot.*Nothing was approved/);
  assert.equal(self.state.recoveryLock, true, 'controls stay held after cancellation');
  // The mode controller calls invalidateRecovery on pause (Stop/Reset/select/Start) and AUTO off.
  let invalidated = 0, editor = null;
  const state = { demo: true, robot: { id: 'r' }, page: 'control', robotMode: 1, controlMethod: 'pc', controlRunning: true, modeOwned: true, busy: false, revision: 0, recovery: { enabled: true } };
  const controller = createModeController({ state, command: async (m, p) => (m === 'SetAutoStandUp' ? { enabled: p[0] } : []),
    runWrite: async (label, task) => task(() => {}), render: () => {}, toast: () => {}, openEditor: (t, html, submit) => { editor = submit; }, closeEditor: () => {},
    releaseBody: () => {}, stopHead: () => {}, centerHead: async () => {}, startHeartbeat: () => {}, stopHeartbeat: () => {}, invalidateRecovery: () => { invalidated++; } });
  await controller.stop();
  assert.equal(invalidated, 1, 'Stop');
  await controller.select(5);
  assert.equal(invalidated, 2, 'mode change');
  state.robotMode = 1; await controller.reset();
  assert.equal(invalidated, 3, 'Reset');
  controller.operation('confirm-auto'); await editor();
  assert.equal(invalidated, 4, 'AUTO off');
});

test('reconnect / new robot forgets the old recovery', () => {
  const h = harness();
  h.feed(pi('awaiting_approval'));
  h.monitor.dismiss();
  h.monitor.reset();
  assert.equal(h.state.recoveryLock, false);
  assert.equal(h.state.recoveryView.dismissedId, null);
  h.feed(pi('awaiting_approval'));
  assert.equal(h.calls.open, 2, 'the question is asked again for a fresh connection');
});

test('live: unsupported robot or gateway shows the stages but no working buttons', async () => {
  // Older robot software: stages and the lock work; approval is not offered.
  const h = harness({ demo: false, catalog: liveCatalog, reply: () => assert.fail('no approval request on this robot') });
  for (const phase of ['pausing', 'standing_up', 'verifying', 'resuming']) h.feed(older(phase));
  assert.equal(h.state.recoveryLock, true);
  const resuming = page(h, { demo: false });
  assert.match(resuming, /<li class="current">Resuming automatically<\/li>/);
  assert.ok(!resuming.includes('>Awaiting approval<'), 'no approval step for older software');
  h.feed(older('monitoring'));
  assert.equal(h.state.recoveryLock, false);
  assert.match(h.state.recoveryView.notice, /resumed by itself.*does not ask for approval/);
  // A robot that waits for approval behind a gateway without the requests.
  const noGateway = harness({ demo: false, catalog: [{ method: 'GetAutoStandUpStatus' }], reply: () => assert.fail('not registered') });
  noGateway.feed(pi('awaiting_approval'));
  assert.equal(noGateway.calls.open, 0);
  await noGateway.monitor.approve();
  assert.ok(noGateway.calls.toasts.some(t => /cannot receive Continue/.test(t)));
  const html = page(noGateway, { demo: false });
  assert.match(html, /This website cannot answer yet/);
  assert.ok(!html.includes('data-op="recovery-continue"'));
  // Live robot + gateway with the contract: the question is offered.
  const ready = harness({ demo: false, catalog: liveCatalog });
  ready.feed(pi('awaiting_approval'));
  assert.equal(ready.calls.open, 1);
  // Failed recovery shows the robot's message.
  const failed = harness({ demo: false });
  failed.feed(pi('failed', { last_error: 'Robot did not become upright after 3 attempts; controls remain stopped', attempt: 3 }));
  assert.match(page(failed, { demo: false }), /Recovery failed.*Attempt 3 of 3.*Robot did not become upright after 3 attempts/s);
});

test('the page shows the question only while awaiting approval, only in a mode the robot reports', () => {
  const h = harness();
  h.feed(pi('retrying', { attempt: 1 }));
  let html = page(h);
  assert.match(html, /Fall recovery · Retrying — attempt 2 of 3/);
  assert.match(html, /<li class="current">Retrying — attempt 2 of 3<\/li>/);
  assert.ok(!html.includes('Robot recovered. Continue operations?'));
  h.feed(pi('awaiting_approval', { attempt: 2 }));
  html = page(h);
  assert.match(html, /Robot recovered\. Continue operations\?/);
  assert.match(html, /data-op="recovery-continue"[^>]*>Continue</);
  assert.match(html, /data-op="recovery-stay"[^>]*>Stay stopped</);
  assert.match(html, /Closing the question does not approve anything/);
  assert.match(page(h, { controlMethod: 'gamepad' }), /return the sticks to neutral/, 'Mode 1 Gamepad too');
  // This robot reports supported_modes [1]: after switching to Mode 4 the page (render → apply) shows nothing.
  h.state.robotMode = 4; h.monitor.apply(h.state.recovery);
  assert.ok(!page(h).includes('Fall recovery'), 'Mode 4 is not reported by this robot');
});

test('demo robot follows the Pi timeline: retry, finishing, approval, stale IDs, failure, cancel', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let enabled = true, declined = 0;
  const demo = createDemoRecovery({ autoEnabled: () => enabled, mode1Running: () => true, onDeclined: () => { declined++; } });
  const tag = () => { const s = demo.status(); return s.phase + (s.attempt || '') + (s.recovering ? '*' : ''); };
  const run = (until, stepMs) => { const seen = [];
    for (let i = 0; i < 30; i++) { if (seen.at(-1) !== tag()) seen.push(tag()); if (until(demo.status())) break; t.mock.timers.tick(stepMs); } return seen; };
  const ready = st => st.phase === 'awaiting_approval' && !st.recovering;
  demo.simulateFall({ outcome: 'recover', stepMs: 10 });
  assert.deepEqual(run(ready, 10),
    ['pausing*', 'preparing1*', 'standing_up1*', 'verifying1*', 'retrying1*', 'preparing2*', 'standing_up2*', 'verifying2*', 'awaiting_approval2*', 'awaiting_approval2']);
  const s = demo.status();
  assert.match(s.recovery_id, /^[0-9a-f]{32}$/);
  assert.deepEqual([s.awaiting_approval, s.controls_held, s.requires_fresh_input, s.max_attempts], [true, true, true, 3]);
  assert.throws(() => demo.approve(ID2), { code: 'ROBOT_REJECTED' });
  assert.throws(() => demo.newSession(), /approval is required/, 'Start cannot bypass approval');
  const after = demo.approve(s.recovery_id);
  assert.deepEqual([after.phase, after.controls_held, after.recovery_id, after.last_decision.decision, after.last_decision.recovery_id], ['monitoring', false, null, 'approved', s.recovery_id]);
  assert.throws(() => demo.approve(s.recovery_id), /Stale recovery_id/, 'a duplicate approval is refused');
  // Every attempt fails → failed, controls held, a new fall needs Stop + Start.
  demo.simulateFall({ outcome: 'fail', stepMs: 10 });
  const failed = run(st => st.phase === 'failed', 10);
  assert.equal(failed.at(-1), 'failed3');
  assert.ok(failed.includes('retrying2*'));
  assert.match(demo.status().last_error, /after 3 attempts/);
  assert.equal(demo.status().controls_held, true);
  assert.throws(() => demo.simulateFall({}), /press Stop, then Start/);
  demo.cancel(); demo.newSession();
  // Decline → cancelled, last_decision declined, Control stopped.
  demo.simulateFall({ stepMs: 1 }); run(ready, 1);
  const id = demo.status().recovery_id;
  assert.deepEqual([demo.decline(id).phase, demo.status().last_decision.decision, demo.status().controls_held, declined], ['cancelled', 'declined', true, 1]);
  demo.newSession();
  // Stop cancels a pending question.
  demo.simulateFall({ stepMs: 1 }); run(ready, 1);
  const pendingId = demo.status().recovery_id;
  demo.cancel();
  assert.equal(demo.status().phase, 'cancelled');
  assert.deepEqual([demo.status().last_decision.recovery_id, demo.status().last_decision.decision], [pendingId, 'cancelled']);
  demo.newSession();
  // Reply knobs: dropped (not applied), rejected (not applied), lost (applied).
  demo.simulateFall({ stepMs: 1 }); run(ready, 1);
  const knobId = demo.status().recovery_id;
  demo.setReplies({ approve: 'dropped' }); assert.throws(() => demo.approve(knobId), /not applied/);
  demo.setReplies({ approve: 'rejected' }); assert.throws(() => demo.approve(knobId), { code: 'ROBOT_REJECTED' });
  assert.equal(demo.status().phase, 'awaiting_approval');
  demo.setReplies({ approve: 'lost' }); assert.throws(() => demo.approve(knobId), /reply lost/);
  assert.equal(demo.status().last_decision.decision, 'approved');
  // AUTO off → disabled (cancelling anything pending).
  enabled = false; demo.disable();
  assert.equal(demo.status().phase, 'disabled');
  assert.throws(() => demo.simulateFall({}), /AUTO stand up on first/);
});

test('demo client: Start, Stop, AUTO off and Stay stopped behave like the Pi', async () => {
  const demo = createDemo();
  const status = () => demo.command('GetAutoStandUpStatus');
  const waitFor = async check => { const end = Date.now() + 3000; let s; while (!check(s = await status()) && Date.now() < end) await new Promise(r => setTimeout(r, 5)); return s; };
  const ready = st => st.phase === 'awaiting_approval' && !st.recovering;
  await demo.command('SetAutoStandUp', [true]);
  await assert.rejects(demo.command('DemoSimulateFall', [{ stepMs: 1 }]), /start Mode 1/);
  await demo.command('LoadFunc', [1]); await demo.command('StartFunc');
  await demo.command('DemoSimulateFall', [{ stepMs: 1 }]);
  let s = await waitFor(ready);
  assert.ok(ready(s));
  assert.deepEqual(await demo.command('GetRecoveryStatus'), s, 'GetRecoveryStatus is the same state');
  await assert.rejects(demo.command('StartFunc'), /approval is required/);
  assert.equal((await demo.command('ApproveRecovery', [s.recovery_id])).controls_held, false);
  // Stop cancels a pending question.
  await demo.command('DemoSimulateFall', [{ stepMs: 1 }]);
  await waitFor(ready);
  await demo.command('StopFunc');
  s = await status();
  assert.deepEqual([s.phase, s.last_decision.decision], ['cancelled', 'cancelled']);
  // Start releases it; Stay stopped marks Control stopped (a new fall needs Start).
  await demo.command('StartFunc');
  await demo.command('DemoSimulateFall', [{ stepMs: 1 }]);
  s = await waitFor(ready);
  await demo.command('DeclineRecovery', [s.recovery_id]);
  await assert.rejects(demo.command('DemoSimulateFall', [{ stepMs: 1 }]), /start Mode 1|press Stop/);
  // AUTO off while recovering cancels it.
  await demo.command('StartFunc');
  await demo.command('DemoSimulateFall', [{ stepMs: 1 }]);
  await demo.command('SetAutoStandUp', [false]);
  s = await status();
  assert.deepEqual([s.phase, s.last_decision.decision, s.controls_held], ['disabled', 'cancelled', true]);
});
