import { connectionNotice } from '../shared/connection-notice.mjs';
// Dashboard (Overview) page: connection summary, robot card, shortcuts, hardware and
// live servo positions. state contains the robot readings and UI selections from app.js.
// These functions return HTML only. Button data-op values are handled in app.js.
import { icon, esc, format, imuAxes } from '../ui-core.mjs';
import { ready, count, label, tag, panelHead } from '../shared/view-helpers.mjs';
import { robotStage } from '../components/robot-stage.mjs';
import { activityList } from '../components/activity-list.mjs';

function stat(glyph, tone, name, value, unit, note) {
  return `<div class="stat-card"><span class="stat-icon ${tone}">${icon(glyph)}</span><div class="stat-body"><div class="stat-label">${esc(name)}</div><div class="stat-value">${esc(value)}${unit ? `<small>${esc(unit)}</small>` : ''}</div><div class="stat-note">${esc(note)}</div></div></div>`;
}

function component(glyph, title, detail, value) {
  return `<button class="component-card" data-nav="settings"><div>${icon(glyph)}<strong>${esc(title)}</strong><span>${esc(value)}</span></div><small>${esc(detail)}</small></button>`;
}

function inventory(state) {
  const hw = state.hardware?.hardware;
  return `<section class="panel">${panelHead('Hardware', 'Components reported by the robot profile.', `<div class="panel-toolbar"><label class="search-field">${icon('target')}<input id="component-search" aria-label="Filter components" placeholder="Filter components"><kbd>/</kbd></label></div>`)}
    <div class="component-grid">
      <span class="component-group-label">Body · motion</span>
      ${component('chip', 'Servo controller', hw ? (hw.bus.transport === 'usb_hid' ? 'USB HID · Bus controller' : 'GPIO UART · 9600 baud') : 'Connect to inspect hardware', hw ? '01' : '—')}
      ${component('servo', 'Bus servos', hw ? 'Position feedback available' : 'Waiting for robot configuration', count(state) ? String(count(state)).padStart(2, '0') : '—')}
      <span class="component-group-label">Head · vision</span>
      ${component('camera', 'Camera', hw ? `${hw.camera?.backend?.toUpperCase() || 'Camera'} · ${hw.camera?.width || '—'} × ${hw.camera?.height || '—'}` : 'USB or CSI camera', hw ? '01' : '—')}
      ${component('move', 'Pan & tilt', hw ? `${hw.head?.backend === 'linux_pwm' ? 'Linux PWM' : hw.head?.backend || 'PWM'} · Head servos` : 'Independent head control', hw ? '02' : '—')}
      <span class="component-group-label">Sensing</span>
      ${component('imu', 'Inertial sensor', hw ? hw.imu?.backend === 'mpu6050_i2c' ? 'MPU6050 · I²C' : hw.imu?.backend || 'IMU' : 'Accelerometer + gyroscope', hw ? '6 AXIS' : '—')}
    </div>
  </section>`;
}

function quickLink(nav, glyph, tone, title, detail, extra = '') {
  return `<button class="quick-link" data-nav="${nav}"${extra}><span class="quick-icon ${tone}">${icon(glyph)}</span><span><strong>${esc(title)}</strong><small>${esc(detail)}</small></span>${icon('arrow')}</button>`;
}

// Joint groups by bus ID, from the verified rear-view layout in ui-core.mjs servoNames
// (IDs 1-8 are the robot's left side, 9-16 its right side).
const jointGroups = [
  ['Left leg', [1, 2, 3, 4, 5]], ['Left arm', [6, 7, 8]],
  ['Right leg', [9, 10, 11, 12, 13]], ['Right arm', [14, 15, 16]]
];

function jointHealth(state) {
  const total = count(state);
  const rows = jointGroups.map(([name, ids]) => {
    const inRange = ids.filter(id => !total || id <= total);
    const answered = inRange.filter(id => Number.isFinite(state.positions[id - 1])).length;
    const tone = !state.positions.length ? 'neutral' : answered === inRange.length ? 'ok' : answered ? 'warn' : 'off';
    const text = !state.positions.length ? 'No data' : answered === inRange.length ? 'All answered' : `${inRange.length - answered} not answering`;
    return `<div class="joint-row ${tone}"><span class="joint-dot" aria-hidden="true"></span><span>${esc(name)} <small class="mono">ID ${ids[0]}–${ids[ids.length - 1]}</small></span><strong>${esc(text)}</strong></div>`;
  }).join('');
  return `<section class="panel joint-panel">${panelHead('Joint health', 'Position replies grouped by limb.', `<button class="text-button" data-nav="status">Open diagnostics ${icon('arrow')}</button>`)}<div class="joint-rows">${rows}</div></section>`;
}

export function overview(state) {
  const axes = imuAxes(state.imu), responding = state.positions.filter(Number.isFinite).length, online = ready(state);
  return `${connectionNotice(state)}
  <div class="stat-grid">
    ${stat('network', state.demo ? 'warn' : online ? 'ok' : 'off', 'Link', state.latency === null ? (state.demo ? 'Demo' : online ? 'Online' : 'Offline') : state.latency, state.latency === null ? '' : 'ms', state.demo ? 'simulated' : online ? `${state.robot?.model || 'Robot'} · API round trip` : 'No robot selected')}
    ${stat('servo', responding ? 'ok' : 'off', 'Servos responding', responding ? `${responding} / ${count(state) || responding}` : '—', '', responding ? 'position feedback' : 'no telemetry')}
    ${stat('imu', state.imu ? 'ok' : 'off', 'IMU · Z axis', format(axes.accel[2], 2), 'g', state.imu ? 'receiving' : 'waiting for data')}
    ${stat('bolt', 'off', 'Supply voltage', state.demo ? '12.4' : '—', state.demo ? 'V' : '', state.demo ? 'demo value' : 'API unavailable')}
  </div>
  <div class="dash-grid">
    ${robotStage(state)}
    <div class="dash-side">
      <section class="panel">${panelHead('Quick start', 'Jump straight into a task.')}
        <div class="quick-links">
          ${quickLink('control', 'gamepad', 'tone-blue', 'Control', 'Drive manually or run modes 1–8')}
          ${quickLink('actions', 'play', 'tone-green', 'Actions', 'Run gestures, dances and sequences')}
          ${quickLink('vision', 'eye', 'tone-amber', 'Vision', 'See what the robot sees')}
        </div>
      </section>
      ${jointHealth(state)}
      <section class="panel">${panelHead('Recent activity', 'Sent · confirmed · failed', tag(state.recovery ? state.recovery.enabled ? 'Auto stand-up on' : 'Auto stand-up off' : label(state), state.recovery?.enabled ? 'green' : 'neutral'))}
        <div class="activity-list">${activityList(state)}</div>
      </section>
    </div>
  </div>
  <div class="page-stack">
    <section class="panel telemetry-panel">${panelHead('Servo positions', 'Live position per bus ID (0–1000 ticks). Select one to inspect it on Control.', tag(state.demo ? 'Demo' : responding ? 'Live' : 'Waiting', responding ? 'green' : 'neutral'))}
      <div class="servo-bars">${Array.from({ length: count(state) || 16 }, (_, i) => {
        const value = state.positions[i], width = Number.isFinite(value) ? Math.max(0, Math.min(100, value / 10)) : 0;
        return `<button class="servo-bar" data-op="servo-focus" data-id="${i + 1}" aria-label="Inspect servo ${i + 1}"><svg class="servo-bar-track" viewBox="0 0 100 6" preserveAspectRatio="none" aria-hidden="true"><rect class="servo-bar-fill" width="${width.toFixed(1)}" height="6" rx="3"/></svg><span><b>${String(i + 1).padStart(2, '0')}</b>${Number.isFinite(value) ? format(value, 0) : '—'}</span></button>`;
      }).join('')}</div>
    </section>
    ${inventory(state)}
  </div>`;
}
