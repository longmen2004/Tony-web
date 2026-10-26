// Status page: robot photo in the middle, compact servo cards down both sides, and a
// dotted line from each card to a joint on the photo. Read-only; nothing here moves.
//
// Drawn as one SVG (positions are SVG attributes): the page's Content-Security-Policy
// blocks inline style="" attributes, and SVG scales the photo, lines and cards together.
//
// IMPORTANT: which bus ID sits at which joint is NOT verified for this robot.
// The placement reuses the website's existing illustrative order (ui-core servoNames:
// IDs 1-6 arms, 7-16 legs, robot's right side first). The page says so, and the
// list below the diagram (labelled only by bus ID) is the accurate view.
import { esc, servoNames } from '../ui-core.mjs';
import { ID_STATES, idView } from '../controls/servo-status.mjs';

export const MAPPING_VERIFIED = false;

// Joint points on /imag/robot_front.jpg (832 x 1255 px, robot facing the camera,
// so the robot's RIGHT side is on the LEFT of the photo). Pixel coordinates.
const PHOTO = { width: 832, height: 1255 };
export const JOINTS = {
  1: [180, 350], 2: [176, 410], 3: [152, 520],     // right shoulder, upper arm, elbow
  4: [653, 350], 5: [658, 412], 6: [676, 525],     // left shoulder, upper arm, elbow
  7: [323, 563], 8: [335, 680], 9: [335, 840], 10: [335, 960], 11: [343, 1105],   // right leg
  12: [506, 563], 13: [505, 680], 14: [510, 840], 15: [505, 960], 16: [515, 1105] // left leg
};
// Cards top-to-bottom on each side (photo-left = robot's right).
const LEFT_IDS = [1, 2, 3, 7, 8, 9, 10, 11];
const RIGHT_IDS = [4, 5, 6, 12, 13, 14, 15, 16];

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

function card(state, id, side, index, configured) {
  const item = idView(state.servoStatus, id, configured.has(id));
  const x = side === 'left' ? 0 : BOX.width - CARD.width, y = cardY(index) - CARD.height / 2;
  const label = ID_STATES[item.state] || item.state;
  const title = `ID ${id}: ${item.state === 'ok' ? `${item.position} (measured)` : label}${item.error && item.state !== 'ok' ? ` (${item.error})` : ''}. Illustrative joint: ${servoNames[id - 1] || 'unknown'} (unverified).`;
  return `<g class="servo-card ${side} state-${esc(item.state)}" transform="translate(${n(x)} ${n(y)})"><title>${esc(title)}</title>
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
  return `<svg class="servo-diagram" viewBox="0 0 ${BOX.width} ${BOX.height}" role="img" aria-label="Robot photo with servo position cards. Joint placement is illustrative and not verified.">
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
    return `<li class="state-${esc(item.state)}"><span class="servo-list-id">ID ${pad(id)}</span><strong>${esc(valueText(item))}</strong><small>${esc(ID_STATES[item.state] || item.state)}${item.error && item.state !== 'ok' ? `: ${esc(item.error)}` : ''}</small></li>`;
  }).join('')}</ol>`;
}
