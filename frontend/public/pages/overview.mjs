import { connectionNotice } from '../shared/connection-notice.mjs';
// Overview page: hardware inventory and robot telemetry.
// state contains the current robot readings and UI selections from app.js.
// These functions return HTML only. Button data-op values are handled in app.js.
import { icon, esc, format, imuAxes } from '../ui-core.mjs';
import { ready, count, label, tag, panelHead, metric } from '../shared/view-helpers.mjs';
import { robotStage } from '../components/robot-stage.mjs';

function component(state, glyph, title, detail, value, active = false) { return `<button class="component-card ${active ? 'component-active' : ''}" data-nav="settings">
        <div>${icon(glyph)}<strong>${esc(title)}</strong>
        <span>${esc(value)}</span>
        </div>
        <small>${esc(detail)}</small>
        </button>`; }

function inventory(state) {
  const hw = state.hardware?.hardware;
  return `<aside class="panel component-panel">${panelHead('Components', '', `<span class="mono muted">${count(state) ? '04' : '—'}</span>`)}<div class="component-search">${icon('target')}<input id="component-search" aria-label="Filter components" placeholder="Find a component…">
        <kbd>/</kbd>
        </div>
        <div class="component-groups">
        <div class="component-group">
        <h3>BODY / MOTION <span>⌄</span>
        </h3>${component(state, 'chip', 'Servo controller', hw ? (hw.bus.transport === 'usb_hid' ? 'USB HID · Bus controller' : 'GPIO UART · 9600 baud') : 'Connect to inspect hardware', hw ? '01' : '—', true)}${component(state, 'servo', 'Bus servos', hw ? 'Position feedback available' : 'Waiting for robot configuration', count(state) ? String(count(state)).padStart(2, '0') : '—')}</div>
        <div class="component-group">
        <h3>HEAD / VISION <span>⌄</span>
        </h3>${component(state, 'camera', 'Camera', hw ? `${hw.camera?.backend?.toUpperCase() || 'Camera'} · ${hw.camera?.width || '—'} × ${hw.camera?.height || '—'}` : 'USB or CSI camera', hw ? '01' : '—')}${component(state, 'move', 'Pan & tilt', hw ? `${hw.head?.backend === 'linux_pwm' ? 'Linux PWM' : hw.head?.backend || 'PWM'} · Head servos` : 'Independent head control', hw ? '02' : '—')}</div>
        <div class="component-group">
        <h3>SENSING <span>⌄</span>
        </h3>${component(state, 'imu', 'Inertial sensor', hw ? hw.imu?.backend === 'mpu6050_i2c' ? 'MPU6050 · I²C' : hw.imu?.backend || 'IMU' : 'Accelerometer + gyroscope', hw ? '6 AXIS' : '—')}</div>
        </div>
        <a class="component-footer" href="/settings" data-nav="settings">${icon('sliders')} Hardware settings ${icon('arrow')}</a>
        </aside>`;
}

export function overview(state) {
  const axes = imuAxes(state.imu), responding = state.positions.filter(Number.isFinite).length;
  return `${connectionNotice(state)}<div class="dashboard-grid">${inventory(state)}${robotStage(state)}<aside class="overview-right">
        <section class="panel status-panel">${panelHead('At a glance', label(state), tag(state.demo ? 'Demo' : ready(state) ? 'Connected' : 'Offline', ready(state) ? 'green' : 'neutral'))}<div class="health-row">
        <span>Servo feedback</span>
        <strong>${responding ? `${responding} / ${count(state)}` : '—'}</strong>
        </div>
        <div class="health-row">
        <span>Control link</span>
        <strong>${state.hardware ? state.hardware.hardware.bus.transport === 'usb_hid' ? 'USB HID' : 'GPIO UART' : '—'}</strong>
        </div>
        <div class="health-row">
        <span>IMU reception</span>
        <strong class="${state.imu ? 'green-text' : ''}">${state.imu ? 'Receiving' : '—'}</strong>
        </div>
        <div class="health-row">
        <span>Auto stand-up</span>
        <strong>${state.recovery ? state.recovery.enabled ? 'Enabled' : 'Off' : '—'}</strong>
        </div>
        </section>
        <div class="mini-metrics">${metric('Servos', responding || '—', '', responding ? 'responding' : 'no telemetry', 'servo')}${metric('Link', state.latency === null ? '—' : state.latency, 'ms', state.demo ? 'simulated' : 'API round trip', 'bolt')}${metric('Supply', state.demo ? '12.4' : '—', 'V', state.demo ? 'demo value' : 'API unavailable', 'chip')}</div>
        <section class="panel shortcuts-panel">${panelHead('Make a move', 'A few good places to start.')}<button class="shortcut" data-nav="control">
        <span class="shortcut-icon peach">${icon('move')}</span>
        <span>
        <strong>Take control</strong>
        <small>One step at a time</small>
        </span>${icon('arrow')}</button>
        <button class="shortcut" data-nav="actions">
        <span class="shortcut-icon violet">${icon('play')}</span>
        <span>
        <strong>Find your rhythm</strong>
        <small>Actions & dance library</small>
        </span>${icon('arrow')}</button>
        <button class="shortcut" data-nav="vision">
        <span class="shortcut-icon mint">${icon('camera')}</span>
        <span>
        <strong>See what it sees</strong>
        <small>Camera & vision</small>
        </span>${icon('arrow')}</button>
        </section>
        <section class="studio-note">
        <span class="tiny-cross">✳</span>
        <p>Big ideas.<br>
        <strong>Small beginnings.</strong>
        </p>
        <span class="mono">ONE BOT. ONE PC. YOUR POSSIBILITIES.</span>
        </section>
        </aside>
        </div>
        <section class="panel telemetry-strip">
        <div class="strip-title">${icon('activity')} <strong>Motion feedback</strong>
        <span class="tag neutral">${state.demo ? 'DEMO' : 'LIVE POSITION'}</span>
        </div>
        <div class="servo-bars">${Array.from({ length: count(state) || 16 }, (_, i) => `<button class="servo-bar" data-op="servo-focus" data-id="${i + 1}" aria-label="Inspect servo ${i + 1}">
        <svg viewBox="0 0 100 5" preserveAspectRatio="none">
        <rect width="100" height="5" rx="2.5" fill="#eeedeb"/>
        <rect width="${Number.isFinite(state.positions[i]) ? state.positions[i] / 10 : 0}" height="5" rx="2.5" fill="#eb6448"/>
        </svg>
        <span>${String(i + 1).padStart(2, '0')}</span>
        </button>`).join('')}</div>
        <div class="strip-end">${format(axes.accel[2], 2)} <small>g · Z AXIS</small>
        </div>
        </section>`;
}
