// Dashboard (Overview) page:
//   - Slim single-row Status Bar (connection, latency with warning color, servos, IMU, UART, compact voltage chip)
//   - TonyPi interactive SVG schematic with live ID 01–16 joint ticks (replaces cartoon + duplicate 16-box table)
//   - Live telemetry sparklines: Link latency (ms) & IMU Roll / Pitch / Yaw (°)
//   - Compact Joint health, Key–Value Hardware list (search hidden until > 12 items), and Recent activity
// Strict CSP: zero inline style="" attributes.
import { connectionNotice } from '../shared/connection-notice.mjs';
import { icon, esc, format, imuAxes } from '../ui-core.mjs';
import { ready, count } from '../shared/view-helpers.mjs';
import { robotStage } from '../components/robot-stage.mjs';

const HARDWARE_SEARCH_THRESHOLD = 12;

function latencyTone(ms) {
  if (!Number.isFinite(ms)) return 'muted';
  if (ms > 300) return 'slow';
  if (ms >= 150) return 'warn';
  return 'ok';
}

function statusBar(state) {
  const online = ready(state);
  const hw = state.hardware?.hardware;
  const axes = imuAxes(state.imu);
  const total = count(state) || 16;
  const responding = (state.positions || []).filter(Number.isFinite).length;
  const connText = state.demo
    ? 'Demo (simulated)'
    : online
      ? `Connected (${state.robot?.ip || state.robot?.id || 'online'})`
      : 'Offline';
  const dotCls = state.demo ? 'demo' : online ? 'online' : '';
  const pingTone = latencyTone(state.latency);
  const pingText = Number.isFinite(state.latency) ? `${state.latency} ms` : '—';
  const servoText = responding ? `${responding}/${total}` : '—';
  const servoTone = responding === total ? 'ok' : responding ? 'warn' : 'muted';
  const imuText = state.imu && Number.isFinite(axes.accel[2]) ? `${format(axes.accel[2], 2)} g` : '—';
  const busLabel = hw ? (hw.bus?.transport === 'usb_hid' ? 'USB HID' : 'UART: 9600') : 'UART: —';
  const voltageChip = state.demo ? '12.4 V' : 'API unavailable';

  return `<div class="ov-status-bar" role="status" aria-label="Robot telemetry status bar">
    <div class="ov-sb-items">
      <span class="ov-sb-item"><span class="status-dot ${dotCls}" aria-hidden="true"></span><strong>${esc(connText)}</strong></span>
      <span class="ov-sb-sep" aria-hidden="true"></span>
      <span class="ov-sb-item"><span class="ov-sb-key">Ping:</span><strong class="ov-num tone-${pingTone}">${esc(pingText)}</strong></span>
      <span class="ov-sb-sep" aria-hidden="true"></span>
      <span class="ov-sb-item"><span class="ov-sb-key">Servos:</span><strong class="ov-num tone-${servoTone}">${esc(servoText)}</strong></span>
      <span class="ov-sb-sep" aria-hidden="true"></span>
      <span class="ov-sb-item"><span class="ov-sb-key">IMU:</span><strong class="ov-num">${esc(imuText)}</strong></span>
      <span class="ov-sb-sep" aria-hidden="true"></span>
      <span class="ov-sb-item"><strong class="ov-num">${esc(busLabel)}</strong></span>
    </div>
    <span class="ov-voltage-chip ov-num" title="Supply voltage">${esc(state.demo ? `Supply: ${voltageChip}` : `Voltage: ${voltageChip}`)}</span>
  </div>`;
}

function sparkPath(values, width, height, padY, minVal, maxVal) {
  if (!values.length) return '';
  const span = Math.max(0.001, maxVal - minVal);
  const stepX = values.length > 1 ? width / (values.length - 1) : 0;
  const pts = values.map((v, i) => {
    const x = values.length > 1 ? i * stepX : width / 2;
    const y = height - padY - ((v - minVal) / span) * (height - padY * 2);
    return `${x.toFixed(1)},${Math.max(padY, Math.min(height - padY, y)).toFixed(1)}`;
  });
  return `M${pts.join(' L')}`;
}

function latencySparkline(state) {
  const hist = Array.isArray(state.latencyHistory) ? state.latencyHistory.filter(Number.isFinite) : [];
  const current = Number.isFinite(state.latency) ? state.latency : null;
  const tone = latencyTone(current);
  const w = 280, h = 54, padY = 6;
  const maxVal = hist.length ? Math.max(200, ...hist) * 1.1 : 400;
  const minVal = 0;
  const line = hist.length >= 2 ? sparkPath(hist, w, h, padY, minVal, maxVal) : '';
  const area = line ? `${line} L${w},${h} L0,${h} Z` : '';
  const warnY = (h - padY - (150 / maxVal) * (h - padY * 2)).toFixed(1);
  const minText = hist.length ? Math.min(...hist) : null;
  const maxText = hist.length ? Math.max(...hist) : null;

  return `<div class="ov-spark-block">
    <div class="ov-spark-head">
      <div>
        <span class="ov-spark-title">Link latency</span>
        <span class="ov-spark-meta ov-num">${minText !== null ? `min ${minText} · max ${maxText} ms` : 'waiting for samples'}</span>
      </div>
      <strong class="ov-spark-val ov-num tone-${tone}">${current !== null ? `${current} ms` : '—'}</strong>
    </div>
    <svg class="ov-spark-svg tone-${tone}" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" role="img" aria-label="Live link latency sparkline">
      <line class="ov-spark-ref" x1="0" y1="${warnY}" x2="${w}" y2="${warnY}"/>
      ${area ? `<path class="ov-spark-area" d="${area}"/>` : ''}
      ${line ? `<path class="ov-spark-line" d="${line}"/>` : '<line class="ov-spark-empty" x1="0" y1="27" x2="280" y2="27"/>'}
    </svg>
  </div>`;
}

function imuSparkline(state) {
  const hist = state.imuAnglesHistory || { roll: [], pitch: [], yaw: [] };
  const roll = Array.isArray(hist.roll) ? hist.roll.filter(Number.isFinite) : [];
  const pitch = Array.isArray(hist.pitch) ? hist.pitch.filter(Number.isFinite) : [];
  const yaw = Array.isArray(hist.yaw) ? hist.yaw.filter(Number.isFinite) : [];
  const cur = state.imuAngles;
  const w = 280, h = 62, padY = 6;
  const all = [...roll, ...pitch, ...yaw];
  const bound = Math.max(15, ...all.map(v => Math.abs(v))) * 1.15;
  const rollPath = roll.length >= 2 ? sparkPath(roll, w, h, padY, -bound, bound) : '';
  const pitchPath = pitch.length >= 2 ? sparkPath(pitch, w, h, padY, -bound, bound) : '';
  const yawPath = yaw.length >= 2 ? sparkPath(yaw, w, h, padY, -bound, bound) : '';
  const fmtDeg = v => (Number.isFinite(v) ? `${v >= 0 ? '+' : ''}${v.toFixed(1)}°` : '—');

  return `<div class="ov-spark-block">
    <div class="ov-spark-head">
      <span class="ov-spark-title">IMU orientation</span>
      <div class="ov-imu-legend ov-num">
        <span class="ov-axis-r">R ${esc(fmtDeg(cur?.roll))}</span>
        <span class="ov-axis-p">P ${esc(fmtDeg(cur?.pitch))}</span>
        <span class="ov-axis-y">Y ${esc(fmtDeg(cur?.yaw))}</span>
      </div>
    </div>
    <svg class="ov-spark-svg" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" role="img" aria-label="Live IMU Roll, Pitch and Yaw sparkline">
      <line class="ov-spark-ref" x1="0" y1="${h / 2}" x2="${w}" y2="${h / 2}"/>
      ${rollPath ? `<path class="ov-spark-line axis-r" d="${rollPath}"/>` : ''}
      ${pitchPath ? `<path class="ov-spark-line axis-p" d="${pitchPath}"/>` : ''}
      ${yawPath ? `<path class="ov-spark-line axis-y" d="${yawPath}"/>` : ''}
      ${!rollPath && !pitchPath && !yawPath ? `<line class="ov-spark-empty" x1="0" y1="${h / 2}" x2="${w}" y2="${h / 2}"/>` : ''}
    </svg>
  </div>`;
}

function hardwareList(state) {
  const hw = state.hardware?.hardware;
  const items = [
    { key: 'Servo controller', detail: hw ? (hw.bus?.transport === 'usb_hid' ? 'USB HID · Bus controller' : 'GPIO UART · 9600 baud') : 'Not connected', val: hw ? '01' : '—' },
    { key: 'Bus servos', detail: hw ? 'Position feedback' : 'Waiting for profile', val: count(state) ? String(count(state)).padStart(2, '0') : '—' },
    { key: 'Camera', detail: hw ? `${hw.camera?.backend?.toUpperCase() || 'Camera'} · ${hw.camera?.width || '—'}×${hw.camera?.height || '—'}` : 'USB / CSI', val: hw ? '01' : '—' },
    { key: 'Pan & tilt', detail: hw ? `${hw.head?.backend === 'linux_pwm' ? 'Linux PWM' : hw.head?.backend || 'PWM'} · Head` : 'Head servos', val: hw ? '02' : '—' },
    { key: 'Inertial sensor', detail: hw ? (hw.imu?.backend === 'mpu6050_i2c' ? 'MPU6050 · I²C' : hw.imu?.backend || 'IMU') : '6-axis IMU', val: hw ? '6-AX' : '—' }
  ];
  const searchHtml = items.length > HARDWARE_SEARCH_THRESHOLD
    ? `<label class="search-field">${icon('target')}<input id="component-search" aria-label="Filter components" placeholder="Filter components"></label>`
    : '';
  return `<section class="ov-section">
    <div class="ov-sec-head">
      <h3>Hardware</h3>
      ${searchHtml || `<button class="text-button" type="button" data-nav="settings">Configure ${icon('arrow')}</button>`}
    </div>
    <div class="ov-kv-list">
      ${items.map(it => `<button class="ov-kv-row ov-kv-btn" type="button" data-nav="settings"><span class="ov-kv-left"><strong>${esc(it.key)}</strong><small class="ov-muted">${esc(it.detail)}</small></span><span class="ov-num ov-kv-val">${esc(it.val)}</span></button>`).join('')}
    </div>
  </section>`;
}

export function overview(state) {
  return `${connectionNotice(state)}
  <div class="ov-page">
    ${statusBar(state)}
    <div class="ov-grid">
      ${robotStage(state)}
      <aside class="ov-side" aria-label="Live telemetry and hardware">
        <section class="ov-section">
          <div class="ov-sec-head">
            <h3>Live telemetry</h3>
            <span class="ov-sec-hint ov-num">2.5 s poll</span>
          </div>
          <div class="ov-sparks">
            ${latencySparkline(state)}
            ${imuSparkline(state)}
          </div>
        </section>
        ${hardwareList(state)}
      </aside>
    </div>
  </div>`;
}
