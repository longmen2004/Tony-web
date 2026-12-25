// TonyPi Live Joint Photo Diagram for the Overview page.
// Shows the real TonyPi front photo (/imag/robot_front.jpg) with verified 16-joint
// coordinates, dashed emerald leader lines, joint markers, and live clickable
// tick readouts + progress bars (ID 01–16, 0–1000 ticks).
// Pure SVG (strict CSP: zero inline style="" attributes).
import { icon, esc, format, servoNames } from '../ui-core.mjs';
import { ready, count } from '../shared/view-helpers.mjs';
import { JOINTS } from './servo-diagram.mjs';

const BOX = { width: 820, height: 644 };
const PHOTO = { width: 832, height: 1255 };
const IMAGE_HEIGHT = 620;
const IMAGE_TOP = 12;
const SCALE = IMAGE_HEIGHT / PHOTO.height;
const IMAGE_WIDTH = PHOTO.width * SCALE;
const IMAGE_LEFT = (BOX.width - IMAGE_WIDTH) / 2;

const CALLOUT = { width: 154, height: 50 };
const LEFT_IDS = [16, 15, 14, 13, 12, 11, 10, 9];
const RIGHT_IDS = [8, 7, 6, 5, 4, 3, 2, 1];
const rowY = index => 48 + index * 78;
const pad = id => String(id).padStart(2, '0');
const n = v => v.toFixed(1);

function jointXY(id) {
  const pt = JOINTS[id];
  return pt ? [IMAGE_LEFT + pt[0] * SCALE, IMAGE_TOP + pt[1] * SCALE] : [BOX.width / 2, BOX.height / 2];
}

function jointCallout(state, id, side, index, total) {
  const value = state.positions?.[id - 1];
  const live = Number.isFinite(value);
  const online = ready(state);
  const disabled = total && id > total;
  const hasErr = online && !disabled && state.positions?.length > 0 && !live;
  const pct = live ? Math.max(0, Math.min(100, value / 10)) : 0;
  const x = side === 'left' ? 12 : BOX.width - CALLOUT.width - 12;
  const y = rowY(index) - CALLOUT.height / 2;
  const [jx, jy] = jointXY(id);
  const anchorX = side === 'left' ? x + CALLOUT.width : x;
  const anchorY = rowY(index);
  const stateCls = disabled ? 'off' : live ? 'ok' : hasErr ? 'err' : 'idle';
  const jointName = servoNames[id - 1] || `Servo ${id}`;
  const barW = CALLOUT.width - 20;
  const fillW = (barW * pct / 100).toFixed(1);

  return `<g class="tp-joint ${stateCls}">
    <line class="tp-leader-dashed" x1="${anchorX}" y1="${anchorY}" x2="${n(jx)}" y2="${n(jy)}"/>
    <circle class="tp-photo-dot-halo" cx="${n(jx)}" cy="${n(jy)}" r="9"/>
    <circle class="tp-photo-dot-ring" cx="${n(jx)}" cy="${n(jy)}" r="5.5"/>
    <circle class="tp-photo-dot-core" cx="${n(jx)}" cy="${n(jy)}" r="2.5"/>
    <g class="tp-callout" transform="translate(${x} ${y})" data-op="servo-focus" data-id="${id}" role="button" tabindex="0" aria-label="ID ${pad(id)} (${esc(jointName)}): ${live ? `${format(value, 0)} ticks` : 'no data'}">
      <title>ID ${pad(id)} · ${esc(jointName)} · ${live ? `${format(value, 0)} ticks` : 'Waiting'}</title>
      <rect class="tp-callout-bg" width="${CALLOUT.width}" height="${CALLOUT.height}" rx="10"/>
      <text class="tp-callout-id" x="11" y="21">ID ${pad(id)}</text>
      <text class="tp-callout-val" x="${CALLOUT.width - 11}" y="21" text-anchor="end">${live ? esc(format(value, 0)) : '—'}</text>
      <rect class="tp-bar-track" x="10" y="32" width="${barW}" height="4.5" rx="2.2"/>
      <rect class="tp-bar-fill" x="10" y="32" width="${fillW}" height="4.5" rx="2.2"/>
    </g>
  </g>`;
}

export function robotStage(state, compact = false) {
  const total = count(state) || 16;
  const responding = (state.positions || []).filter(Number.isFinite).length;
  const badgeText = responding ? `${responding}/${total} LIVE` : ready(state) ? 'ONLINE' : 'OFFLINE';
  const dotCls = state.demo ? 'demo' : ready(state) ? 'online' : '';

  return `<section class="ov-card ov-joint-card ${compact ? 'compact-stage' : ''}" aria-label="Robot Joint Status">
    <div class="ov-card-head ov-joint-head">
      <h2>Robot Joint Status</h2>
      <div class="ov-stage-tools">
        <span class="ov-stage-badge mono"><span class="status-dot ${dotCls}"></span>${esc(badgeText)}</span>
        <button class="button small" type="button" data-op="refresh" aria-label="Refresh servo positions" title="Refresh servo positions">${icon('refresh')}</button>
      </div>
    </div>
    <div class="ov-schematic-wrap ov-photo-wrap">
      <svg class="tp-schematic" viewBox="0 0 ${BOX.width} ${BOX.height}" role="img" aria-label="TonyPi robot photo with servo tick positions for ID 01 to 16">
        <defs>
          <clipPath id="tp-photo-clip"><rect x="${n(IMAGE_LEFT)}" y="${IMAGE_TOP}" width="${n(IMAGE_WIDTH)}" height="${IMAGE_HEIGHT}" rx="14"/></clipPath>
        </defs>
        <image class="tp-photo" href="/imag/robot_front.jpg" x="${n(IMAGE_LEFT)}" y="${IMAGE_TOP}" width="${n(IMAGE_WIDTH)}" height="${IMAGE_HEIGHT}" preserveAspectRatio="xMidYMid meet" clip-path="url(#tp-photo-clip)"/>
        ${LEFT_IDS.map((id, i) => jointCallout(state, id, 'left', i, total)).join('')}
        ${RIGHT_IDS.map((id, i) => jointCallout(state, id, 'right', i, total)).join('')}
      </svg>
    </div>
  </section>`;
}
