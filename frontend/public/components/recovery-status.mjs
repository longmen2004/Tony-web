// Mode 1 fall-recovery banner on the Control page (HTML only).
// The state comes from controls/recovery-monitor.mjs; buttons are handled in app.js:
//   recovery-continue, recovery-stay, recovery-refresh, recovery-notice-close,
//   demo-fall (demo only).
import { esc } from '../ui-core.mjs';
import { STAGE_STEPS, mode1Owned } from '../controls/recovery-monitor.mjs';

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
  return `<div class="recovery-approval" role="group" aria-label="Continue after recovery?">
      <strong>Robot recovered. Continue operations?</strong>
      <div class="mode-button-row">
        <button class="button primary" data-op="recovery-continue" ${sendingNow ? 'disabled' : ''}>${v.decision === 'approving' ? 'Sending…' : 'Continue'}</button>
        <button class="button" data-op="recovery-stay" ${sendingNow ? 'disabled' : ''}>${v.decision === 'declining' ? 'Sending…' : 'Stay stopped'}</button>
        ${v.decision === 'uncertain' ? '<button class="button subtle" data-op="recovery-refresh">Check status</button>' : ''}
      </div>
      <span class="mode-hint">Closing the question does not approve anything. Controls stay paused until the robot confirms. After Continue, press the keys again (old key presses are not replayed).${gamepad}</span>
    </div>`;
}

// What to tell the user for each stage (besides the stage name).
function stageText(stage) {
  switch (stage.phase) {
    case 'failed': return 'The robot could not recover by itself and holds its controls. Check it, then press Stop and Start again.';
    case 'cancelled': return 'Recovery was cancelled. The robot holds its controls until you press Stop, then Start.';
    case 'held': return 'The robot is holding its controls. Press Stop, then Start, to begin a new session.';
    case 'resuming': return 'This robot’s software resumes by itself after standing up; it does not ask for approval. The website already cleared its keyboard input.';
    case 'awaiting_approval': return '';
    default: return 'Movement controls are paused. Stop stays available.';
  }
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
  const attempt = stage.attempt ? `<span class="mono">Attempt ${stage.attempt}${stage.maxAttempts ? ` of ${stage.maxAttempts}` : ''}</span>` : '';
  return `<section class="recovery-banner ${tone}" role="alert" aria-live="assertive" data-recovery-phase="${esc(stage.phase)}">
      <div class="recovery-head"><strong>Fall recovery · ${esc(stage.label)}</strong>${attempt}</div>
      ${stage.phase === 'held' ? '' : `<ol class="recovery-steps">${steps}</ol>`}
      ${stageText(stage) ? `<p>${esc(stageText(stage))}</p>` : ''}
      ${stage.error ? `<p class="recovery-error"><strong>Robot message:</strong> <span class="mono">${esc(stage.error)}</span></p>` : ''}
      ${stage.phase === 'awaiting_approval' ? approvalBlock(state, stage, supported) : ''}
      ${v.notice ? `<p class="recovery-error">${esc(v.notice)}</p>` : ''}
    </section>`;
}
