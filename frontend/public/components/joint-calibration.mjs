// Settings → Joint Calibration (step-by-step wizard with interactive TonyPi joint picker).
// Click any joint directly on the TonyPi photo (or its side callout) to select it, then:
//   1. Start calibration    -> StartJointCalibration()
//   2. Reference pulse      -> PreviewJointPulse(id, pulse) / SaveJointReference(id, pulse)
//   3. Direction / Sign     -> TestJointDirection(id, +10) / SaveJointDirection(id, +1 | -1)
//   4. Finish & Apply       -> FinishJointCalibration(true, 3000)
// Strict CSP: zero inline style="" attributes.
import { esc, hasCommand, servoNames } from '../ui-core.mjs';
import { ready, panelHead, tag } from '../shared/view-helpers.mjs';
import { JOINTS } from './servo-diagram.mjs';

const pad = id => String(id).padStart(2, '0');
const n = v => v.toFixed(1);

const BOX = { width: 760, height: 616 };
const PHOTO = { width: 832, height: 1255 };
const IMAGE_HEIGHT = 588;
const IMAGE_TOP = 14;
const SCALE = IMAGE_HEIGHT / PHOTO.height;
const IMAGE_WIDTH = PHOTO.width * SCALE;
const IMAGE_LEFT = (BOX.width - IMAGE_WIDTH) / 2;
const CALLOUT = { width: 156, height: 48 };
// TonyPi Joint Calibration covers the 10 leg joints (IDs 1–5 left leg, 9–13 right leg); arms are not calibrated here.
export const LEG_JOINT_IDS = [1, 2, 3, 4, 5, 9, 10, 11, 12, 13];
const LEFT_IDS = [13, 12, 11, 10, 9];
const RIGHT_IDS = [5, 4, 3, 2, 1];
const rowY = index => 278 + index * 66;

export function defaultJointName(id) {
  const label = servoNames[id - 1];
  return label ? label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') : `joint_${id}`;
}

// Parse StartJointCalibration reply into { jointNames, savedRef, savedSign } keyed by servo ID.
export function parseJointCalibrationStart(reply) {
  const jointNames = {}, savedRef = {}, savedSign = {};
  const list = Array.isArray(reply) ? reply
    : Array.isArray(reply?.joints) ? reply.joints
      : Array.isArray(reply?.servos) ? reply.servos
        : reply?.joints && typeof reply.joints === 'object' ? Object.entries(reply.joints).map(([k, v]) => ({ joint_name: k, ...(v && typeof v === 'object' ? v : {}) }))
          : reply?.servos && typeof reply.servos === 'object' ? Object.entries(reply.servos).map(([k, v]) => ({ joint_name: k, ...(v && typeof v === 'object' ? v : {}) }))
            : [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const id = Number(item.servo_id ?? item.servoId ?? item.id);
    const name = typeof item.joint_name === 'string' && item.joint_name.trim() ? item.joint_name.trim()
      : typeof item.name === 'string' && item.name.trim() ? item.name.trim() : '';
    if (!Number.isInteger(id) || id < 1 || !name) continue;
    jointNames[id] = name;
    const ref = Number(item.reference_pulse ?? item.ref_pulse ?? item.reference ?? item.pulse);
    if (Number.isInteger(ref) && ref >= 0 && ref <= 1000) savedRef[id] = ref;
    const sign = Number(item.sign ?? item.direction ?? item.dir);
    if (sign === 1 || sign === -1) savedSign[id] = sign;
  }
  return { jointNames, savedRef, savedSign };
}

export function jointNameFor(jc, id) {
  return jc?.jointNames?.[id] || defaultJointName(id);
}

export function freshJointCalibration() {
  return {
    active: false,
    finished: false,
    selectedId: 1,
    pulse: 500,
    jointNames: {}, // { [id]: "joint_name" } from StartJointCalibration
    savedRef: {},   // { [id]: pulse }
    savedSign: {},  // { [id]: 1 | -1 }
    lastNote: ''
  };
}

function jointXY(id) {
  const pt = JOINTS[id];
  return pt ? [IMAGE_LEFT + pt[0] * SCALE, IMAGE_TOP + pt[1] * SCALE] : [BOX.width / 2, BOX.height / 2];
}

function jointNode(jc, id, side, index, total) {
  const isSel = id === jc.selectedId;
  const r = jc.savedRef?.[id];
  const s = jc.savedSign?.[id];
  const done = Number.isInteger(r) && (s === 1 || s === -1);
  const partial = !done && (Number.isInteger(r) || s === 1 || s === -1);
  const disabled = total && id > total;
  const [jx, jy] = jointXY(id);
  const x = side === 'left' ? 10 : BOX.width - CALLOUT.width - 10;
  const y = rowY(index) - CALLOUT.height / 2;
  const anchorX = side === 'left' ? x + CALLOUT.width : x;
  const anchorY = rowY(index);
  const jointName = servoNames[id - 1] || `Servo ${id}`;
  const cls = `jc-svg-joint${isSel ? ' selected' : ''}${done ? ' done' : partial ? ' partial' : ''}${disabled ? ' off' : ''}`;

  return `<g class="${cls}" data-op="jc-select-joint" data-id="${id}" role="button" tabindex="0" aria-label="Select ID ${pad(id)} ${esc(jointName)}" aria-pressed="${isSel}">
    <title>ID ${pad(id)} · ${esc(jointName)}${Number.isInteger(r) ? ` · ref ${r}` : ''}${s === 1 ? ' · +1' : s === -1 ? ' · −1' : ''}</title>
    <line class="jc-svg-leader" x1="${anchorX}" y1="${anchorY}" x2="${n(jx)}" y2="${n(jy)}"/>
    <circle class="jc-svg-halo" cx="${n(jx)}" cy="${n(jy)}" r="${isSel ? '15' : '11'}"/>
    <circle class="jc-svg-dot" cx="${n(jx)}" cy="${n(jy)}" r="${isSel ? '10' : '8'}"/>
    <text class="jc-svg-dot-num" x="${n(jx)}" y="${n(jy + 3.5)}" text-anchor="middle">${id}</text>
    <g class="jc-svg-pill" transform="translate(${x} ${y})">
      <rect class="jc-svg-pill-bg" width="${CALLOUT.width}" height="${CALLOUT.height}" rx="7"/>
      <text class="jc-svg-pill-id" x="10" y="19">ID ${pad(id)}</text>
      <text class="jc-svg-pill-state" x="${CALLOUT.width - 10}" y="19" text-anchor="end">${done ? '✓' : isSel ? 'ACTIVE' : ''}</text>
      <text class="jc-svg-pill-sub" x="10" y="36">${esc(jointName)}</text>
    </g>
  </g>`;
}

function robotJointPicker(jc, total) {
  return `<div class="jc-robot-panel">
    <div class="jc-robot-head">
      <strong>Select leg joint on TonyPi (ID 01–05 · 09–13)</strong>
      <span class="jc-legend">
        <span><i class="jc-dot-key sel"></i>Selected</span>
        <span><i class="jc-dot-key done"></i>Calibrated</span>
      </span>
    </div>
    <div class="jc-robot-wrap">
      <svg class="jc-robot-svg" viewBox="0 0 ${BOX.width} ${BOX.height}" role="group" aria-label="Click any joint on TonyPi to select it for calibration">
        <defs>
          <clipPath id="jc-photo-clip"><rect x="${n(IMAGE_LEFT)}" y="${IMAGE_TOP}" width="${n(IMAGE_WIDTH)}" height="${IMAGE_HEIGHT}" rx="12"/></clipPath>
        </defs>
        <image class="tp-photo" href="/imag/robot_front.jpg" x="${n(IMAGE_LEFT)}" y="${IMAGE_TOP}" width="${n(IMAGE_WIDTH)}" height="${IMAGE_HEIGHT}" preserveAspectRatio="xMidYMid meet" clip-path="url(#jc-photo-clip)"/>
        ${LEFT_IDS.map((id, i) => jointNode(jc, id, 'left', i, total)).join('')}
        ${RIGHT_IDS.map((id, i) => jointNode(jc, id, 'right', i, total)).join('')}
      </svg>
    </div>
  </div>`;
}

export function jointCalibration(state) {
  const jc = state.jointCalibration || freshJointCalibration();
  const connected = ready(state);
  const supported = state.demo || [
    'StartJointCalibration', 'PreviewJointPulse', 'SaveJointReference',
    'TestJointDirection', 'SaveJointDirection', 'FinishJointCalibration'
  ].every(m => hasCommand(state.catalog || [], m, state.hardware));
  const total = Number.isInteger(state.hardware?.servo_count) && state.hardware.servo_count > 0 ? state.hardware.servo_count : 16;
  const rawId = Number(jc.selectedId) || 1;
  const id = LEG_JOINT_IDS.includes(rawId) && rawId <= total ? rawId : 1;
  const pulse = Math.max(0, Math.min(1000, Math.round(Number(jc.pulse ?? 500))));
  const jointName = servoNames[id - 1] || `Servo ${id}`;
  const refSaved = jc.savedRef?.[id];
  const signSaved = jc.savedSign?.[id];
  const canRun = connected && supported && !state.busy;
  const sessionOff = !canRun || !jc.active ? 'disabled' : '';
  const startOff = !canRun ? 'disabled' : '';
  const statusTag = jc.active ? tag('Session active', 'green') : jc.finished ? tag('Applied', 'green') : tag('Idle', 'neutral');

  return `<div class="jc-wizard">
    <section class="panel">
      ${panelHead('Joint Calibration', 'Calibrate reference pulse and direction sign for leg joints (ID 01–05 & 09–13). Arm joints are not included in leg calibration.', statusTag)}
      ${!connected ? '<p class="status-message disconnected" role="status">Connect a robot (or explore demo mode) to run Joint Calibration.</p>' : ''}
      ${connected && !supported ? '<p class="status-message error" role="status">This gateway does not advertise the Joint Calibration commands.</p>' : ''}
      <p class="status-warning"><strong>Support the robot</strong> during calibration. Previewing pulses, testing direction (+10), and Finish &amp; Apply move real servos.</p>

      <div class="jc-steps">
        <div class="jc-step">
          <div class="jc-step-head">
            <span class="jc-step-num ov-num">1</span>
            <div>
              <strong>Start calibration session</strong>
              <small>Calls <code>StartJointCalibration</code> to enter calibration mode.</small>
            </div>
            <button class="button primary" type="button" data-op="jc-start" ${startOff}>${jc.active ? 'Restart' : 'Start'}</button>
          </div>
        </div>

        <div class="jc-step">
          ${robotJointPicker({ ...jc, selectedId: id }, total)}
        </div>

        <div class="jc-step">
          <div class="jc-step-head">
            <span class="jc-step-num ov-num">2</span>
            <div>
              <strong>Reference pulse · ID ${pad(id)} (${esc(jointName)})</strong>
              <small>Adjust with −10 / +10 or slider to move live (<code>PreviewJointPulse</code>), then save (<code>SaveJointReference</code>).</small>
            </div>
            ${Number.isInteger(refSaved) ? tag(`Saved: ${refSaved}`, 'green') : ''}
          </div>
          <div class="jc-ref-controls">
            <button class="button small" type="button" data-op="jc-pulse-nudge" data-delta="-10" ${sessionOff}>−10</button>
            <input class="jc-slider" id="jc-pulse-range" type="range" min="0" max="1000" step="1" value="${pulse}" data-jc-pulse-range ${sessionOff} aria-label="Reference pulse slider">
            <button class="button small" type="button" data-op="jc-pulse-nudge" data-delta="10" ${sessionOff}>+10</button>
            <input class="jc-pulse-input ov-num" id="jc-pulse-input" type="number" min="0" max="1000" step="1" value="${pulse}" data-jc-pulse ${sessionOff} aria-label="Reference pulse value">
            <button class="button small" type="button" data-op="jc-pulse-preset" data-pulse="500" ${sessionOff}>500</button>
          </div>
          <div class="jc-action-row">
            <button class="button primary" type="button" data-op="jc-save-ref" ${sessionOff}>Save Reference</button>
          </div>
        </div>

        <div class="jc-step">
          <div class="jc-step-head">
            <span class="jc-step-num ov-num">3</span>
            <div>
              <strong>Direction / Sign · ID ${pad(id)} (${esc(jointName)})</strong>
              <small>Run <code>TestJointDirection</code> (+10), then save via <code>SaveJointDirection</code>.</small>
            </div>
            ${signSaved === 1 ? tag('Sign: +1', 'green') : signSaved === -1 ? tag('Sign: −1', 'green') : ''}
          </div>
          <div class="jc-action-row">
            <button class="button" type="button" data-op="jc-test-dir" ${sessionOff}>Test +10</button>
            <span class="ov-sb-sep" aria-hidden="true"></span>
            <button class="button${signSaved === 1 ? ' primary' : ''}" type="button" data-op="jc-save-dir" data-sign="1" ${sessionOff}>+1 (Normal)</button>
            <button class="button${signSaved === -1 ? ' primary' : ''}" type="button" data-op="jc-save-dir" data-sign="-1" ${sessionOff}>−1 (Inverted)</button>
          </div>
        </div>

        <div class="jc-step">
          <div class="jc-step-head">
            <span class="jc-step-num ov-num">4</span>
            <div>
              <strong>Finish &amp; Apply</strong>
              <small>Calls <code>FinishJointCalibration(true, 3000)</code> to save and apply.</small>
            </div>
            <button class="button primary" type="button" data-op="jc-finish" ${sessionOff}>Finish &amp; Apply</button>
          </div>
          ${jc.lastNote ? `<p class="status-message ok" role="status">${esc(jc.lastNote)}</p>` : ''}
        </div>
      </div>
    </section>
  </div>`;
}
