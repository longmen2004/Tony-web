// Overview page — Educational Scratch-inspired layout (English UI, Light default + Dark mode):
//   - Top row: 4 equal KPI cards (Connection, Servos, Battery, Balance with tilt direction/degrees)
//   - Main 2-column area:
//       Left  : Robot Joint Status (TonyPi front photo + 16 clean capsule ID badges; raw ticks on hover)
//       Right : Balance & Orientation (circular level gauge + Roll / Pitch / Yaw °) + Quick Actions (3 buttons)
// Strict CSP: zero inline style="" attributes.
import { connectionNotice } from '../shared/connection-notice.mjs';
import { esc } from '../ui-core.mjs';
import { ready, count, disabled } from '../shared/view-helpers.mjs';
import { robotStage } from '../components/robot-stage.mjs';
import { autoStandUpTogglePanel } from '../components/recovery-panel.mjs';

const KPI_ICONS = {
  wifi: `<svg class="ov-kpi-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.55a11 11 0 0 1 14.08 0"/><path d="M8.53 16.11a6 6 0 0 1 6.95 0"/><circle cx="12" cy="20" r="1"/></svg>`,
  servos: `<svg class="ov-kpi-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="8" width="16" height="11" rx="3"/><path d="M12 4v4M9 13h.01M15 13h.01M9 16h6"/></svg>`,
  battery: `<svg class="ov-kpi-icon ok" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="7" width="17" height="10" rx="2.5"/><path d="M22 10.5v3"/><rect x="4.5" y="9.5" width="10" height="5" rx="1" fill="currentColor" stroke="none"/></svg>`,
  balance: `<svg class="ov-kpi-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v16M5 9h14M8 20h8"/><circle cx="6.5" cy="13.5" r="2"/><circle cx="17.5" cy="13.5" r="2"/></svg>`,
  home: `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V20a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9.5"/><path d="M9 21v-6h6v6"/></svg>`,
  control: `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="7" width="20" height="10" rx="5"/><path d="M7 12h4M9 10v4"/><circle cx="15.5" cy="11" r=".8" fill="currentColor"/><circle cx="17.5" cy="13" r=".8" fill="currentColor"/></svg>`,
  vision: `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg>`
};

function tiltSummary(angles) {
  if (!angles || (!Number.isFinite(angles.roll) && !Number.isFinite(angles.pitch))) {
    return { label: '—', sub: 'Waiting for IMU', tilted: false };
  }
  const pitch = Number.isFinite(angles.pitch) ? angles.pitch : 0;
  const roll = Number.isFinite(angles.roll) ? angles.roll : 0;
  const tilted = Math.abs(pitch) > 10 || Math.abs(roll) > 10;
  const fb = Math.abs(pitch) < 0.5 ? 'Level' : `${pitch > 0 ? 'Fwd' : 'Back'} ${Math.abs(pitch).toFixed(1)}°`;
  const lr = Math.abs(roll) < 0.5 ? 'Center' : `${roll > 0 ? 'Right' : 'Left'} ${Math.abs(roll).toFixed(1)}°`;
  const sub = !tilted && Math.abs(pitch) < 1.5 && Math.abs(roll) < 1.5
    ? `IMU stabilized · ${fb}, ${lr}`
    : `${fb} · ${lr}`;
  return { label: tilted ? 'Tilted' : 'Upright', sub, tilted };
}

function kpiRow(state) {
  const online = ready(state);
  const total = count(state) || 16;
  const responding = (state.positions || []).filter(Number.isFinite).length;

  // 1. Connection
  const connValue = state.demo ? 'Demo' : online ? 'Connected' : 'Disconnected';
  const connSub = state.demo ? 'Simulated robot' : online ? (state.robot?.ip || state.robot?.id || 'Online') : 'No robot selected';

  // 2. Servos
  const servoValue = responding ? `${responding} / ${total} Ready` : online ? `0 / ${total} Ready` : '—';
  const servoSub = responding === total ? 'All motors active' : responding > 0 ? `${total - responding} motor(s) missing` : online ? 'Reading motors…' : 'Offline';

  // 3. Battery (clean N/A when no voltage API; demo shows example values)
  const batPct = state.demo ? '85%' : 'N/A';
  const batSub = state.demo ? '11.2V · Good' : 'API unavailable';
  const batSubCls = state.demo ? 'ov-kpi-sub ok' : 'ov-kpi-sub';

  // 4. Balance (Upright / Tilted + Fwd/Back/Left/Right degrees)
  const bal = tiltSummary(state.imuAngles);

  return `<div class="ov-kpi-row" aria-label="Robot status overview">
    <section class="ov-kpi-card">
      ${KPI_ICONS.wifi}
      <div class="ov-kpi-body">
        <span class="ov-kpi-label">Connection</span>
        <strong class="ov-kpi-value">${esc(connValue)}</strong>
        <span class="ov-kpi-sub mono">${esc(connSub)}</span>
      </div>
    </section>
    <section class="ov-kpi-card">
      ${KPI_ICONS.servos}
      <div class="ov-kpi-body">
        <span class="ov-kpi-label">Servos</span>
        <strong class="ov-kpi-value ov-num">${esc(servoValue)}</strong>
        <span class="ov-kpi-sub">${esc(servoSub)}</span>
      </div>
    </section>
    <section class="ov-kpi-card">
      ${KPI_ICONS.battery}
      <div class="ov-kpi-body">
        <span class="ov-kpi-label">Battery</span>
        <strong class="ov-kpi-value ov-num">${esc(batPct)}</strong>
        <span class="${batSubCls}">${esc(batSub)}</span>
      </div>
    </section>
    <section class="ov-kpi-card">
      ${KPI_ICONS.balance}
      <div class="ov-kpi-body">
        <span class="ov-kpi-label">Balance</span>
        <strong class="ov-kpi-value${bal.tilted ? ' warn' : ''}">${esc(bal.label)}</strong>
        <span class="ov-kpi-sub ov-num">${esc(bal.sub)}</span>
      </div>
    </section>
  </div>`;
}

function balanceCard(state) {
  const cur = state.imuAngles || {};
  const roll = Number.isFinite(cur.roll) ? cur.roll : null;
  const pitch = Number.isFinite(cur.pitch) ? cur.pitch : null;
  const yaw = Number.isFinite(cur.yaw) ? cur.yaw : null;
  const fmtDeg = v => (v !== null ? `${v.toFixed(1)}°` : '—');

  // Map roll/pitch (-30°..+30°) onto the circular dial radius (max 42 px from center 80,80).
  const clamp = (v, lim) => Math.max(-lim, Math.min(lim, v));
  const dx = roll !== null ? clamp((roll / 30) * 42, 42) : 0;
  const dy = pitch !== null ? clamp((pitch / 30) * 42, 42) : 0;
  const cx = (80 + dx).toFixed(1);
  const cy = (80 + dy).toFixed(1);
  const tilted = (roll !== null && Math.abs(roll) > 10) || (pitch !== null && Math.abs(pitch) > 10);

  return `<section class="ov-card ov-balance-card" aria-label="Balance and Orientation">
    <div class="ov-card-head"><h2>Balance &amp; Orientation</h2></div>
    <div class="ov-gauge-wrap">
      <svg class="ov-gauge" viewBox="0 0 160 160" role="img" aria-label="Circular balance level indicator">
        <circle class="ov-gauge-ring" cx="80" cy="80" r="68"/>
        <circle class="ov-gauge-ring inner" cx="80" cy="80" r="40"/>
        <line class="ov-gauge-axis" x1="80" y1="12" x2="80" y2="148"/>
        <line class="ov-gauge-axis" x1="12" y1="80" x2="148" y2="80"/>
        <g id="ov-gauge-reticle" class="ov-gauge-reticle${tilted ? ' tilted' : ''}" transform="translate(${cx} ${cy})">
          <circle class="ov-reticle-halo" cx="0" cy="0" r="16"/>
          <line class="ov-reticle-cross" x1="-18" y1="0" x2="-7" y2="0"/>
          <line class="ov-reticle-cross" x1="7" y1="0" x2="18" y2="0"/>
          <line class="ov-reticle-cross" x1="0" y1="-18" x2="0" y2="-7"/>
          <line class="ov-reticle-cross" x1="0" y1="7" x2="0" y2="18"/>
          <circle class="ov-reticle-ring" cx="0" cy="0" r="7"/>
        </g>
      </svg>
    </div>
    <div class="ov-rpy-row ov-num">
      <span><small>Roll:</small> <strong id="ov-roll">${esc(fmtDeg(roll))}</strong></span>
      <span><small>Pitch:</small> <strong id="ov-pitch">${esc(fmtDeg(pitch))}</strong></span>
      <span><small>Yaw:</small> <strong id="ov-yaw">${esc(fmtDeg(yaw))}</strong></span>
    </div>
  </section>`;
}

function quickActionsCard(state) {
  return `<section class="ov-card ov-actions-card" aria-label="Quick Actions">
    <div class="ov-card-head"><h2>Quick Actions</h2></div>
    <div class="ov-actions-stack">
      <button class="button primary ov-qa-btn" type="button" data-op="library-zero-point" ${disabled(state, 'RunActionFrom')}>${KPI_ICONS.home} Set Zero Posture</button>
      <a class="button ov-qa-btn" href="/control" data-nav="control">${KPI_ICONS.control} Open Control</a>
      <a class="button ov-qa-btn" href="/vision" data-nav="vision">${KPI_ICONS.vision} Open Vision</a>
    </div>
  </section>`;
}

export function overview(state) {
  return `${connectionNotice(state)}
  <div class="ov-page">
    ${kpiRow(state)}
    <div class="ov-main-grid">
      ${robotStage(state)}
      <aside class="ov-side" aria-label="Auto stand-up, Balance and Quick Actions">
        ${autoStandUpTogglePanel(state)}
        ${balanceCard(state)}
        ${quickActionsCard(state)}
      </aside>
    </div>
  </div>`;
}
