import { esc, icon } from '../ui-core.mjs';
import { ready } from '../shared/view-helpers.mjs';
import { supportedRecoveryModes } from '../controls/recovery-monitor.mjs';
import { freshLineSelection, lineApplyBlocker, lineSelectBlocker } from '../controls/line-selection.mjs';

// Control rail for Mode 4 "Line following". HTML only: the operations live in
// controls/line-selection.mjs (Select / Clear / Apply) and controls/mode-controller.mjs
// (Start / Stop). The live camera stays on the left; Start / Stop / Reboot stay in the global bar.
//
// Ordered workflow:
//   1. Start Mode 4          data-op="mode-start" — the SAME operation as the global Start
//                            button, so it obeys the same running / busy state and never starts twice.
//   2. Select line           data-op="line-select" arms one click on the camera picture.
//   3. Apply line            data-op="line-apply": SetThreshold(4,t) once, then SetPoint(4,[x,y]) once,
//                            confirmed only by a read-only GetRGBValue(4) colour readback.
//      Clear / choose again  data-op="line-clear";   Stop  data-op="mode-stop".
//
// What the text may claim (the installed Functions/VisualPatrol.py on the robot):
//   * Start: the head moves to its saved position, then the robot watches the floor. It does
//     not walk until a line colour has been applied (no target_color → no steering).
//   * It searches three bands in the lower half of the picture, middle half only
//     (the left and right quarters are ignored), and marks line pieces with red boxes.
//   * Line near the centre → go_forward; to the right → turn_right_small_step;
//     to the left → turn_left_small_step; no line → stands still (it does not search).
//   * The robot reports the picked colour (GetRGBValue) but no line position or line-lost state.
//   * AUTO stand up covers Mode 4 only when GetAutoStandUpStatus.supported_modes includes 4.

function autoStandUpLine(state) {
  if (!state.recovery) return 'AUTO stand up status is unavailable, so fall recovery for this mode is unknown.';
  if (!supportedRecoveryModes(state.recovery).includes(4)) {
    return 'This robot does not report fall recovery for Mode 4: AUTO stand up does not cover Line following here. If the robot falls, press Stop.';
  }
  return `AUTO stand up covers Mode 4 on this robot (currently ${state.recovery.enabled ? 'On' : 'Off'}). After a fall, line following is paused and does not resume by itself. Once the robot stands, Continue lets it follow the line again from a fresh camera view; Stay stopped ends the session.`;
}

const fixed = value => typeof value === 'number' && Number.isFinite(value) ? value.toFixed(2) : '—';

// The one sentence that says where the user is in the workflow.
function lineStatus(state, selection) {
  if (!state.controlRunning) return { tone: '', text: 'Step 1: press Start Mode 4. Start only opens Mode 4 camera processing and waits for line selection; the robot does not walk yet.' };
  if (state.recoveryLock) return { tone: 'warn', text: 'Paused for fall recovery. Line selection waits until the recovery is finished.' };
  if (selection.applying) return { tone: '', text: 'Applying: sending the threshold once, then the line point once, then checking the colour the robot reports…' };
  if (selection.armed) return { tone: '', text: 'Click once on the line in the camera picture.' };
  if (selection.draft) return { tone: '', text: `Line point selected at X ${fixed(selection.draft.x)} · Y ${fixed(selection.draft.y)}. Nothing is sent yet: press Apply line and start following.` };
  if (selection.result) return { tone: selection.result.status === 'confirmed' ? 'ok' : 'warn', text: selection.result.message };
  return { tone: '', text: 'Mode 4 started: waiting for line selection. The robot does not walk until you apply a line. Press Select line.' };
}

// Stepper shown above the camera (redesign 2026-11, slide M4). Status only: no buttons here,
// so the workflow buttons below keep their order and nothing can be started twice.
export function lineStepper(state) {
  const selection = state.lineSelection || freshLineSelection();
  const running = !!state.controlRunning, applied = selection.applied, picked = selection.draft || applied;
  const chip = (n, label, done, active) => `<li class="line-chip${done ? ' done' : ''}${active ? ' active' : ''}"><span class="line-chip-num" aria-hidden="true">${n}</span>${label}${done ? ' <span aria-hidden="true">✓</span><span class="sr-only">(done)</span>' : ''}</li>`;
  return `<ol class="line-stepper" aria-label="Line following steps">
    ${chip(1, 'Start Mode 4', running, !running)}
    ${chip(2, `Select line${picked ? ` · X ${fixed(picked.x)} Y ${fixed(picked.y)}` : ''}`, !!picked, running && !picked)}
    ${chip(3, applied ? 'Following the line' : 'Apply &amp; follow', !!applied, !!selection.draft && !applied)}
  </ol>`;
}

export function lineFollowingGuide(state) {
  const selection = state.lineSelection || freshLineSelection();
  const running = !!state.controlRunning, busy = !!state.busy;
  const selectBlocker = lineSelectBlocker(state), applyBlocker = lineApplyBlocker(state);
  const status = lineStatus(state, selection);
  const applied = selection.applied;
  const step = (n, done, active) => `class="m2-card line-step${done ? ' done' : ''}${active ? ' active' : ''}" data-line-step="${n}"`;
  const swatch = applied?.rgb ? `<span class="line-swatch" style="background:rgb(${applied.rgb.map(Number).join(',')})" aria-hidden="true"></span>` : '';
  const title = (code, text) => `<h4 class="m2-card-title"><span class="m2-code">${code}</span>${text}</h4>`;
  return `<section class="mode-settings line-guide" aria-labelledby="line-title"><h3 id="line-title" class="sr-only">Line following</h3>
    <ol class="line-workflow m2-cards">
      <li ${step(1, running, !running)}>${title('D1', 'Line selection')}
        <div class="line-start"><div class="line-step-head"><span class="line-step-num" aria-hidden="true">1</span><strong>Start Mode 4</strong></div>
        <span class="mode-hint">Opens Mode 4 camera processing and waits for line selection. The robot does not walk yet.</span>
        <button class="button ${running ? '' : 'primary'}" data-op="mode-start" ${!ready(state) || busy || running ? 'disabled' : ''}>${icon('play')} ${running ? 'Mode 4 started' : 'Start Mode 4'}</button></div>
        <div class="line-step-head"><span class="line-step-num" aria-hidden="true">2</span><strong>Select the line</strong></div>
        <p class="mode-hint">Press Select line, then click once directly on the line in the camera picture.</p>
        <div class="mode-button-row"><button class="button ${selection.armed || !running ? '' : 'primary'}" data-op="line-select" aria-pressed="${selection.armed}" ${selectBlocker && !selection.armed ? 'disabled' : ''}>${selection.armed ? 'Cancel selecting' : selection.draft || applied ? 'Select line again' : 'Select line'}</button>
        <button class="button" data-op="line-clear" ${!selection.draft && !selection.armed ? 'disabled' : ''}>Clear / choose again</button></div>
        <p class="line-point" id="line-point">Selected point: ${selection.draft ? `X ${fixed(selection.draft.x)} · Y ${fixed(selection.draft.y)}` : '—'}</p>
        ${selectBlocker && running ? `<span class="mode-hint">${esc(selectBlocker)}</span>` : ''}
      </li>
      <li ${step(2, !!applied, !!selection.draft)}>${title('D2', 'Apply')}
        <div class="line-step-head"><span class="line-step-num" aria-hidden="true">3</span><strong>Apply line and start following</strong></div>
        <div class="mode-fields line-fields"><label>Color threshold<input id="line-threshold" type="number" min="0" max="1" step=".01" value="${esc(selection.threshold)}" aria-describedby="line-threshold-help" ${running ? '' : 'disabled'}></label></div>
        <span id="line-threshold-help" class="mode-hint">How wide a range of colours around the picked one counts as the line, 0 to 1. Start at 0.30; raise it in small steps if the line is not found.</span>
        <div class="mode-button-row line-apply-row"><button class="button primary" data-op="line-apply" aria-describedby="line-apply-warning" ${applyBlocker ? 'disabled' : ''}>${selection.applying ? 'Applying…' : 'Apply line and start following'}</button>
        <button class="mode-stop" data-op="mode-stop" ${!ready(state) ? 'disabled' : ''}>■ Stop</button></div>
        <span id="line-apply-hint" class="mode-hint">${esc(applyBlocker)}</span>
      </li>
      <li class="m2-card m2-safety line-confirm">${title('D3', 'Confirmation')}
        <p id="line-status" class="line-status ${status.tone}" role="status" aria-live="polite">${esc(status.text)}</p>
        ${applied?.rgb ? `<p class="line-applied" id="line-applied">${swatch}Following line colour RGB ${esc(applied.rgb.join(', '))} · point X ${fixed(applied.x)} · Y ${fixed(applied.y)} · threshold ${fixed(applied.threshold)}</p>` : ''}
        <p id="line-apply-warning" class="line-warning" role="note"><strong>The robot starts walking as soon as it has the line colour.</strong> Keep the path clear, stay next to the robot and keep <strong>■ Stop</strong> within reach; Stop is a software stop, not an instant emergency stop.</p>
        <p class="m2-fall">The robot’s setters may time out even when applied. Success shows only when a read-back confirms the line colour; nothing is resent automatically. Stop or a mode change forgets the line.</p>
      </li>
    </ol>
    <div class="m2-guide">
    <p class="line-intro"><strong>Camera-driven mode.</strong> You show the robot the line by clicking it in the camera picture; the robot then keeps that colour in the middle of the picture and walks along it in small steps.</p>
    <details class="line-setup"><summary>Prepare the line and the robot</summary><ol class="line-steps">
      <li><strong>Lay the line.</strong> One solid, matte line in a single colour (for example dark tape on a light floor), with gentle curves. Keep other things of that colour off the floor.</li>
      <li><strong>Place the robot.</strong> Stand it on the line, facing along it, so the line runs straight ahead in the camera picture.</li>
      <li><strong>Check the light.</strong> Even light with no strong shadows or glare on the line.</li>
      <li><strong>Watch the camera.</strong> After Apply, red boxes mark the line pieces it sees. Walk beside the robot, ready to press Stop.</li>
    </ol></details>
    <dl class="line-map" aria-label="Where the line is and what the robot does">
      <div><dt>Line in the centre</dt><dd>Walk forward</dd></div>
      <div><dt>Line to the right</dt><dd>Small turn right</dd></div>
      <div><dt>Line to the left</dt><dd>Small turn left</dd></div>
      <div><dt>No line seen</dt><dd>Stands still</dd></div>
    </dl>
    <span class="mode-hint">Only the lower, middle part of the picture is searched; the left and right edges are ignored. The robot does not search for a lost line: put it back on the line or press Stop.</span>
    <ul class="line-limits">
      <li>${esc(autoStandUpLine(state))}</li>
      <li>Success is shown only when the robot reports the picked line colour. The robot does not send its line position or a “line lost” state; follow the camera picture.</li>
      <li>Stop, changing mode, Reboot system or a disconnect forgets the line; after Start, select it again.</li>
      <li>Speed and steering are fixed in the robot program; Walking speed (Mode 1) does not change them.</li>
    </ul>
    </div>
  </section>`;
}

// Marker drawn over the Mode 4 camera picture (inside [data-camera-target]). app.js sizes
// [data-line-overlay] to the visible picture (letterbox aware); children use %.
export function lineOverlay(state) {
  if (state.robotMode !== 4 || !state.lineSelection) return '';
  const selection = state.lineSelection;
  const pct = value => `${(Math.max(0, Math.min(1, Number(value) || 0)) * 100).toFixed(2)}%`;
  let inner = '';
  if (selection.draft) inner = `<span class="ball-marker line-marker" style="left:${pct(selection.draft.x)};top:${pct(selection.draft.y)}"></span><span class="ball-overlay-label">Line point X ${fixed(selection.draft.x)} · Y ${fixed(selection.draft.y)}</span>`;
  if (selection.armed) inner += '<span class="ball-overlay-label">Click the line</span>';
  if (!inner) return '';
  return `<div class="ball-overlay${selection.armed ? ' armed' : ''}" data-line-overlay aria-hidden="true">${inner}</div>`;
}
