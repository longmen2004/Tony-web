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

// ---- Mode 2 layout (redesign 2026-11, slide M2) ----
// Under the camera: D1 How to pick the ball · D2 Target · D3 Apply & safety, then the
// preparation guide, run steps, limits and "What to check" below the cards.
const cardTag = (code, title) => `<h4 class="m2-card-title"><span class="m2-code">${code}</span>${title}</h4>`;

function colorSwatches(state, selection) {
  const locked = methodLocked(state);
  const swatches = BALL_COLORS.map(color => `<label class="ball-color ${selection.color === color.id ? 'selected' : ''}"><input type="radio" name="ball-color" value="${color.id}" ${selection.color === color.id ? 'checked' : ''} ${locked ? 'disabled' : ''}><span class="ball-swatch" style="background:${color.swatch}" aria-hidden="true"></span>${color.label}</label>`).join('');
  return `<fieldset class="ball-colors"><legend>Ball color</legend><div class="ball-color-options">${swatches}</div></fieldset>`;
}

function methodPicker(state, selection) {
  const locked = methodLocked(state);
  const option = (id, label, hint) => `<label class="ball-method-option ${selection.method === id ? 'selected' : ''}"><input type="radio" name="ball-method" value="${id}" ${selection.method === id ? 'checked' : ''} ${locked ? 'disabled' : ''}><span><strong>${label}</strong><small>${hint}</small></span></label>`;
  return `<fieldset class="ball-method" aria-describedby="ball-method-help"><legend>How to pick the ball</legend>
      <div class="ball-method-options">${option('manual', 'Manual', 'You click the ball')}${option('auto', 'Automatic', 'Find a ball by color')}</div>
      ${selection.method === 'auto' ? colorSwatches(state, selection) : ''}
      <span id="ball-method-help" class="mode-hint m2-lock ${locked ? 'locked' : ''}">${locked ? 'Stop Mode 2 to change the method or color.' : 'Choose before Start. Select or find the ball after Start.'}</span>
    </fieldset>`;
}

function thresholdField(state) {
  const threshold = state.visionDraft?.threshold ?? .3;
  return `<label>Color threshold<input id="mode-threshold" type="number" min="0" max="1" step=".01" value="${esc(threshold)}" aria-describedby="kick-ball-threshold-help"></label>`;
}

function manualPanel(state, selection) {
  const blocked = pickBlocker(state) || state.busy;
  const point = selection.manual;
  const status = selection.armed ? 'Click the center of the ball in the camera view.'
    : point ? `Selected point: X ${fixed(point.x)} · Y ${fixed(point.y)}${point.source === 'typed' ? ' (typed)' : ''}. Nothing is sent until Apply.`
    : selection.applied ? `Target applied at X ${fixed(selection.applied.x)} · Y ${fixed(selection.applied.y)}. Select the ball again to change it.`
    : 'No ball selected yet.';
  const inputs = state.controlRunning ? '' : 'disabled';
  return `<div class="ball-panel" data-ball-panel="manual">
      <div class="mode-button-row"><button class="button ${selection.armed ? '' : 'primary'}" data-op="ball-select" aria-pressed="${selection.armed}" ${blocked && !selection.armed ? 'disabled' : ''}>${selection.armed ? 'Cancel selecting' : point ? 'Select again' : 'Select ball'}</button>
      <button class="button" data-op="ball-clear" ${!point && !selection.armed ? 'disabled' : ''}>Clear</button></div>
      <p id="ball-status" class="ball-status ${point ? 'ok' : ''}" role="status" aria-live="polite">${esc(status)}</p>
      <div class="mode-fields kick-ball-fields">
        <label>Target X<input id="mode-target-x" type="number" min="0" max="1" step=".01" value="${esc(fixed(point?.x))}" placeholder="—" aria-describedby="kick-ball-xy-help" ${inputs}></label>
        <label>Target Y<input id="mode-target-y" type="number" min="0" max="1" step=".01" value="${esc(fixed(point?.y))}" placeholder="—" aria-describedby="kick-ball-xy-help" ${inputs}></label>
        ${thresholdField(state)}
      </div>
      <span id="kick-ball-xy-help" class="mode-hint">X and Y run from 0 to 1 (left → right, top → bottom). Select ball fills them; you can also type both.</span>
    </div>`;
}

function autoPanel(state, selection) {
  const auto = selection.auto, candidate = auto.status === 'found' ? auto.candidate : null;
  const blocked = pickBlocker(state) || state.busy || auto.status === 'finding';
  const name = colorLabel(selection.color).toLowerCase();
  const status = auto.status === 'finding' ? 'Looking at one camera picture…'
    : candidate ? `Candidate found${auto.demo ? ' (demo: simulated, no real picture)' : ''}: X ${fixed(candidate.x)} · Y ${fixed(candidate.y)}. Check the box on the camera, then Apply.`
    : ['none', 'error', 'expired'].includes(auto.status) ? auto.message
    : selection.applied ? `Target applied at X ${fixed(selection.applied.x)} · Y ${fixed(selection.applied.y)}. Press Find ball again to change it.`
    : `Press Find ball to look for a ${name} ball.`;
  const tone = candidate ? 'ok' : ['none', 'error', 'expired'].includes(auto.status) ? 'warn' : '';
  return `<div class="ball-panel" data-ball-panel="auto">
      <div class="mode-button-row"><button class="button primary" data-op="ball-find" ${blocked ? 'disabled' : ''}>${auto.status === 'finding' ? 'Finding…' : candidate ? 'Find again' : 'Find ball'}</button>
      <button class="button" data-op="ball-clear" ${!candidate && auto.status === 'idle' ? 'disabled' : ''}>Clear</button></div>
      <p id="ball-status" class="ball-status ${tone}" role="status" aria-live="polite">${esc(status)}</p>
      <div class="mode-fields kick-ball-fields">
        <label>Target X<input id="mode-target-x" type="number" value="${esc(fixed(candidate?.x))}" placeholder="—" readonly aria-describedby="ball-auto-help"></label>
        <label>Target Y<input id="mode-target-y" type="number" value="${esc(fixed(candidate?.y))}" placeholder="—" readonly aria-describedby="ball-auto-help"></label>
        ${thresholdField(state)}
      </div>
      <span id="ball-auto-help" class="mode-hint">Find ball looks for one round, solid ${esc(name)} patch in a single camera picture. It is color matching, not object recognition: a cup or shirt of the same color can fool it, and two similar balls give no answer. The point is only a proposal and is valid for ${CANDIDATE_MAX_AGE_MS / 1000} s.</span>
    </div>`;
}

export function kickBallSettings(state) {
  const selection = state.ballSelection || freshBallSelection();
  const blocker = applyBlocker(state);
  const picked = Array.isArray(state.pickedColor) && state.pickedColor.length ? `Picked color (RGB): ${state.pickedColor.join(', ')}` : '';
  return `<section class="mode-settings kick-ball" aria-labelledby="kick-ball-title"><h3 id="kick-ball-title" class="sr-only">Kick ball setup</h3>
    <div class="m2-cards">
      <section class="m2-card" aria-label="How to pick the ball">${cardTag('D1', 'How to pick the ball')}
        ${methodPicker(state, selection)}
      </section>
      <section class="m2-card" aria-label="Target">${cardTag('D2', 'Target')}
        ${selection.method === 'auto' ? autoPanel(state, selection) : manualPanel(state, selection)}
        <span id="kick-ball-threshold-help" class="mode-hint">Color threshold sets how wide a range of colors around the picked one counts as the ball. Start at 0.3. If the ball is not picked up, raise it in small steps; too high can include the background. It is not a speed or confidence setting.</span>
        <span id="mode-rgb" class="mode-hint">${esc(picked)}</span>
      </section>
      <section class="m2-card m2-safety" aria-label="Apply and safety">${cardTag('D3', 'Apply &amp; safety')}
        <div class="kick-ball-apply">
          <p id="kick-ball-apply-warning" class="kick-ball-warning" role="note"><strong>The robot may move right away.</strong> Applying the target can immediately start the approach, turning, side-stepping and kick. Keep the path clear and Stop within reach. Select ball and Find ball only read the camera, but Mode 2 keeps running on the robot until you press Stop.</p>
          <button class="button" data-op="mode-target" aria-describedby="kick-ball-apply-warning" ${blocker ? 'disabled' : ''}>Apply ball target</button>
          <span id="ball-apply-hint" class="mode-hint">${esc(blocker)}</span>
        </div>
        <p class="m2-fall">After a fall: press Continue, then pick the ball again and Apply. The old target is never reused.</p>
      </section>
    </div>
    <div class="m2-guide">
      <p class="kick-ball-intro"><strong>Autonomous mode.</strong> Using the camera, the robot finds the ball you pick, walks up to it, lines up and kicks by itself.</p>
      <div class="m2-guide-cols">
        <div class="kick-ball-block kick-ball-prep"><h4>Before you press Start</h4><ul>
          <li>Flat, non-slip floor.</li>
          <li>Clear space around the robot and in the kicking direction.</li>
          <li>Even lighting, without strong glare or shadows.</li>
          <li>A small, lightweight, solid-color ball on a contrasting background. Red works well, but it is only a suggestion: the robot learns the color at the point you pick.</li>
          <li>The ball is visible in the camera view. About 40–60 cm in front of the robot is a rough starting point; seeing the ball matters more than the distance.</li>
          <li>For first tests, keep the camera at 640 × 480 (Settings → Camera).</li>
          <li>Keep <strong>■ Stop</strong> (top of the page) within reach.</li>
        </ul></div>
        <div class="kick-ball-block"><h4>How to run it</h4><ol class="kick-ball-steps">
          <li>Prepare the area as above.</li>
          <li>Choose Manual or Automatic (and the ball color), then press <strong>Start</strong>. The robot may move its head or body as soon as the mode starts.</li>
          <li>Manual: press <strong>Select ball</strong> and click the center of the ball in the live camera view. Automatic: press <strong>Find ball</strong> and check the box on the camera. This only picks a point; nothing is sent yet.</li>
          <li>Leave Color threshold at 0.3 for the first try.</li>
          <li>Press <strong>Apply ball target</strong>.</li>
          <li>Watch the robot and press <strong>■ Stop</strong> if anything looks wrong.</li>
        </ol></div>
      </div>
      <ul class="kick-ball-limits">
        <li>Mode 2 uses its own action timing. Walking speed (Mode 1) does not change it.</li>
        <li>AUTO stand up covers Mode 2 when the robot reports Mode 2 support. After a fall it stands up, then waits: press Continue, then select or find the ball again and press Apply ball target. The old target is never reused.</li>
        <li>Stop sends a software stop request. It is not a guaranteed instant emergency stop.</li>
      </ul>
      <details class="kick-ball-check"><summary>What to check</summary><ul>
        <li>The yellow circle and crosshair sit on the ball, not on the background.</li>
        <li>The head follows the ball.</li>
        <li>The robot approaches in a controlled way.</li>
        <li>It turns and side-steps to line up, then kicks.</li>
        <li>If not, press Stop.</li>
      </ul><span class="mode-hint">These are things to watch. The robot does not report detection or kick progress to this page.</span></details>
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
