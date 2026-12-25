import { esc } from '../ui-core.mjs';
import { gestureControlGuide } from './gesture-control.mjs';
import { lineFollowingGuide } from './line-following.mjs';
import { faceDetectionGuide } from './face-detection.mjs';
import { aprilTagGuide } from './apriltag-detection.mjs';
import { transportGuide } from './transport.mjs';
import { BALL_COLORS, CANDIDATE_MAX_AGE_MS, applyBlocker, colorLabel, freshBallSelection, methodLocked, pickBlocker } from '../controls/ball-selection.mjs';

// Settings shown under the camera for modes 2-18 (mode 1 uses the Manual PC / Gamepad tabs).
// Only settings the robot API acknowledges reliably are offered:
//   modes 2 and 5 -> tracking point + threshold (SetPoint / SetThreshold);
//                    mode 2 adds kick-ball instructions and Manual / Automatic ball
//                    selection (kickBallSettings below, controls/ball-selection.mjs)
//   mode 3        -> no settings; a beginner guide (components/gesture-control.mjs)
//   mode 6        -> no settings; Start Face Detection / Stop and a guide (components/face-detection.mjs)
//   mode 7        -> no settings; Start AprilTag Mode / Stop Task, tag ID 1/2/3 action cards
//                    and a guide (components/apriltag-detection.mjs)
//   mode 8        -> no settings; Start Transport / Stop Task, checklist, colour → tag cards
//                    and the intended workflow (components/transport.mjs)
//   mode 9        -> LAB colour profiles (GetLABValue / SetLABValue / SaveLABValue)
//   mode 4        -> Start → Select line (one camera click) → Apply line: SetThreshold(4) once,
//                    then SetPoint(4) once; success only from the GetRGBValue(4) colour readback
//                    (components/line-following.mjs, controls/line-selection.mjs)

export function modeSettings(state) {
  const id = state.robotMode || 1;
  const disabled = !state.controlRunning || state.busy ? 'disabled' : '';
  if (id === 2) return kickBallSettings(state);
  if (id === 3) return gestureControlGuide(state);
  if (id === 6) return faceDetectionGuide(state);
  if (id === 7) return aprilTagGuide(state);
  if (id === 8) return transportGuide(state);
  if ([2,5].includes(id)) {
    const point = state.visionDraft || { x:.5, y:.5, threshold:.3 };
    return `<section class="mode-settings"><h3>Tracking target</h3>
      <p>Pick a point in the camera view, then apply.</p>
      <div class="mode-fields">
        <label>Target X<input id="mode-target-x" type="number" min="0" max="1" step=".01" value="${point.x}"></label>
        <label>Target Y<input id="mode-target-y" type="number" min="0" max="1" step=".01" value="${point.y}"></label>
        <label>Color threshold<input id="mode-threshold" type="number" min="0" max="1" step=".01" value="${point.threshold}"></label>
      </div><button class="button" data-op="mode-target" ${disabled}>Apply target</button>
      <span id="mode-rgb" class="mode-hint">${esc(Array.isArray(state.pickedColor) && state.pickedColor.length ? `Picked color (RGB): ${state.pickedColor.join(', ')}` : '')}</span>
    </section>`;
  }
  if (id === 9) {
    const colors = Object.keys(state.labValues || {});
    const color = state.labColor || colors[0] || 'red';
    const profile = state.labValues?.[color] || { min:[0,0,0], max:[255,255,255] };
    return `<section class="mode-settings"><h3>LAB color profile</h3>
      <div class="mode-fields"><label>Color<select id="mode-lab-color">${[...new Set([...colors,color])].map(name => `<option ${name===color?'selected':''}>${esc(name)}</option>`).join('')}</select></label>
      ${['L','A','B'].map((axis,i)=>`<label>${axis} minimum<input id="lab-min-${i}" type="number" min="0" max="255" value="${profile.min[i]}"></label><label>${axis} maximum<input id="lab-max-${i}" type="number" min="0" max="255" value="${profile.max[i]}"></label>`).join('')}</div>
      <div class="mode-button-row"><button class="button" data-op="mode-lab-load" ${state.busy?'disabled':''}>Read profiles</button><button class="button" data-op="mode-lab-apply" ${disabled}>Apply preview</button><button class="button" data-op="mode-lab-save" ${disabled}>Save all color profiles</button></div>
    </section>`;
  }
  if (id === 4) return lineFollowingGuide(state);
  return `<p class="mode-hint">Use Start to run this mode. Stop and Reset robot stay available above the camera.${id>=13?' AI credentials can be updated in Settings.':''}</p>`;
}


// Control rail for Mode 2 "Kick ball".
// HTML only. The ball is picked in one of two ways (controls/ball-selection.mjs):
//   Manual     Select ball, then click the ball in the camera view (app.js maps the click)
//   Automatic  choose a color, Find ball: one camera snapshot is searched by the gateway
// Either way the result is only a draft. Apply ball target (data-op="mode-target") sends
// it as SetPoint(2,[x,y]) + SetThreshold(2,threshold) (controls/mode-controller.mjs).
//
// What the text may claim (verified installed behavior):
//   * Mode 2 is autonomous. Start may already move the head or body.
//   * Select / Find only read the camera; Apply sends the target and can immediately
//     start the approach, turning, side-stepping and kick.
//   * Find ball is color matching in one picture, not object recognition.
//   * The robot reports no detection / approach / kick stage, so nothing here shows one.
//   * Walking speed (Mode 1) does not set Mode 2 timing. AUTO stand up covers Mode 2 only when
//     the robot reports it (GetAutoStandUpStatus supported_modes); after a recovery the old
//     ball target is never reused.
const fixed = value => typeof value === 'number' && Number.isFinite(value) ? value.toFixed(2) : '';

// ---- Mode 2 layout: clean single action bar (matches Mode 5 Color tracking) ----
function colorSwatches(state, selection) {
  const locked = methodLocked(state);
  const swatches = BALL_COLORS.map(color => `<label class="ball-color ${selection.color === color.id ? 'selected' : ''}"><input type="radio" name="ball-color" value="${color.id}" ${selection.color === color.id ? 'checked' : ''} ${locked ? 'disabled' : ''}><span class="ball-swatch" style="background:${color.swatch}" aria-hidden="true"></span>${color.label}</label>`).join('');
  return `<div class="ball-color-options" role="radiogroup" aria-label="Ball color">${swatches}</div>`;
}

function methodPicker(state, selection) {
  const locked = methodLocked(state);
  const option = (id, label) => `<label class="ball-method-option ${selection.method === id ? 'selected' : ''}"><input type="radio" name="ball-method" value="${id}" ${selection.method === id ? 'checked' : ''} ${locked ? 'disabled' : ''}><span>${label}</span></label>`;
  return `<div class="m2-method-wrap">
      <div class="ball-method-options" role="radiogroup" aria-label="How to pick the ball">${option('manual', 'Manual')}${option('auto', 'Auto')}</div>
      ${selection.method === 'auto' ? colorSwatches(state, selection) : ''}
      ${locked ? '<span id="ball-method-help" class="mode-hint">Stop Mode 2 to change the method or color.</span>' : ''}
    </div>`;
}

export function kickBallSettings(state) {
  const selection = state.ballSelection || freshBallSelection();
  const blocker = applyBlocker(state);
  const isAuto = selection.method === 'auto';
  const point = isAuto ? (selection.auto.status === 'found' ? selection.auto.candidate : null) : selection.manual;
  const rawThreshold = state.visionDraft?.threshold ?? .3;
  const thrNum = Number(rawThreshold);
  const thrDisplay = Number.isFinite(thrNum) ? thrNum.toFixed(2) : String(rawThreshold);
  const hasRgb = Array.isArray(state.pickedColor) && state.pickedColor.length >= 3;
  const rgbStr = hasRgb ? state.pickedColor.slice(0, 3).map(v => esc(String(v))).join(', ') : '';
  const picked = hasRgb ? `Picked color (RGB): ${state.pickedColor.join(', ')}` : '';
  const inputsDisabled = state.controlRunning ? '' : 'disabled';

  let pickButtons = '', statusText = '', statusTone = '';
  if (isAuto) {
    const auto = selection.auto, candidate = point;
    const blocked = pickBlocker(state) || state.busy || auto.status === 'finding';
    const name = colorLabel(selection.color).toLowerCase();
    statusText = auto.status === 'finding' ? 'Looking at one camera picture…'
      : candidate ? `Candidate found${auto.demo ? ' (demo: simulated, no real picture)' : ''}: X ${fixed(candidate.x)} · Y ${fixed(candidate.y)}`
      : ['none', 'error', 'expired'].includes(auto.status) ? auto.message
      : selection.applied ? `Target applied at X ${fixed(selection.applied.x)} · Y ${fixed(selection.applied.y)}.`
      : `Press Find ball to look for a ${name} ball.`;
    statusTone = candidate ? 'ok' : ['none', 'error', 'expired'].includes(auto.status) ? 'warn' : '';
    pickButtons = `<button class="button primary" data-op="ball-find" ${blocked ? 'disabled' : ''}>${auto.status === 'finding' ? 'Finding…' : candidate ? 'Find again' : 'Find ball'}</button>
      <button class="button" data-op="ball-clear" ${!candidate && auto.status === 'idle' ? 'disabled' : ''}>Clear</button>`;
  } else {
    const blocked = pickBlocker(state) || state.busy;
    statusText = selection.armed ? 'Click the center of the ball in the camera view.'
      : point ? `Selected point: X ${fixed(point.x)} · Y ${fixed(point.y)}${point.source === 'typed' ? ' (typed)' : ''}. Nothing is sent until Apply.`
      : selection.applied ? `Target applied at X ${fixed(selection.applied.x)} · Y ${fixed(selection.applied.y)}.`
      : 'No ball selected yet.';
    statusTone = point ? 'ok' : '';
    pickButtons = `<button class="button ${selection.armed ? '' : 'primary'}" data-op="ball-select" aria-pressed="${selection.armed}" ${blocked && !selection.armed ? 'disabled' : ''}>${selection.armed ? 'Cancel selecting' : point ? 'Select again' : 'Select ball'}</button>
      <button class="button" data-op="ball-clear" ${!point && !selection.armed ? 'disabled' : ''}>Clear</button>`;
  }

  return `<section class="mode-settings kick-ball m2-compact" aria-labelledby="kick-ball-title"><h3 id="kick-ball-title" class="sr-only">Kick ball setup</h3>
    <div class="m2-bar">
      <div class="m2-pick-col">
        <div class="m2-pick-top">
          ${methodPicker(state, selection)}
          <div class="mode-button-row">${pickButtons}</div>
        </div>
        <p id="ball-status" class="ball-status ${statusTone}" role="status" aria-live="polite">${esc(statusText)}</p>
        ${picked ? `<span id="mode-rgb" class="mode-hint">${esc(picked)}</span>` : '<span id="mode-rgb" class="mode-hint"></span>'}
      </div>
      <div class="m5-range-col">
        <div class="m5-range-head">
          <label for="mode-threshold">Color range</label>
          <strong id="m2-threshold-val" class="mono">${esc(thrDisplay)}</strong>
        </div>
        <input id="mode-threshold" class="speed-range" type="range" min="0" max="1" step="0.01" value="${esc(rawThreshold)}">
        <div class="m5-range-scale"><span>Strict (exact)</span><span>Wide (tolerant)</span></div>
      </div>
      <div class="m2-cta-col">
        <button class="button primary m5-track-btn" data-op="mode-target" aria-describedby="kick-ball-apply-warning" ${blocker ? 'disabled' : ''}>Apply &amp; kick</button>
        <span id="ball-apply-hint" class="mode-hint">${esc(blocker)}</span>
      </div>
    </div>
    <div class="m5-footer">
      <p id="kick-ball-apply-warning" class="m5-safety-line" role="note"><strong>Safety:</strong> The robot may move right away to approach and kick after Apply. Keep the path clear and <strong>■ Stop</strong> within reach.</p>
      <details class="m5-advanced">
        <summary>Coordinates (X, Y)</summary>
        <div class="mode-fields m5-xy-fields">
          <label>Target X<input id="mode-target-x" type="number" min="0" max="1" step=".01" value="${esc(fixed(point?.x))}" placeholder="—" ${isAuto ? 'readonly' : inputsDisabled}></label>
          <label>Target Y<input id="mode-target-y" type="number" min="0" max="1" step=".01" value="${esc(fixed(point?.y))}" placeholder="—" ${isAuto ? 'readonly' : inputsDisabled}></label>
        </div>
        ${isAuto ? '<span class="mode-hint">Find ball uses color matching, not object recognition.</span>' : ''}
      </details>
    </div>
  </section>`;
}

// Marker drawn over the Mode 2 camera picture (inside [data-camera-target]). app.js
// sizes [data-ball-overlay] to the visible picture (letterbox aware); children use %.
export function ballOverlay(state) {
  if (state.robotMode !== 2 || !state.ballSelection) return '';
  const selection = state.ballSelection;
  const pct = value => `${(Math.max(0, Math.min(1, Number(value) || 0)) * 100).toFixed(2)}%`;
  let inner = '';
  if (selection.method === 'manual' && selection.manual) inner = `<span class="ball-marker" style="left:${pct(selection.manual.x)};top:${pct(selection.manual.y)}"></span>`;
  const candidate = selection.method === 'auto' && selection.auto.status === 'found' ? selection.auto.candidate : null;
  if (candidate) {
    const b = candidate.bounds;
    const box = b ? `<span class="ball-box" style="left:${pct(b.left)};top:${pct(b.top)};width:${pct(b.right - b.left)};height:${pct(b.bottom - b.top)}"></span>` : '';
    inner = `${box}<span class="ball-marker" style="left:${pct(candidate.x)};top:${pct(candidate.y)}"></span><span class="ball-overlay-label">${selection.auto.demo ? 'Demo candidate' : 'Candidate'}</span>`;
  }
  if (selection.armed) inner += '<span class="ball-overlay-label">Click the ball</span>';
  if (!inner) return '';
  const frame = selection.method === 'auto' && selection.auto.frame;
  const size = frame ? ` data-frame-width="${Number(frame.width) || ''}" data-frame-height="${Number(frame.height) || ''}"` : '';
  return `<div class="ball-overlay ${selection.armed ? 'armed' : ''}" data-ball-overlay${size} aria-hidden="true">${inner}</div>`;
}
