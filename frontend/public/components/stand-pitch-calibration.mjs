// Settings → Stand Pitch Calibration (4-step wizard + Cancel).
//   1. Start session       -> StartStandPitchCalibration()
//   2. Measure IMU         -> MeasureStandPitch()
//   3. Preview correction  -> PreviewStandPitchCorrection(durationMs)
//   4. Save & Finish       -> SaveStandPitchCalibration()
//   Cancel (top-right)     -> CancelStandPitchCalibration()
// Strict CSP: zero inline style="" attributes.
import { esc, hasCommand } from '../ui-core.mjs';
import { ready, panelHead, tag } from '../shared/view-helpers.mjs';

export function freshStandPitchCalibration() {
  return {
    active: false,
    measured: false,
    previewed: false,
    saved: false,
    durationMs: 3000,
    measurement: null, // { pitchDeg, targetDeg, errorDeg, correctionDeg, correctionPulse, details: [[k, v], ...] }
    lastNote: ''
  };
}

function firstFinite(obj, keys) {
  if (!obj || typeof obj !== 'object') return null;
  for (const key of keys) {
    const v = Number(obj[key]);
    if (Number.isFinite(v)) return v;
  }
  return null;
}

function formatMetric(value, unit = '') {
  if (!Number.isFinite(value)) return '—';
  const rounded = Math.abs(value) >= 100 ? Math.round(value) : Number(value.toFixed(2));
  const sign = rounded > 0 && unit === '°' ? '+' : '';
  return `${sign}${rounded}${unit}`;
}

// Defensively extract measured IMU pitch and computed correction values from MeasureStandPitch reply.
export function parseStandPitchMeasure(reply) {
  const src = Array.isArray(reply) ? (reply.find(item => item && typeof item === 'object') || {}) : (reply && typeof reply === 'object' ? reply : {});
  const pitchDeg = firstFinite(src, ['pitch_deg', 'measured_pitch_deg', 'current_pitch_deg', 'pitch', 'imu_pitch_deg', 'imu_pitch']);
  const targetDeg = firstFinite(src, ['target_pitch_deg', 'reference_pitch_deg', 'target_deg', 'target_pitch']);
  const errorDeg = firstFinite(src, ['error_deg', 'pitch_error_deg', 'delta_deg', 'error']);
  const correctionDeg = firstFinite(src, ['correction_deg', 'pitch_correction_deg', 'compensation_deg', 'offset_deg', 'correction']);
  const correctionPulse = firstFinite(src, ['correction_pulse', 'pulse_offset', 'hip_pitch_offset', 'ankle_pitch_offset', 'delta_pulse']);

  const details = [];
  const nested = src.corrections || src.offsets || src.joint_offsets || src.servo_offsets || src.joints;
  if (nested && typeof nested === 'object' && !Array.isArray(nested)) {
    for (const [k, v] of Object.entries(nested)) {
      if (typeof v === 'number' && Number.isFinite(v)) details.push([k, String(Number(v.toFixed(2)))]);
      else if (v && typeof v === 'object') {
        const val = firstFinite(v, ['offset', 'delta', 'pulse', 'correction', 'target']);
        if (val !== null) details.push([k, String(Number(val.toFixed(2)))]);
      }
    }
  } else {
    const known = new Set(['pitch_deg', 'measured_pitch_deg', 'current_pitch_deg', 'pitch', 'imu_pitch_deg', 'imu_pitch',
      'target_pitch_deg', 'reference_pitch_deg', 'target_deg', 'target_pitch', 'error_deg', 'pitch_error_deg', 'delta_deg', 'error',
      'correction_deg', 'pitch_correction_deg', 'compensation_deg', 'offset_deg', 'correction',
      'correction_pulse', 'pulse_offset', 'hip_pitch_offset', 'ankle_pitch_offset', 'delta_pulse', 'ok', 'status', 'message']);
    for (const [k, v] of Object.entries(src)) {
      if (known.has(k)) continue;
      if (typeof v === 'number' && Number.isFinite(v)) details.push([k, String(Number(v.toFixed(2)))]);
      else if (typeof v === 'string' && v.trim() && v.length <= 48) details.push([k, v.trim()]);
    }
  }

  return {
    pitchDeg,
    targetDeg,
    errorDeg,
    correctionDeg,
    correctionPulse,
    details,
    rawText: pitchDeg === null && correctionDeg === null && correctionPulse === null && !details.length && reply != null
      ? (typeof reply === 'string' ? reply : JSON.stringify(reply))
      : ''
  };
}

function measureCard(m) {
  if (!m) return '';
  const items = [];
  if (m.pitchDeg !== null) items.push(['Measured Pitch', formatMetric(m.pitchDeg, '°')]);
  if (m.targetDeg !== null) items.push(['Target Pitch', formatMetric(m.targetDeg, '°')]);
  if (m.errorDeg !== null) items.push(['Pitch Error', formatMetric(m.errorDeg, '°')]);
  if (m.correctionDeg !== null) items.push(['Correction', formatMetric(m.correctionDeg, '°')]);
  if (m.correctionPulse !== null) items.push(['Pulse Offset', formatMetric(m.correctionPulse, ' ticks')]);
  for (const [k, v] of m.details) items.push([k.replace(/_/g, ' '), v]);

  if (!items.length) {
    return m.rawText ? `<p class="status-message ok mono" role="status">${esc(m.rawText)}</p>` : '';
  }
  return `<div class="sp-metrics" role="status" aria-label="Measured pitch and calculated correction">
    ${items.map(([label, value]) => `<div class="sp-metric"><span class="sp-metric-label">${esc(label)}</span><strong class="sp-metric-val ov-num">${esc(value)}</strong></div>`).join('')}
  </div>`;
}

export function standPitchCalibration(state) {
  const sp = state.standPitch || freshStandPitchCalibration();
  const connected = ready(state);
  const supported = state.demo || [
    'StartStandPitchCalibration',
    'MeasureStandPitch',
    'PreviewStandPitchCorrection',
    'SaveStandPitchCalibration',
    'CancelStandPitchCalibration'
  ].every(m => hasCommand(state.catalog || [], m, state.hardware));
  const canRun = connected && supported && !state.busy;
  const startOff = !canRun ? 'disabled' : '';
  const sessionOff = !canRun || !sp.active ? 'disabled' : '';
  const afterMeasureOff = !canRun || !sp.active || !sp.measured ? 'disabled' : '';
  const cancelOff = !canRun || !sp.active ? 'disabled' : '';
  const durationMs = Math.max(100, Math.min(30000, Math.round(Number(sp.durationMs) || 3000)));
  const statusTag = sp.active ? tag('Session active', 'green') : sp.saved ? tag('Saved', 'green') : tag('Idle', 'neutral');

  return `<div class="jc-wizard sp-wizard">
    <section class="panel">
      ${panelHead('Stand Pitch Calibration', 'Measure IMU pitch in standing posture, preview the pitch correction, and save it to the robot.', statusTag)}
      ${!connected ? '<p class="status-message disconnected" role="status">Connect a robot (or explore demo mode) to run Stand Pitch Calibration.</p>' : ''}
      ${connected && !supported ? '<p class="status-message error" role="status">This gateway does not advertise the Stand Pitch Calibration commands.</p>' : ''}
      <p class="status-warning"><strong>Place the robot on a flat surface</strong> and keep hands ready to support it. Preview and Save move real leg servos.</p>

      <div class="jc-steps">
        <div class="jc-step">
          <div class="jc-step-head">
            <span class="jc-step-num ov-num">1</span>
            <div>
              <strong>Start session</strong>
              <small>Calls <code>StartStandPitchCalibration</code> to open a calibration session.</small>
            </div>
            <button class="button primary" type="button" data-op="sp-start" ${startOff}>${sp.active ? 'Restart' : 'Start'}</button>
          </div>
        </div>

        <div class="jc-step">
          <div class="jc-step-head">
            <span class="jc-step-num ov-num">2</span>
            <div>
              <strong>Measure IMU</strong>
              <small>Calls <code>MeasureStandPitch</code> to read the IMU pitch angle and compute correction offsets.</small>
            </div>
            <button class="button primary" type="button" data-op="sp-measure" ${sessionOff}>Measure</button>
          </div>
          ${measureCard(sp.measurement)}
        </div>

        <div class="jc-step">
          <div class="jc-step-head">
            <span class="jc-step-num ov-num">3</span>
            <div>
              <strong>Preview correction</strong>
              <small>Calls <code>PreviewStandPitchCorrection(duration_ms)</code> to test the pose without saving.</small>
            </div>
          </div>
          <div class="sp-preview-row">
            <label class="sp-duration-field" for="sp-duration-input">
              <span>duration_ms</span>
              <input class="jc-pulse-input ov-num" id="sp-duration-input" type="number" min="100" max="30000" step="100" value="${durationMs}" data-sp-duration ${sessionOff} aria-label="Preview transition duration in milliseconds">
              <span class="muted">ms</span>
            </label>
            <button class="button" type="button" data-op="sp-preview" ${afterMeasureOff}>Preview</button>
          </div>
        </div>

        <div class="jc-step">
          <div class="jc-step-head">
            <span class="jc-step-num ov-num">4</span>
            <div>
              <strong>Save &amp; Finish</strong>
              <small>Calls <code>SaveStandPitchCalibration</code> to save correction to file and update the standing pose.</small>
            </div>
            <div class="sp-head-actions">
              <button class="button primary" type="button" data-op="sp-save" ${afterMeasureOff}>Save</button>
              <button class="button danger" type="button" data-op="sp-cancel" ${cancelOff}>Cancel</button>
            </div>
          </div>
          ${sp.lastNote ? `<p class="status-message ok" role="status">${esc(sp.lastNote)}</p>` : ''}
        </div>
      </div>
    </section>
  </div>`;
}
