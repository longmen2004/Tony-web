export const pages = [
  { id: 'control', path: '/control', title: 'Control', eyebrow: 'OPERATE', icon: 'gamepad' },
  { id: 'actions', path: '/actions', title: 'Actions', eyebrow: 'OPERATE', icon: 'play' },
  { id: 'vision', path: '/vision', title: 'Vision', eyebrow: 'OPERATE', icon: 'eye' },
  { id: 'status', path: '/status', title: 'Diagnostics', eyebrow: 'MAINTAIN', icon: 'activity' },
  { id: 'settings', path: '/settings', title: 'Settings', eyebrow: 'MAINTAIN', icon: 'sliders' }
];
// Sidebar navigation: ROBOT (Control, Actions, Vision), SYSTEM (Connection, Camera), ADVANCED (Board & Servos, Calibration).
export const navGroups = [
  { label: 'ROBOT', items: [
    { page: 'control', label: 'Control', icon: 'gamepad' },
    { page: 'actions', label: 'Actions', icon: 'play' },
    { page: 'vision', label: 'Vision', icon: 'eye' }
  ] },
  { label: 'SYSTEM', items: [
    { page: 'settings', tab: 'general', tabs: ['general'], label: 'Connection', icon: 'network' },
    { page: 'settings', tab: 'camera', tabs: ['camera'], label: 'Camera', icon: 'camera' }
  ] },
  { label: 'ADVANCED', items: [
    { page: 'settings', tab: 'board', tabs: ['board', 'servo-setup'], label: 'Board & Servos', icon: 'chip' },
    { page: 'settings', tab: 'imu', tabs: ['imu', 'joint-calibration', 'stand-pitch'], label: 'Calibration', icon: 'sliders' }
  ] }
];
const tabAttribute = { settings: 'data-settings-tab', status: 'data-status-tab', actions: 'data-actions-tab' };
// Sidebar HTML for the current { page, settingsTab, statusTab, actionsTab }.
export function navHtml(state) {
  const tabOf = page => page === 'settings' ? state.settingsTab || 'general' : page === 'status' ? state.statusTab || 'positions' : page === 'actions' ? state.actionsTab || 'library' : null;
  return navGroups.map(group => `<div class="nav-group"><span class="nav-group-label">${esc(group.label)}</span>${group.items.map(item => {
    const active = state.page === item.page && (item.tabs ? item.tabs.includes(tabOf(item.page)) : (!item.tab || item.tab === tabOf(item.page)));
    const tab = item.tab ? ` ${tabAttribute[item.page]}="${item.tab}"` : '';
    const current = item.sub ? active : active && !(navGroups.some(g => g.items.some(i => i.sub && i.page === item.page && i.tab === tabOf(item.page))));
    return `<a class="nav-link${item.sub ? ' sub' : ''}${current ? ' active' : active ? ' within' : ''}" href="${pathFor(item.page, item.tab)}" data-nav="${item.page}"${tab} ${current ? 'aria-current="page"' : ''}>${item.sub ? '<span class="nav-sub-mark" aria-hidden="true"></span>' : icon(item.icon)}<span>${esc(item.label)}</span>${item.meta ? `<span class="nav-meta">${esc(item.meta)}</span>` : ''}</a>`;
  }).join('')}</div>`).join('');
}
const paths = {
  grid: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
  move: '<path d="M12 3v18M3 12h18M9 6l3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3m12-6 3 3-3 3"/>',
  play: '<path d="m8 4 13 8-13 8Z"/>',
  camera: '<path d="M4 7h4l2-3h5l2 3h3a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1Z"/><circle cx="12" cy="13" r="4"/>',
  activity: '<path d="M2 12h5l3-8 4 16 3-8h5"/>',
  sliders: '<path d="M4 7h5m5 0h6M4 17h10m5 0h1M9 4v6m5 4v6"/><circle cx="11.5" cy="7" r="2.5"/><circle cx="16.5" cy="17" r="2.5"/>',
  arrow: '<path d="M5 12h14m-5-5 5 5-5 5"/>',
  refresh: '<path d="M20 7v5h-5M4 17v-5h5"/><path d="M6.1 7a7 7 0 0 1 11.6-1L20 9M4 15l2.3 3A7 7 0 0 0 18 17"/>',
  chip: '<rect x="6" y="6" width="12" height="12" rx="2"/><path d="M9 2v4m6-4v4M9 18v4m6-4v4M2 9h4m-4 6h4m12-6h4m-4 6h4"/>',
  servo: '<rect x="4" y="7" width="16" height="13" rx="2"/><path d="M8 7V3h8v4M8 12h8m-4 0v4"/>',
  imu: '<path d="m12 3 9 5v9l-9 5-9-5V8Z"/><path d="m3 8 9 5 9-5m-9 5v9"/>',
  bolt: '<path d="m13 2-9 12h7l-1 8 10-12h-7Z"/>',
  check: '<path d="m5 12 4 4L20 5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  save: '<path d="M4 3h14l3 3v15H3V3Zm3 0v7h10V3M7 21v-7h10v7"/>',
  folder: '<path d="M3 6a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/>',
  target: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3"/><path d="M12 1v4m0 14v4M1 12h4m14 0h4"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6m0-10v1"/>',
  shield: '<path d="m12 3 8 3v6c0 5-8 9-8 9s-8-4-8-9V6Z"/><path d="m8 12 3 3 5-6"/>',
  network: '<circle cx="12" cy="5" r="3"/><circle cx="5" cy="19" r="3"/><circle cx="19" cy="19" r="3"/><path d="M12 8v5m-7 3v-3h14v3"/>',
  eye: '<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>',
  download: '<path d="M12 3v12m-5-5 5 5 5-5M4 17v4h16v-4"/>',
  pause: '<path d="M8 5v14M16 5v14"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.9 4.9l1.4 1.4m11.4 11.4 1.4 1.4M2 12h2m16 0h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  moon: '<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5Z"/>',
  hand: '<path d="M8 13V5.5a1.5 1.5 0 0 1 3 0V12m0-7.5a1.5 1.5 0 0 1 3 0V12m0-6a1.5 1.5 0 0 1 3 0v7m-9 0a1.5 1.5 0 0 0-3 0v1a8 8 0 0 0 8 8h1a6 6 0 0 0 6-6v-3"/>',
  ball: '<circle cx="12" cy="12" r="9"/><path d="m12 7 4 3-1.5 5h-5L8 10Z"/><path d="M12 3v4m4 3 4.5-1.5M14.5 15l2.5 4M9.5 15 7 19M8 10 3.5 8.5"/>',
  route: '<circle cx="6" cy="19" r="2"/><circle cx="18" cy="5" r="2"/><path d="M8 19h8a3 3 0 0 0 0-6H8a3 3 0 0 1 0-6h8"/>',
  palette: '<path d="M12 3a9 9 0 1 0 0 18c1 0 1.5-.8 1.5-1.5 0-1.2-1-1.5-1-2.5s.7-1.5 1.7-1.5H17a4 4 0 0 0 4-4c0-4.7-4-8.5-9-8.5Z"/><circle cx="7.5" cy="11" r="1"/><circle cx="10" cy="7" r="1"/><circle cx="15" cy="7.5" r="1"/>',
  face: '<circle cx="12" cy="12" r="9"/><path d="M9 10h.01M15 10h.01M8.5 14.5a4.5 4.5 0 0 0 7 0"/>',
  qr: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><path d="M14 14h3v3h-3zM20 14v1M14 20h1M17 17h4v4h-4"/>',
  gamepad: '<path d="M6 8h12a4 4 0 0 1 4 4v1a4 4 0 0 1-7 2.6L14 14h-4l-1 1.6A4 4 0 0 1 2 13v-1a4 4 0 0 1 4-4Z"/><path d="M7 11v3M5.5 12.5h3M16 12h.01M18 11h.01"/>',
  power: '<path d="M12 3v8"/><path d="M6.3 6.3a8 8 0 1 0 11.4 0"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="2"/>',
  volume: '<path d="M3 9v6h4l5 4V5L7 9Zm13-2a7 7 0 0 1 0 10m3-13a11 11 0 0 1 0 16"/>'
};
export function icon(name, className = '') { return `<svg class="icon ${className}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name] || paths.chip}</svg>`; }
export function esc(value) { return String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
export function format(value, digits = 2, fallback = '—') { return typeof value === 'number' && Number.isFinite(value) ? value.toFixed(digits) : fallback; }
// Settings has tabs (General, Board connection, Camera, IMU Calibration, Joint Calibration, Servo Setup).
// Each tab has its own address, so it can be bookmarked.
export const settingsTabs = [
  { id: 'general', path: '/settings', title: 'Connection', label: 'Connection' },
  { id: 'board', path: '/settings/board-connection', title: 'Board connection', label: 'Board connection' },
  { id: 'camera', path: '/settings/camera', title: 'Camera', label: 'Camera' },
  { id: 'imu', path: '/settings/imu-calibration', title: 'IMU Calibration', label: 'IMU Calibration' },
  { id: 'joint-calibration', path: '/settings/joint-calibration', title: 'Joint Calibration', label: 'Joint Calibration' },
  { id: 'stand-pitch', path: '/settings/stand-pitch-calibration', title: 'Stand Pitch Calibration', label: 'Stand Pitch Calibration' },
  { id: 'servo-setup', path: '/settings/servo-setup', title: 'Servo Setup', label: 'Servo Setup' }
];
// Status (Diagnostics) has two focused tabs: Positions (detailed read-only table) and Joint Test.
export const statusTabs = [
  { id: 'positions', path: '/status', title: 'Servo status', label: 'Positions' },
  { id: 'joint-test', path: '/status/joint-test', title: 'Joint Test', label: 'Joint Test' }
];
// Actions & dance has two tabs: the movement library and Pose Designer.
export const actionsTabs = [
  { id: 'library', path: '/actions', title: 'Action library', label: 'Library' },
  { id: 'pose-designer', path: '/actions/pose-designer', title: 'Pose Designer', label: 'Pose Designer' }
];
// Old addresses that still work. /sensors -> IMU Calibration; /status/set-id -> Servo Setup; /status/servo-count -> Board connection.
const legacyPaths = {
  '/': { page: 'control' }, '/overview': { page: 'control' },
  '/index.html': { page: 'control' }, '/robots.html': { page: 'control' },
  '/motion.html': { page: 'actions' }, '/controls.html': { page: 'control' },
  '/sensors': { page: 'settings', tab: 'imu' },
  '/status/set-id': { page: 'settings', tab: 'servo-setup' },
  '/status/servo-count': { page: 'settings', tab: 'board' }
};
// Browser address -> { page, tab }. Unknown addresses open Control.
export function routeFromPath(pathname) {
  const path = pathname.length > 1 ? pathname.replace(/\/$/, '') : pathname;
  const tab = settingsTabs.find(t => t.path === path);
  if (tab) return { page: 'settings', tab: tab.id };
  const statusTab = statusTabs.find(t => t.path === path);
  if (statusTab) return { page: 'status', tab: statusTab.id };
  if (path === '/actions/pose-designer') return { page: 'actions', tab: 'pose-designer' };
  const page = pages.find(p => p.path === path);
  if (page) return { page: page.id, tab: page.id === 'settings' ? 'general' : null };
  const legacy = legacyPaths[path];
  if (legacy) return { page: legacy.page, tab: legacy.tab || (legacy.page === 'settings' ? 'general' : null) };
  return { page: 'control', tab: null };
}
// The current address for a page (and Settings tab).
export function pathFor(page, tab) {
  if (page === 'settings') return (settingsTabs.find(t => t.id === tab) || settingsTabs[0]).path;
  if (page === 'status') return (statusTabs.find(t => t.id === tab) || statusTabs[0]).path;
  if (page === 'actions') return (actionsTabs.find(t => t.id === tab) || actionsTabs[0]).path;
  return pages.find(p => p.id === page)?.path || '/control';
}
export function pageFromPath(pathname) { return routeFromPath(pathname).page; }
export function readArray(result) { return Array.isArray(result) ? result.flat(1) : []; }
export function servoTargets(positions, count) { return positions.slice(0, count).map((position, i) => [i + 1, position]); }
export function moveParams(targets, duration) { return [duration, targets.length, ...targets.flat()]; }
export function hasCommand(catalog, method, hardware) { const cmd = catalog.find(c => c.method === method); if (!cmd) return false; if (cmd.unsupportedBackends?.includes(hardware?.hardware?.bus?.backend)) return false; if (cmd.category === 'imu' && hardware && hardware.hardware?.imu?.backend !== 'mpu6050_i2c') return false; return true; }
export function capability(method, catalog, hardware) { if (!catalog.some(c => c.method === method)) return 'missing'; return hasCommand(catalog, method, hardware) ? 'available' : 'unsupported'; }
export function validRecord(record) {
  if (!record || typeof record.name !== 'string' || !record.name.trim() || record.name.length > 60) return false;
  if (record.kind === 'pose') return Number.isInteger(record.duration) && record.duration >= 100 && record.duration <= 30000 && Array.isArray(record.targets) && record.targets.length > 0 && record.targets.length <= 19 && new Set(record.targets.map(p => p?.[0])).size === record.targets.length && record.targets.every(p => Array.isArray(p) && p.length === 2 && Number.isInteger(p[0]) && p[0] >= 1 && p[0] <= 253 && Number.isInteger(p[1]) && p[1] >= 0 && p[1] <= 1000);
  return record.kind === 'action' && /^[A-Za-z0-9_-]+$/.test(record.action || '') && /^[A-Za-z0-9_-]+$/.test(record.library || '');
}
export function safeCameraUrl(value, robotIp) { try { const url = new URL(value); return ['http:', 'https:'].includes(url.protocol) && url.hostname === robotIp && !url.username && !url.password ? url.href : null; } catch { return null; } }
export function imuAxes(imu) { return { accel: imu?.corrected_robot_accel_g || imu?.raw_sensor_accel_g || [], gyro: imu?.corrected_robot_gyro_dps || imu?.raw_sensor_gyro_dps || [] }; }
// Verified from the physical robot viewed from behind: IDs 1-8 are its left
// side and IDs 9-16 are its right side. Keep this bus-ID order in sync with
// components/servo-diagram.mjs and the Pi Action Designer config.
export const servoNames = [
  'Left ankle roll', 'Left ankle pitch', 'Left knee', 'Left hip pitch', 'Left hip roll',
  'Left elbow', 'Left shoulder outer', 'Left shoulder inner',
  'Right ankle roll', 'Right ankle pitch', 'Right knee', 'Right hip pitch', 'Right hip roll',
  'Right elbow', 'Right shoulder outer', 'Right shoulder inner'
];
export const actionPresets = [
  // Core 6 presets (kept first with stable IDs for existing sequences/tests)
  { id: 'stand', name: 'Stand at ease', action: 'stand_slow', library: 'ActionGroups', type: 'Posture', icon: 'servo', description: 'Settle into the standing pose.' },
  { id: 'step', name: 'A small step', action: 'go_forward_one_small_step', library: 'ActionGroups', type: 'Movement', icon: 'move', description: 'One short step forward, then stand.' },
  { id: 'wave', name: 'Say hello', action: 'wave', library: 'ActionGroups', type: 'Gesture', icon: 'activity', description: 'A friendly wave from your robot.' },
  { id: 'bow', name: 'Take a bow', action: 'bow', library: 'ActionGroups', type: 'Gesture', icon: 'imu', description: 'A little acknowledgement.' },
  { id: 'turn', name: 'Change direction', action: 'turn_left_small_step', library: 'ActionGroups', type: 'Movement', icon: 'target', description: 'A small turn to the left.' },
  { id: 'dance', name: 'Find the rhythm', action: 'dance1', library: 'ActionGroups', type: 'Dance', icon: 'volume', description: 'Play the first built-in dance routine.' },
  // Essential Movement actions
  { id: 'go_forward', name: 'Walk forward', action: 'go_forward', library: 'ActionGroups', type: 'Movement', icon: 'move', description: 'Walk forward one full gait cycle.' },
  { id: 'back_one_step', name: 'Step backward', action: 'back_one_step', library: 'ActionGroups', type: 'Movement', icon: 'move', description: 'Take one step backward.' },
  { id: 'turn_right', name: 'Turn right', action: 'turn_right_small_step', library: 'ActionGroups', type: 'Movement', icon: 'target', description: 'A small turn to the right.' },
  { id: 'left_move', name: 'Sidestep left', action: 'left_move', library: 'ActionGroups', type: 'Movement', icon: 'move', description: 'Shift sideways to the left.' },
  { id: 'right_move', name: 'Sidestep right', action: 'right_move', library: 'ActionGroups', type: 'Movement', icon: 'move', description: 'Shift sideways to the right.' },
  { id: 'stepping', name: 'March in place', action: 'stepping', library: 'ActionGroups', type: 'Movement', icon: 'move', description: 'Step in place without moving forward.' },
  { id: 'left_kick', name: 'Left kick', action: 'left_kick', library: 'ActionGroups', type: 'Movement', icon: 'ball', description: 'Quick kick forward with the left leg (5 frames, 1,100 ms).' },
  { id: 'right_kick', name: 'Right kick', action: 'right_kick', library: 'ActionGroups', type: 'Movement', icon: 'ball', description: 'Quick kick forward with the right leg (5 frames, 1,100 ms).' },
  { id: 'left_shot', name: 'Left shot', action: 'left_shot', library: 'ActionGroups', type: 'Movement', icon: 'ball', description: 'Full kick with the left leg (12 frames, 6,400 ms).' },
  { id: 'right_shot', name: 'Right shot', action: 'right_shot', library: 'ActionGroups', type: 'Movement', icon: 'ball', description: 'Full kick with the right leg (12 frames, 6,400 ms).' },
  { id: 'left_shot_fast', name: 'Left shot (fast)', action: 'left_shot_fast', library: 'ActionGroups', type: 'Movement', icon: 'ball', description: 'Fast power kick with the left leg (10 frames, 3,900 ms).' },
  { id: 'right_shot_fast', name: 'Right shot (fast)', action: 'right_shot_fast', library: 'ActionGroups', type: 'Movement', icon: 'ball', description: 'Fast power kick with the right leg (10 frames, 3,900 ms).' },
  { id: 'hurdles', name: 'Cross hurdle', action: 'hurdles', library: 'ActionGroups', type: 'Movement', icon: 'move', description: 'Step over a low hurdle.' },
  { id: 'climb_stairs', name: 'Climb stairs', action: 'climb_stairs', library: 'ActionGroups', type: 'Movement', icon: 'move', description: 'Step up onto a stair.' },
  // Essential Posture & recovery actions
  { id: 'squat', name: 'Squat', action: 'squat', library: 'ActionGroups', type: 'Posture', icon: 'servo', description: 'Squat down and rise back up.' },
  { id: 'stand_up_front', name: 'Stand up (front)', action: 'stand_up_front', library: 'ActionGroups', type: 'Posture', icon: 'servo', description: 'Stand up from lying face down.' },
  { id: 'stand_up_back', name: 'Stand up (back)', action: 'stand_up_back', library: 'ActionGroups', type: 'Posture', icon: 'servo', description: 'Stand up from lying on its back.' },
  { id: 'move_up', name: 'Pick up box (move_up)', action: 'move_up', library: 'ActionGroups', type: 'Posture', icon: 'hand', description: 'Squat, grab box, lift overhead, and stand (9 frames, 8,100 ms).' },
  { id: 'put_down', name: 'Put down box (put_down)', action: 'put_down', library: 'ActionGroups', type: 'Posture', icon: 'hand', description: 'Squat with box, lower arms, release, and stand (9 frames, 7,100 ms).' },
  // Essential Gesture & performance actions
  { id: 'chest', name: 'Celebration', action: 'chest', library: 'ActionGroups', type: 'Gesture', icon: 'activity', description: 'Celebrate with a chest-beat gesture.' },
  { id: 'twist', name: 'Twist waist', action: 'twist', library: 'ActionGroups', type: 'Gesture', icon: 'activity', description: 'Warm-up waist twist motion.' },
  { id: 'wings_up', name: 'Spread arms', action: 'wings_up', library: 'ActionGroups', type: 'Gesture', icon: 'hand', description: 'Raise and spread both arms wide.' },
  { id: 'wing_chun', name: 'Wing Chun', action: 'wing_chun', library: 'ActionGroups', type: 'Gesture', icon: 'hand', description: 'Perform a Wing Chun martial arts routine.' },
  { id: 'left_uppercut', name: 'Left uppercut', action: 'left_uppercut', library: 'ActionGroups', type: 'Gesture', icon: 'hand', description: 'Throw a left uppercut punch.' },
  { id: 'right_uppercut', name: 'Right uppercut', action: 'right_uppercut', library: 'ActionGroups', type: 'Gesture', icon: 'hand', description: 'Throw a right uppercut punch.' },
  { id: 'sit_ups', name: 'Sit-ups', action: 'sit_ups', library: 'ActionGroups', type: 'Gesture', icon: 'activity', description: 'Perform a sit-up exercise.' },
  // Additional Dance routines
  { id: 'dance2', name: 'Dance 2', action: 'dance2', library: 'ActionGroups', type: 'Dance', icon: 'volume', description: 'Play the second built-in dance routine.' },
  { id: 'dance3', name: 'Dance 3', action: 'dance3', library: 'ActionGroups', type: 'Dance', icon: 'volume', description: 'Play the third built-in dance routine.' },
  { id: 'dance4', name: 'Dance 4', action: 'dance4', library: 'ActionGroups', type: 'Dance', icon: 'volume', description: 'Play the fourth built-in dance routine.' }
];
export const behaviorModes = [{ id: 1, name: 'Remote control' }, { id: 2, name: 'Ball tracking' }, { id: 4, name: 'Line following' }, { id: 5, name: 'Color tracking' }, { id: 6, name: 'Face detection' }, { id: 7, name: 'AprilTag detection' }];
export class ApiError extends Error { constructor(message, code, details) { super(message); this.code = code; this.details = details; } }
export async function requestApi(path, { timeout = 20000, ...options } = {}) { const response = await fetch(path, { ...options, signal: AbortSignal.timeout(timeout), headers: { ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...options.headers } }); const data = await response.json(); if (!response.ok) throw new ApiError(data.error?.message || 'The gateway could not complete this request.', data.error?.code, data.error?.details); return data; }
