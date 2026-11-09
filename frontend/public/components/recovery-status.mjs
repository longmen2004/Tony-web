// Fall recovery (Modes 1, 2, 3 and 4) on the page (HTML / text only):
//   recoveryStatus()      banner above the camera, with the approval buttons
//   recoveryPopup()       compact non-modal status popup (any page, polite live region)
//   approvalDialogText()  mode-specific wording for the #recovery-dialog question
// The state comes from controls/recovery-monitor.mjs; buttons are handled in app.js:
//   recovery-continue, recovery-stay, recovery-refresh, recovery-notice-close,
//   recovery-popup-dismiss, demo-fall (demo only).
import { esc } from '../ui-core.mjs';
import { STAGE_STEPS, mode1Owned, popupKey } from '../controls/recovery-monitor.mjs';
import { selectedMode } from '../controls/modes.mjs';

const isMode2 = state => (state.robotMode || 1) === 2;
const isMode3 = state => (state.robotMode || 1) === 3;
const isMode4 = state => (state.robotMode || 1) === 4;
// "Mode 1 · Control", "Mode 2 · Kick ball", "Mode 3 · Gesture control", "Mode 4 · Line following"
export const recoveryModeLabel = state => { const mode = selectedMode(state); return `Mode ${mode.id} · ${mode.name}`; };
const attemptText = stage => (stage.attempt ? `${stage.attempt}${stage.maxAttempts ? ` of ${stage.maxAttempts}` : ''}` : '');

// Which steps of the progress list are done / current for a stage.
function stepClass(stage, phase) {
  const order = STAGE_STEPS.map(([id]) => id);
  const index = order.indexOf(phase);
  if (stage.phase === 'resuming') return index < order.length - 1 ? 'done' : 'current'; // older Pi
  if (['failed', 'cancelled', 'held'].includes(stage.phase)) return index === 0 ? 'done' : '';
  const at = order.indexOf(stage.phase === 'retrying' ? 'preparing' : stage.phase);
  return index < at ? 'done' : index === at ? 'current' : '';
}

// The label of one step (the current step shows the stage's own label).
function stepLabel(stage, phase, name) {
  if (phase === 'preparing' && stage.phase === 'retrying') return stage.label;
  if (phase === 'awaiting_approval' && stage.phase === 'resuming') return 'Resuming automatically';
  return name;
}

function approvalBlock(state, stage, supported) {
  const v = state.recoveryView;
  if (v.invalidatedIds.includes(stage.id)) {
    return '<p class="recovery-note">This question was cancelled by Stop, Reset, a mode change or AUTO stand up off. Waiting for the robot to confirm.</p>';
  }
  if (!supported) {
    return '<p class="recovery-note"><strong>This website cannot answer yet.</strong> The robot is waiting, but Continue / Stay stopped is not available on this robot or gateway. Press Stop to end the mode.</p>';
  }
  if (stage.recovering) {
    return '<p class="recovery-note">Finishing the recovery… The question appears as soon as the robot is ready.</p>';
  }
  const sendingNow = v.decision === 'approving' || v.decision === 'declining';
  const gamepad = state.controlMethod === 'gamepad'
    ? ' With the gamepad, return the sticks to neutral after Continue.' : '';
  const continuation = (state.robotMode || 1) === 2
    ? ' After Continue, select or find the ball again and press Apply ball target. The old target is never reused.'
    : isMode3(state)
      ? ' Continue resumes gesture monitoring with a fresh, empty trace: show one index finger to start a new trace. Nothing traced before the fall runs. Stay stopped ends this Gesture control session.'
      : isMode4(state)
        ? ' Line following does not resume by itself. Continue asks the robot once to follow the line again from a fresh camera view; the line position seen before the fall is not reused. First check in the camera that the line is in front of the robot. Stay stopped ends this Line following session.'
        : ' After Continue, press the keys again (old key presses are not replayed).';
  return `<div class="recovery-approval" role="group" aria-label="${esc(recoveryModeLabel(state))}: continue after recovery?">
      <strong>Robot recovered. Continue operations?</strong>
      <div class="mode-button-row">
        <button class="button primary" data-op="recovery-continue" ${sendingNow ? 'disabled' : ''}>${v.decision === 'approving' ? 'Sending…' : 'Continue'}</button>
        <button class="button" data-op="recovery-stay" ${sendingNow ? 'disabled' : ''}>${v.decision === 'declining' ? 'Sending…' : 'Stay stopped'}</button>
        ${v.decision === 'uncertain' ? '<button class="button subtle" data-op="recovery-refresh">Check status</button>' : ''}
      </div>
      <span class="mode-hint">Closing the question does not approve anything. Controls stay paused until the robot confirms.${continuation}${gamepad}</span>
    </div>`;
}

// What to tell the user for each stage (besides the stage name).
function stageText(stage, state) {
  switch (stage.phase) {
    case 'failed': return 'The robot could not recover by itself and holds its controls. Check it, then press Stop and Start again.';
    case 'cancelled': return 'Recovery was cancelled. The robot holds its controls until you press Stop, then Start.';
    case 'held': return 'The robot is holding its controls. Press Stop, then Start, to begin a new session.';
    case 'resuming': return 'This robot’s software resumes by itself after standing up; it does not ask for approval. The website already cleared its keyboard input.';
    case 'awaiting_approval': return '';
    default: return isMode2(state)
      ? 'Kick Ball is paused and no ball target is sent. Stop stays available.'
      : isMode3(state)
        ? 'Gesture control is suspended: hand gestures are ignored and the unfinished trace was discarded. Stop stays available.'
        : isMode4(state)
          ? 'Line following is paused: the robot does not follow the line while it recovers. Stop stays available.'
          : 'Movement controls are paused. Stop stays available.';
  }
}

// Short one-line message for the compact popup.
function popupMessage(stage, state) {
  switch (stage.phase) {
    case 'pausing': return 'Fall detected. Controls are paused.';
    case 'preparing': return 'Preparing to stand (stand_slow).';
    case 'standing_up': return 'Attempting to stand up.';
    case 'verifying': return 'Checking that the robot is upright.';
    case 'retrying': return 'Stand-up did not succeed. Trying again.';
    case 'awaiting_approval': return stage.recovering
      ? 'Finishing the recovery…'
      : 'Robot recovered. Answer Continue or Stay stopped above the camera on the Control page.';
    case 'failed': return 'Could not recover. Check the robot, then press Stop and Start.';
    case 'cancelled': return 'Recovery cancelled. Press Stop, then Start.';
    case 'held': return 'The robot holds its controls. Press Stop, then Start.';
    case 'resuming': return 'Resuming automatically (no approval on this robot).';
    default: return isMode2(state) ? 'Kick Ball is paused.' : isMode3(state) ? 'Gesture control is suspended.'
      : isMode4(state) ? 'Line following is paused.' : 'Controls are paused.';
  }
}

// Compact non-modal popup. Returns '' when there is nothing to show (idle / resolved /
// dismissed for this phase). It never takes focus and has no key handling of its own.
export function recoveryPopup(state) {
  const v = state.recoveryView, stage = v?.stage;
  if (!stage || v.popupDismissed === popupKey(stage)) return '';
  const tone = ['failed', 'cancelled', 'held'].includes(stage.phase) ? 'error' : stage.phase === 'awaiting_approval' ? 'warn' : 'active';
  const auto = state.recovery ? state.recovery.enabled ? 'On' : 'Off' : 'Unavailable';
  const attempt = attemptText(stage);
  return `<div class="recovery-popup ${tone}" data-recovery-popup="${esc(stage.phase)}">
      <div class="recovery-popup-head"><strong>Auto stand-up recovery</strong><button type="button" class="recovery-popup-close" data-op="recovery-popup-dismiss" aria-label="Hide this recovery status until the phase changes">×</button></div>
      <dl class="recovery-popup-facts">
        <div><dt>Mode</dt><dd>${esc(recoveryModeLabel(state))}</dd></div>
        <div><dt>Auto stand-up</dt><dd>${auto}</dd></div>
        <div><dt>Phase</dt><dd>${esc(stage.label)}</dd></div>
        ${attempt ? `<div><dt>Attempt</dt><dd class="mono">${attempt}</dd></div>` : ''}
      </dl>
      <p>${esc(popupMessage(stage, state))}</p>
    </div>`;
}

// Text for the "Continue operations?" dialog (index.html #recovery-dialog), per mode.
export function approvalDialogText(state) {
  const mode = selectedMode(state);
  const eyebrow = `MODE ${mode.id} · FALL RECOVERY`;
  const body = isMode2(state)
    ? 'The robot stood up and Kick Ball is paused. <strong>Continue</strong> lets Kick Ball run again after you select or find the ball and press <strong>Apply ball target</strong>; the old target is never reused. <strong>Stay stopped</strong> keeps the robot stopped and ends this Kick ball session.'
    : isMode3(state)
      ? 'The robot stood up and Gesture control is suspended. <strong>Continue</strong> resumes gesture monitoring with a fresh, empty trace: show one index finger to start a new trace. Nothing traced before the fall runs, and Continue itself does not move the robot. <strong>Stay stopped</strong> keeps the robot stopped and ends this Gesture control session.'
      : isMode4(state)
        ? `<strong>${esc(recoveryModeLabel(state))}</strong>: the robot stood up and Line following is paused; it does not resume by itself. <strong>Continue</strong> asks the robot once to follow the line again, starting from a fresh camera view: the line position seen before the fall is not reused. First check in the camera that the line is in front of the robot. <strong>Stay stopped</strong> keeps the robot stopped and ends this Line following session.`
        : 'The robot stood up and is paused. <strong>Continue</strong> lets you control it again with fresh key presses or gamepad input. <strong>Stay stopped</strong> keeps it stopped and ends this Control session.';
  return { eyebrow, body };
}

export function recoveryStatus(state, { supported = false } = {}) {
  const v = state.recoveryView;
  if (!v) return '';
  const stage = v.stage;
  const demoTools = state.demo && mode1Owned(state) && !stage
    ? `<div class="recovery-demo"><span class="mode-hint">Demo only:</span><button class="button small" data-op="demo-fall" data-outcome="recover">Simulate a fall</button><button class="button small" data-op="demo-fall" data-outcome="fail">Simulate a failed recovery</button></div>`
    : '';
  if (!stage) {
    return v.notice || demoTools
      ? `<section class="recovery-banner info" role="status">${v.notice ? `<p>${esc(v.notice)}</p><button class="button small subtle" data-op="recovery-notice-close" aria-label="Dismiss">OK</button>` : ''}${demoTools}</section>`
      : '';
  }
  const tone = ['failed', 'cancelled', 'held'].includes(stage.phase) ? 'error' : stage.phase === 'awaiting_approval' ? 'warn' : 'active';
  const steps = STAGE_STEPS.map(([phase, name]) => `<li class="${stepClass(stage, phase)}">${esc(stepLabel(stage, phase, name))}</li>`).join('');
  const attempt = `<span class="mono">${esc(recoveryModeLabel(state))}${stage.attempt ? ` · Attempt ${attemptText(stage)}` : ''}</span>`;
  return `<section class="recovery-banner ${tone}" role="alert" aria-live="assertive" data-recovery-phase="${esc(stage.phase)}">
      <div class="recovery-head"><strong>Fall recovery · ${esc(stage.label)}</strong>${attempt}</div>
      ${stage.phase === 'held' ? '' : `<ol class="recovery-steps">${steps}</ol>`}
      ${stageText(stage, state) ? `<p>${esc(stageText(stage, state))}</p>` : ''}
      ${stage.error ? `<p class="recovery-error"><strong>Robot message:</strong> <span class="mono">${esc(stage.error)}</span></p>` : ''}
      ${stage.phase === 'awaiting_approval' ? approvalBlock(state, stage, supported) : ''}
      ${v.notice ? `<p class="recovery-error">${esc(v.notice)}</p>` : ''}
    </section>`;
}
