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
  if (!state.controlRunning) return { tone: '', text: 'Press Start above to open Mode 4 camera processing; the robot does not walk yet.' };
  if (state.recoveryLock) return { tone: 'warn', text: 'Paused for fall recovery. Line selection waits until the recovery is finished.' };
  if (selection.applying) return { tone: '', text: 'Applying: sending threshold and line point, then checking colour…' };
  if (selection.armed) return { tone: '', text: 'Click once on the line in the camera picture.' };
  if (selection.draft) return { tone: '', text: `Line point selected at X ${fixed(selection.draft.x)} · Y ${fixed(selection.draft.y)}. Press Start following to begin.` };
  if (selection.result) return { tone: selection.result.status === 'confirmed' ? 'ok' : 'warn', text: selection.result.message };
  return { tone: '', text: 'Mode 4 started: press Select line, then click the line on the camera.' };
}

// Stepper shown above the camera. Status only: no buttons here.
export function lineStepper(state) {
  const selection = state.lineSelection || freshLineSelection();
  const running = !!state.controlRunning, applied = selection.applied, picked = selection.draft || applied;
  const chip = (n, label, done, active) => `<li class="line-chip${done ? ' done' : ''}${active ? ' active' : ''}"><span class="line-chip-num" aria-hidden="true">${n}</span>${label}${done ? ' <span aria-hidden="true">✓</span><span class="sr-only">(done)</span>' : ''}</li>`;
  return `<ol class="line-stepper" aria-label="Line following steps">
    ${chip(1, 'Start Mode 4', running, !running)}
    ${chip(2, `Select line${picked ? ` · X ${fixed(picked.x)} Y ${fixed(picked.y)}` : ''}`, !!picked, running && !picked)}
    ${chip(3, applied ? 'Following the line' : 'Start following', !!applied, !!selection.draft && !applied)}
  </ol>`;
}

export function lineFollowingGuide(state) {
  const selection = state.lineSelection || freshLineSelection();
  const running = !!state.controlRunning;
  const selectBlocker = lineSelectBlocker(state), applyBlocker = lineApplyBlocker(state);
  const status = lineStatus(state, selection);
  const applied = selection.applied;
  const thrNum = Number(selection.threshold);
  const thrDisplay = Number.isFinite(thrNum) ? thrNum.toFixed(2) : String(selection.threshold);
  const hasRgb = Array.isArray(applied?.rgb) && applied.rgb.length >= 3;
  const rgbStr = hasRgb ? applied.rgb.slice(0, 3).map(v => Math.max(0, Math.min(255, Math.round(Number(v) || 0)))).join(', ') : '';
  const swatch = hasRgb
    ? `<svg class="m5-swatch" viewBox="0 0 28 28" role="img" aria-label="Line color RGB ${esc(rgbStr)}"><rect x="1" y="1" width="26" height="26" rx="7" fill="rgb(${esc(rgbStr)})"/></svg>`
    : `<svg class="m5-swatch empty" viewBox="0 0 28 28" aria-hidden="true"><rect x="1.5" y="1.5" width="25" height="25" rx="7"/></svg>`;

  return `<section class="mode-settings line-guide m2-compact" aria-labelledby="line-title"><h3 id="line-title" class="sr-only">Line following</h3>
    <div class="m2-bar">
      <div class="m2-pick-col">
        <div class="m5-target-col">
          ${swatch}
          <div class="m5-target-meta">
            <div class="mode-button-row">
              <button class="button ${selection.armed || !running ? '' : 'primary'}" data-op="line-select" aria-pressed="${selection.armed}" ${selectBlocker && !selection.armed ? 'disabled' : ''}>${selection.armed ? 'Cancel selecting' : selection.draft || applied ? 'Select line again' : 'Select line'}</button>
              <button class="button" data-op="line-clear" ${!selection.draft && !selection.armed ? 'disabled' : ''}>Clear</button>
              <span class="m5-coord mono" id="line-point">${selection.draft ? `X ${fixed(selection.draft.x)} · Y ${fixed(selection.draft.y)}` : applied ? `X ${fixed(applied.x)} · Y ${fixed(applied.y)}` : '—'}</span>
            </div>
            <p id="line-status" class="ball-status ${status.tone}" role="status" aria-live="polite">${esc(status.text)}</p>
            ${hasRgb ? `<span class="mode-hint" id="line-applied">Following line colour RGB ${esc(rgbStr)} · point X ${fixed(applied.x)} · Y ${fixed(applied.y)} · threshold ${fixed(applied.threshold)}</span>` : ''}
          </div>
        </div>
      </div>
      <div class="m5-range-col">
        <div class="m5-range-head">
          <label for="line-threshold">Color range</label>
          <strong id="m4-threshold-val" class="mono">${esc(thrDisplay)}</strong>
        </div>
        <input id="line-threshold" class="speed-range" type="range" min="0" max="1" step="0.01" value="${esc(selection.threshold)}" ${running ? '' : 'disabled'}>
        <div class="m5-range-scale"><span>Strict (exact)</span><span>Wide (tolerant)</span></div>
      </div>
      <div class="m2-cta-col">
        <button class="button primary m5-track-btn" data-op="line-apply" aria-describedby="line-apply-warning" ${applyBlocker ? 'disabled' : ''}>${selection.applying ? 'Applying…' : 'Start following'}</button>
        <span id="line-apply-hint" class="mode-hint">${esc(applyBlocker)}</span>
      </div>
    </div>
    <div class="m5-footer">
      <p id="line-apply-warning" class="m5-safety-line" role="note"><strong>Safety:</strong> The robot starts walking as soon as it has the line colour. Keep the path clear and <strong>■ Stop</strong> within reach.</p>
      <span class="mode-hint">${esc(autoStandUpLine(state))}</span>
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
