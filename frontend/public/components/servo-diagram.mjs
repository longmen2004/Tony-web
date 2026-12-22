// Status page: robot photo in the middle, compact servo cards down both sides, and a
// dotted line from each card to a joint on the photo. Read-only; nothing here moves.
//
// Drawn as one SVG (positions are SVG attributes): the page's Content-Security-Policy
// blocks inline style="" attributes, and SVG scales the photo, lines and cards together.
//
// Verified physical mapping. The source photo faces the camera, so the robot's
// RIGHT side appears on the LEFT of this front-view diagram. The user's mapping
// reference was photographed from behind: IDs 1-8 are the robot's left side and
// IDs 9-16 are its right side.
import { esc, servoNames } from '../ui-core.mjs';
import { ID_STATES, idView } from '../controls/servo-status.mjs';

export const MAPPING_VERIFIED = true;

// Joint points on /imag/robot_front.jpg (832 x 1255 px, robot facing the camera,
// so the robot's RIGHT side is on the LEFT of the photo). Pixel coordinates.
const PHOTO = { width: 832, height: 1255 };
export const JOINTS = {
  16: [180, 350], 15: [176, 410], 14: [152, 520],  // right shoulder inner/outer, elbow
  8: [653, 350], 7: [658, 412], 6: [676, 525],     // left shoulder inner/outer, elbow
  13: [323, 563], 12: [335, 680], 11: [335, 840], 10: [335, 960], 9: [343, 1105], // right leg
  5: [506, 563], 4: [505, 680], 3: [510, 840], 2: [505, 960], 1: [515, 1105]      // left leg
};
// Cards top-to-bottom on each side (photo-left = robot's right).
const LEFT_IDS = [16, 15, 14, 13, 12, 11, 10, 9];
const RIGHT_IDS = [8, 7, 6, 5, 4, 3, 2, 1];

// Diagram coordinates: a 1000 x 760 box. The photo is centered, 720 units tall.
const BOX = { width: 1000, height: 760 };
const IMAGE_HEIGHT = 720, IMAGE_TOP = 20;
const SCALE = IMAGE_HEIGHT / PHOTO.height;
const IMAGE_WIDTH = PHOTO.width * SCALE;
const IMAGE_LEFT = (BOX.width - IMAGE_WIDTH) / 2;
const CARD = { width: 190, height: 60 };
const cardY = index => 62 + index * 90; // centers of the 8 cards per side

export function jointPoint(id) {
  const joint = JOINTS[id];
  return joint ? [IMAGE_LEFT + joint[0] * SCALE, IMAGE_TOP + joint[1] * SCALE] : null;
}

const pad = id => String(id).padStart(2, '0');
const n = value => value.toFixed(1);
const valueText = item => (item.state === 'ok' ? String(item.position) : '—');
// A thin 0–1000 position bar for the ID list (SVG, because the page's CSP blocks inline styles).
const positionBar = item => {
  const width = item.state === 'ok' && Number.isFinite(item.position) ? Math.max(0, Math.min(100, item.position / 10)) : 0;
  return `<svg class="servo-list-bar" viewBox="0 0 100 4" preserveAspectRatio="none" aria-hidden="true"><rect class="track" width="100" height="4" rx="2"/><rect class="fill" width="${width.toFixed(1)}" height="4" rx="2"/></svg>`;
};

function card(state, id, side, index, configured) {
  const item = idView(state.servoStatus, id, configured.has(id));
  const x = side === 'left' ? 0 : BOX.width - CARD.width, y = cardY(index) - CARD.height / 2;
  const label = ID_STATES[item.state] || item.state;
  const title = `ID ${id}: ${item.state === 'ok' ? `${item.position} (measured)` : label}${item.error && item.state !== 'ok' ? ` (${item.error})` : ''}. Joint: ${servoNames[id - 1] || 'unknown'} (verified rear-view ID map).`;
  // Servo Workspace: a configured card can be clicked to (de)select its ID.
  const selectable = state.servoWorkspaceUsable === true && configured.has(id);
  const selected = state.servoWorkspace?.selected?.includes(id) === true;
  const extra = `${selectable ? ' selectable' : ''}${selected ? ' selected' : ''}`;
  const op = selectable ? ` data-op="servo-ws-toggle" data-id="${id}"` : '';
  return `<g class="servo-card ${side} state-${esc(item.state)}${extra}" transform="translate(${n(x)} ${n(y)})"${op}><title>${esc(title)}</title>
    <rect class="servo-card-bg" width="${CARD.width}" height="${CARD.height}" rx="10"/>
    <rect class="servo-card-chip" x="8" y="12" width="62" height="36" rx="6"/>
    <text class="servo-card-id" x="39" y="35" text-anchor="middle">ID ${pad(id)}</text>
    <text class="servo-card-value" x="${CARD.width - 12}" y="31" text-anchor="end">${esc(valueText(item))}</text>
    <text class="servo-card-sub" x="${CARD.width - 12}" y="49" text-anchor="end">${esc(item.state === 'ok' ? 'pulse / ticks' : label)}</text>
  </g>`;
}

function lines(configured) {
  const out = [];
  [[LEFT_IDS, 'left'], [RIGHT_IDS, 'right']].forEach(([ids, side]) => ids.forEach((id, index) => {
    const [jx, jy] = jointPoint(id);
    const x = side === 'left' ? CARD.width : BOX.width - CARD.width;
    const y = cardY(index);
    const elbow = side === 'left' ? x + 24 : x - 24;
    const off = configured.has(id) ? '' : ' class="off"';
    out.push(`<polyline${off} points="${x},${y} ${elbow},${y} ${n(jx)},${n(jy)}"/><circle${off} cx="${n(jx)}" cy="${n(jy)}" r="5"/>`);
  }));
  return out.join('');
}

// Numbered joints on the photo itself (shown on narrow screens instead of the cards).
function badges(configured) {
  return Object.keys(JOINTS).map(Number).map(id => {
    const [x, y] = jointPoint(id);
    return `<g class="servo-badge${configured.has(id) ? '' : ' off'}"><circle cx="${n(x)}" cy="${n(y)}" r="13"/><text x="${n(x)}" y="${n(y + 5)}" text-anchor="middle">${id}</text></g>`;
  }).join('');
}

export function servoDiagram(state) {
  // Configured IDs 1..count. Without a robot the count is unknown: show all 16 joints.
  const count = state.servoStatus.ids.length || state.hardware?.servo_count || Object.keys(JOINTS).length;
  const configured = new Set(state.servoStatus.ids.length ? state.servoStatus.ids : Array.from({ length: count }, (_, i) => i + 1));
  return `<svg class="servo-diagram" viewBox="0 0 ${BOX.width} ${BOX.height}" role="img" aria-label="Robot photo with servo position cards using the verified physical ID mapping.">
    <defs><linearGradient id="servo-card-fill" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fbc86a"/><stop offset="1" stop-color="#f29b48"/></linearGradient></defs>
    <image class="servo-diagram-photo" href="/imag/robot_front.jpg" x="${n(IMAGE_LEFT)}" y="${IMAGE_TOP}" width="${n(IMAGE_WIDTH)}" height="${IMAGE_HEIGHT}" preserveAspectRatio="xMidYMid meet"/>
    <g class="servo-diagram-lines">${lines(configured)}</g>
    <g class="servo-badges">${badges(configured)}</g>
    ${LEFT_IDS.map((id, i) => card(state, id, 'left', i, configured)).join('')}
    ${RIGHT_IDS.map((id, i) => card(state, id, 'right', i, configured)).join('')}
  </svg>`;
}

// The accurate view: every configured bus ID, labelled by ID only.
export function servoList(state) {
  const view = state.servoStatus;
  const ids = view.ids.length ? view.ids : Array.from({ length: state.hardware?.servo_count || 0 }, (_, i) => i + 1);
  if (!ids.length) return '<p class="mode-hint">No configured servo IDs yet.</p>';
  return `<ol class="servo-list">${ids.map(id => {
    const item = idView(view, id, true);
    return `<li class="state-${esc(item.state)}"><span class="servo-list-id">ID ${pad(id)}</span><strong>${esc(valueText(item))}</strong>${positionBar(item)}<small>${esc(ID_STATES[item.state] || item.state)}${item.error && item.state !== 'ok' ? `: ${esc(item.error)}` : ''}</small></li>`;
  }).join('')}</ol>`;
}

const LIMB_OF_ID = id => (
  id >= 1 && id <= 5 ? 'Left leg'
    : id >= 6 && id <= 8 ? 'Left arm'
      : id >= 9 && id <= 13 ? 'Right leg'
        : id >= 14 && id <= 16 ? 'Right arm'
          : 'Extra'
);

// Compact ID-only reference map (photo + numbered 1..16 dots + limb labels, no tick values).
export function servoIdReferenceMap() {
  const dots = Object.entries(JOINTS).map(([id, [x, y]]) =>
    `<g class="diag-ref-dot"><circle cx="${x}" cy="${y}" r="26"/><text x="${x}" y="${y + 10}" text-anchor="middle">${id}</text></g>`
  ).join('');
  return `<div class="diag-ref-card" aria-label="TonyPi joint ID reference map">
    <svg class="diag-ref-svg" viewBox="0 0 ${PHOTO.width} ${PHOTO.height}" role="img" aria-label="TonyPi front view showing servo IDs 1 to 16">
      <defs><clipPath id="diag-ref-clip"><rect x="0" y="0" width="${PHOTO.width}" height="${PHOTO.height}" rx="28"/></clipPath></defs>
      <image href="/imag/robot_front.jpg" x="0" y="0" width="${PHOTO.width}" height="${PHOTO.height}" preserveAspectRatio="xMidYMid meet" clip-path="url(#diag-ref-clip)"/>
      <text class="diag-ref-limb" x="148" y="275" text-anchor="middle">Right arm</text>
      <text class="diag-ref-limb" x="684" y="275" text-anchor="middle">Left arm</text>
      <text class="diag-ref-limb" x="330" y="1195" text-anchor="middle">Right leg</text>
      <text class="diag-ref-limb" x="515" y="1195" text-anchor="middle">Left leg</text>
      ${dots}
    </svg>
  </div>`;
}

// Detailed read-only diagnostic table for Diagnostics -> Positions.
// Columns: ID | Joint | Current Tick | Min–Max | Deviation / Offset | Status
export function servoDiagnosticsTable(state) {
  const view = state.servoStatus;
  const count = view.ids.length || state.hardware?.servo_count || 16;
  const ids = view.ids.length ? view.ids : Array.from({ length: count }, (_, i) => i + 1);
  if (!ids.length) return '<p class="mode-hint">No configured servo IDs yet.</p>';
  const noDevBackend = state.hardware?.hardware?.bus?.backend === 'bus_servo_controller';

  const rows = ids.map(id => {
    const item = idView(view, id, true);
    const hw = state.hardware?.servos?.[id];
    const min = Number.isFinite(hw?.limit_min) ? hw.limit_min : 0;
    const max = Number.isFinite(hw?.limit_max) ? hw.limit_max : 1000;
    const ok = item.state === 'ok' && Number.isFinite(item.position);
    const outOfRange = ok && (item.position < min || item.position > max);
    const pct = ok ? Math.max(0, Math.min(1, (item.position - min) / Math.max(1, max - min))) : 0;
    const nearLimit = ok && !outOfRange && (pct <= 0.08 || pct >= 0.92);
    const rawDev = Number.isFinite(item.deviation) ? item.deviation
      : Number.isFinite(hw?.deviation) ? hw.deviation
        : Number.isFinite(hw?.offset) ? hw.offset
          : null;
    const devText = rawDev !== null ? `${rawDev > 0 ? '+' : ''}${rawDev}` : '—';
    const devSub = rawDev === null && noDevBackend ? 'N/A on board' : '';
    const stateLabel = ID_STATES[item.state] || item.state;
    const stateDetail = item.error && item.state !== 'ok' ? item.error : '';
    const jointName = servoNames[id - 1] || `Bus servo ${id}`;
    const tickCls = outOfRange ? 'tone-slow' : nearLimit ? 'tone-warn' : ok ? '' : 'ov-muted';

    return `<tr class="diag-row state-${esc(item.state)}${outOfRange ? ' out-of-range' : ''}">
      <td class="ov-num diag-col-id"><strong>ID ${pad(id)}</strong></td>
      <td class="diag-col-joint">
        <span class="diag-joint-name">${esc(jointName)}</span>
        <span class="diag-limb-tag">${esc(LIMB_OF_ID(id))}</span>
      </td>
      <td class="diag-col-tick">
        <div class="diag-tick-cell">
          <strong class="ov-num ${tickCls}">${esc(valueText(item))}</strong>
          ${positionBar(item)}
        </div>
      </td>
      <td class="ov-num diag-col-range">${min}–${max}</td>
      <td class="ov-num diag-col-dev">
        <span>${esc(devText)}</span>
        ${devSub ? `<small class="ov-muted">${esc(devSub)}</small>` : ''}
      </td>
      <td class="diag-col-status">
        <span class="diag-status-pill state-${esc(item.state)}">${esc(stateLabel)}</span>
        ${stateDetail ? `<small class="diag-status-err">${esc(stateDetail)}</small>` : ''}
      </td>
    </tr>`;
  }).join('');

  return `<div class="diag-table-wrap">
    <table class="diag-table" aria-label="Detailed servo diagnostic positions">
      <thead>
        <tr>
          <th>ID</th>
          <th>Joint</th>
          <th>Current Tick</th>
          <th>Min–Max</th>
          <th>Deviation / Offset</th>
          <th>Status</th>
        </tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>
  </div>`;
}
