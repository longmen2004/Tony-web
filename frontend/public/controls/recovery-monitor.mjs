// Fall recovery for the modes reported by the Pi (supported_modes: Modes 1, 2 and, on
// updated Pi software, Mode 3 Gesture control and Mode 4 Line following).
// A mode is followed ONLY when the robot lists it in supported_modes.
//
// Pi contract: pi_pc_movement/MODE1_RECOVERY_APPROVAL.md (written by the Pi side).
// The page reads GetAutoStandUpStatus, which on the approval-capable Pi returns the same
// expanded state as GetRecoveryStatus:
//   phase         pausing → preparing → standing_up → verifying
//                 (→ retrying → preparing → …, at most max_attempts = 3)
//                 → awaiting_approval   or   failed / cancelled
//   recovery_id   32-character ID of the current recovery (null after a decision)
//   attempt, max_attempts, recovering, awaiting_approval, controls_held,
//   requires_fresh_input, last_error, last_decision {recovery_id, decision, time}
//
// While the robot recovers or waits for approval, the website:
//   * blocks body/head movement and new action commands (manualPC() returns false),
//   * clears held keys / pointer input and stops movement renewals,
//   * keeps Stop, the camera, the status and the mode Heartbeat running.
// After a successful stand-up the robot stays paused and the page asks
//   "Robot recovered. Continue operations?"   [Continue]   [Stay stopped]
//   Continue     → ApproveRecovery(recovery_id)
//   Stay stopped → DeclineRecovery(recovery_id)   (the robot marks Control stopped)
// Each request is sent ONCE. What happened is read from the robot's own record
// (`last_decision` for that ID). After a timeout the request is never sent again.
//
// Older Pi software (phase "resuming", no `controls_held`) resumes by itself after
// standing up. The page then shows the stages, pauses its own inputs and says that
// approval is not available on that robot.

import { hasCommand } from '../ui-core.mjs';
import { robotModes } from './modes.mjs';

export const APPROVAL_METHODS = { approve: 'ApproveRecovery', decline: 'DeclineRecovery' };
export const STATUS_METHOD = 'GetAutoStandUpStatus'; // works on old and new Pi software

// Robot phase -> label shown on the page. Every stage pauses the movement inputs.
const STAGES = {
  pausing: 'Fall detected',
  preparing: 'Preparing',
  standing_up: 'Standing up',
  verifying: 'Verifying upright',
  retrying: 'Retrying',
  awaiting_approval: 'Awaiting approval',
  failed: 'Recovery failed',
  cancelled: 'Recovery cancelled',
  resuming: 'Resuming automatically', // older Pi software only
  held: 'Controls held by the robot'   // not a Pi phase: controls_held while monitoring/disabled
};
// The progress list shown while recovering (in order).
export const STAGE_STEPS = [
  ['pausing', 'Fall detected'], ['preparing', 'Preparing'], ['standing_up', 'Standing up'],
  ['verifying', 'Verifying upright'], ['awaiting_approval', 'Awaiting approval']
];

const whole = value => (Number.isInteger(value) && value > 0 ? value : null);

// One robot status -> stage to show, or null when there is nothing to show.
export function recoveryStage(status) {
  if (!status || typeof status !== 'object') return null;
  let phase = String(status.phase || '');
  if (!STAGES[phase] || phase === 'held') {
    if (status.controls_held !== true) return null; // monitoring / disabled: nothing to show
    phase = 'held';
  }
  let attempt = whole(status.attempt);
  const maxAttempts = whole(status.max_attempts);
  // During "retrying" the Pi still reports the attempt that just failed.
  if (phase === 'retrying' && attempt) attempt = maxAttempts ? Math.min(attempt + 1, maxAttempts) : attempt + 1;
  const label = phase === 'retrying'
    ? `Retrying — attempt ${attempt ?? '?'}${maxAttempts ? ` of ${maxAttempts}` : ''}`
    : STAGES[phase];
  return {
    phase, label, attempt, maxAttempts,
    id: typeof status.recovery_id === 'string' && status.recovery_id ? status.recovery_id : null,
    error: status.last_error ? String(status.last_error) : null,
    recovering: status.recovering === true,
    controlsHeld: status.controls_held === true
  };
}

// Does this status come from Pi software that supports approval?
export const approvalContract = status =>
  typeof status?.controls_held === 'boolean' && typeof status?.awaiting_approval === 'boolean';

// Can this page send Continue / Stay stopped? The robot must report the approval
// contract, and (live) the gateway must register both requests. Demo simulates both.
export function canApprove(state) {
  if (!approvalContract(state.recovery)) return false;
  if (state.demo) return true;
  return hasCommand(state.catalog || [], APPROVAL_METHODS.approve, state.hardware)
    && hasCommand(state.catalog || [], APPROVAL_METHODS.decline, state.hardware);
}

// The robot's record of a decision for one recovery: 'approved' | 'declined' | 'cancelled' | null.
export const decisionFor = (status, id) =>
  id && status?.last_decision?.recovery_id === id ? String(status.last_decision.decision || '') || null : null;

// Mode 1 started and owned by this tab (Manual PC or Gamepad).
export const mode1Owned = state => (state.robotMode || 1) === 1 && !!state.controlRunning && !!state.modeOwned;
// Modes this website can follow. The robot must ALSO report the mode (supportedRecoveryModes).
export const RECOVERY_MODES = [1, 2, 3, 4];
export const recoveryOwned = state => RECOVERY_MODES.includes(state.robotMode || 1) && !!state.controlRunning && !!state.modeOwned;
// Modes the robot says AUTO stand up covers. Older Pi software sends no list: Mode 1 only.
export const supportedRecoveryModes = status => (Array.isArray(status?.supported_modes) ? status.supported_modes : [1]);
const supportsCurrentMode = (state, status) => supportedRecoveryModes(status).includes(state.robotMode || 1);
// "Mode 1 · Control, Mode 3 · Gesture control" — only modes the robot reports.
export const recoveryModesText = status => robotModes
  .filter(mode => RECOVERY_MODES.includes(mode.id) && supportedRecoveryModes(status).includes(mode.id))
  .map(mode => `Mode ${mode.id} · ${mode.name}`).join(', ');

// Identity of the phase the compact status popup is showing. Dismissing the popup hides it
// for this key only; a new phase (or a new recovery) shows it again.
export const popupKey = stage => (stage ? `${stage.id || ''}|${stage.phase}` : null);

const isStatus = value => !!value && typeof value === 'object' && !Array.isArray(value) && 'phase' in value;

// ctx: { state, command, render, toast, releaseInputs, openDialog, closeDialog, markStopped }
export function createRecoveryMonitor(ctx) {
  const { state, command, render, toast, releaseInputs, markStopped = () => {} } = ctx;
  // The dialog's "close" event arrives later than close() is called, so remember which
  // recovery the open dialog belongs to. Only a close by the user counts as "dismissed".
  let dialogFor = null;
  const openDialog = id => { dialogFor = id; (ctx.openDialog || (() => {}))(); };
  const closeDialog = () => { dialogFor = null; (ctx.closeDialog || (() => {}))(); };

  // decision: null | 'approving' | 'declining' | 'uncertain'
  // awaitingId: the recovery the robot asked us about (kept until the robot records a decision)
  const fresh = () => ({ stage: null, lastKey: null, previousPhase: null, awaitingId: null,
    dismissedId: null, invalidatedIds: [], decision: null, decisionId: null, notice: '', popupDismissed: null });
  state.recoveryView = fresh();
  state.recoveryLock = false;
  const view = () => state.recoveryView;
  const sending = () => view().decision === 'approving' || view().decision === 'declining';
  const supported = () => canApprove(state);

  function setLock(locked) {
    if (locked && !state.recoveryLock) releaseInputs(); // clear held keys/pointer, stop renewals
    state.recoveryLock = locked;
  }

  // Should the question be open right now? Only when the robot really waits for it.
  function wantsDialog(stage) {
    const v = view();
    return !!stage && stage.phase === 'awaiting_approval' && !!stage.id && !stage.recovering && supported()
      && stage.id !== v.dismissedId && !v.invalidatedIds.includes(stage.id) && v.decision === null;
  }

  // The robot recorded a decision for the recovery it asked us about.
  function settle(decision) {
    const v = view();
    v.awaitingId = null; v.decision = null; v.decisionId = null;
    closeDialog();
    if (decision === 'approved') {
      if ((state.robotMode || 1) === 2) {
        ctx.approved?.(2);
        v.notice = 'Recovery approved. Kick Ball remains paused: select or find the ball again, then press Apply ball target to continue.';
      } else if ((state.robotMode || 1) === 3) {
        v.notice = 'Continuing — the robot watches for gestures again with a fresh, empty trace. Show one index finger to start a new trace; nothing traced before the fall will run.';
      } else if ((state.robotMode || 1) === 4) {
        ctx.approved?.(4); // the Pi kept the line colour; the page drops any draft marker
        v.notice = 'Continuing — the robot confirmed. Line following starts again from a fresh camera view; the line position seen before the fall is not reused. Keep Stop within reach.';
      } else {
        v.notice = 'Continuing — the robot confirmed. Press the keys again to move.';
      }
    } else if (decision === 'declined') {
      // The robot marked Control stopped. Show the same in the page; Start begins a new session.
      v.notice = 'The robot stays stopped as you asked. Press Start to begin a new session.';
      state.recoveryView = { ...fresh(), notice: v.notice, dismissedId: v.dismissedId, invalidatedIds: v.invalidatedIds };
      state.recoveryLock = false;
      markStopped();
    } else {
      v.notice = 'The pending question was cancelled by the robot (Stop, Reset, mode exit, lost heartbeat or AUTO stand up off). Nothing was approved.';
    }
    toast(state.recoveryView.notice, decision === 'approved' ? undefined : 'error');
  }

  // Feed every new status here. Returns true if the page changed.
  function apply(status) {
    const v = view();
    if (!recoveryOwned(state) || !supportsCurrentMode(state, status)) {
      if (!v.stage && !state.recoveryLock) return false;
      state.recoveryView = { ...fresh(), notice: v.notice, dismissedId: v.dismissedId, invalidatedIds: v.invalidatedIds };
      state.recoveryLock = false; closeDialog();
      return true;
    }
    const stage = recoveryStage(status);
    const last = status?.last_decision;
    const key = [stage?.id, stage?.phase, stage?.attempt, stage?.error, stage?.recovering, stage?.controlsHeld,
      status?.resume_requires_fresh_target, last?.recovery_id, last?.decision].join('|');
    if (key === v.lastKey) return false; // duplicate status update: nothing to do
    v.lastKey = key;
    const before = v.previousPhase;
    v.previousPhase = stage?.phase || null;
    v.stage = stage;
    if (!stage && (state.robotMode || 1) === 2 && status?.resume_requires_fresh_target === true) {
      ctx.approved?.(2);
      v.notice = 'Kick Ball is paused after recovery. Select or find the ball again, then press Apply ball target to continue.';
    }
    if (stage?.phase === 'awaiting_approval' && stage.id) v.awaitingId = stage.id;
    if (v.decision === 'uncertain' && stage?.id && stage.id !== v.decisionId) { v.decision = null; v.decisionId = null; }

    if (stage) {
      setLock(true);
      if (!before) { v.notice = ''; toast(`Fall recovery: ${stage.label}. Movement controls are paused.`, 'error'); }
      if (stage.phase !== 'awaiting_approval') closeDialog();
      else if (wantsDialog(stage) && dialogFor !== stage.id) openDialog(stage.id);
    } else {
      // Back to normal. Inputs were cleared; the user presses keys again to move.
      setLock(false); closeDialog();
      if (before === 'resuming') v.notice = 'The robot stood up and resumed by itself — its current software does not ask for approval. Keyboard input was cleared: press the keys again to move.';
      else if (before && (state.robotMode || 1) === 2) { if (!v.notice) v.notice = 'Recovery ended. Check the robot and the camera view before you continue Kick Ball.'; }
      else if (before && (state.robotMode || 1) === 3) v.notice = 'Recovery ended. Any unfinished gesture trace was discarded: show one index finger to start a new trace.';
      else if (before && (state.robotMode || 1) === 4) v.notice = 'Recovery ended. Check in the camera that the line is in front of the robot; the line position seen before the fall is not reused.';
      else if (before) v.notice = 'Recovery ended. Keyboard input was cleared: press the keys again to move.';
    }
    const decided = decisionFor(status, v.awaitingId);
    if (decided) settle(decided);
    return true;
  }

  // Continue / Stay stopped. Sends ONE request; never retries by itself.
  async function decide(kind) {
    const v = view(), stage = v.stage;
    if (sending() || !stage || stage.phase !== 'awaiting_approval' || !stage.id) return;
    if (!supported()) { toast('This robot cannot receive Continue / Stay stopped (its software or the gateway does not support approval). Press Stop.', 'error'); return; }
    if (stage.recovering) { toast('The robot is still finishing the recovery. Wait for the question to become available.', 'error'); return; }
    if (v.invalidatedIds.includes(stage.id)) { toast('That question was cancelled. Check the robot first.', 'error'); return; }
    const id = stage.id, label = kind === 'approve' ? 'Continue' : 'Stay stopped';
    v.decision = kind === 'approve' ? 'approving' : 'declining';
    v.decisionId = id;
    v.dismissedId = id; // after a click the popup never reopens for this recovery; the banner keeps the buttons
    closeDialog();      // progress is shown in the page banner ("Sending…")
    render();

    let reply = null, failure = null;
    try { reply = await command(kind === 'approve' ? APPROVAL_METHODS.approve : APPROVAL_METHODS.decline, [id]); }
    catch (error) { failure = error; }
    // What really happened is the robot's own record. Read it (read-only) when the
    // reply did not include it. The request itself is never sent again.
    let status = isStatus(reply) ? reply : null;
    if (!status) { try { status = await command(STATUS_METHOD); } catch { status = null; } }
    const current = view();
    if (current !== v) return; // robot changed or demo toggled meanwhile: forget it
    if (status) { state.recovery = status; v.lastKey = null; apply(status); }
    if (decisionFor(status, id)) { render(); return; } // settled inside apply()

    v.decision = null; // the branches below say what is known
    if (failure?.code === 'ROBOT_BUSY') {
      v.notice = `“${label}” was not sent: another request was still running. Choose again.`;
    } else if (failure?.code === 'ROBOT_REJECTED') { // the robot answered "no": certain, not applied
      v.notice = `The robot did not accept “${label}”: ${failure.details?.reason || failure.message}. Nothing changed; controls stay paused.`;
    } else if (status?.recovery_id && status.recovery_id !== id) {
      v.notice = 'That question is no longer current. The robot reported a newer recovery; nothing was approved.';
    } else {
      // Timeout / lost reply / no record yet: the outcome is unknown. Do NOT resend.
      v.decision = 'uncertain'; v.decisionId = id;
      v.notice = failure
        ? `“${label}” could not be confirmed (${failure.message || 'no reply'}). It was not sent again. Controls stay paused while the page keeps checking the robot.`
        : `The robot has not recorded “${label}” yet. It was not sent again. Controls stay paused while the page keeps checking the robot.`;
    }
    toast(v.notice, 'error'); render();
  }

  return {
    apply,
    approve: () => decide('approve'),
    decline: () => decide('decline'),
    // Called from the dialog's "close" event; ignored when the website closed it itself.
    // Closing is NOT approval; the question is not reopened, it stays in the page banner.
    dismiss() { if (!dialogFor) return; view().dismissedId = dialogFor; dialogFor = null; render(); },
    // The compact status popup: hide it for the current phase only. Changes nothing on the robot
    // and does not touch the input lock or the approval question.
    dismissPopup() { const v = view(); if (!v.stage) return; v.popupDismissed = popupKey(v.stage); render(); },
    // Read the robot's status again (read-only). The website never re-sends a decision;
    // after an uncertain result the user may choose again with a click.
    async refresh() {
      try { state.recovery = await command(STATUS_METHOD); } catch (error) { toast(`Status could not be read: ${error.message}`, 'error'); return; }
      view().lastKey = null; apply(state.recovery); render();
    },
    // Stop, Reset, mode change, Start, restart or AUTO off: a pending question no longer counts.
    invalidate() {
      const v = view(), id = v.stage?.id || v.awaitingId;
      if (id && !v.invalidatedIds.includes(id)) v.invalidatedIds.push(id);
      if (!sending()) { v.decision = null; v.decisionId = null; }
      v.notice = '';
      closeDialog();
    },
    // New robot, demo on/off or disconnect: forget everything.
    reset() { state.recoveryView = fresh(); state.recoveryLock = false; closeDialog(); },
    supported,
    get dialogWanted() { return wantsDialog(view().stage); }
  };
}
