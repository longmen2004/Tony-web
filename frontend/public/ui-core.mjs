export const pages = [
  { id: 'overview', path: '/', title: 'Overview', eyebrow: 'YOUR ROBOT WORKSPACE', icon: 'grid' },
  { id: 'control', path: '/control', title: 'Robot control', eyebrow: 'MAKE YOUR NEXT MOVE', icon: 'move' },
  { id: 'actions', path: '/actions', title: 'Actions & dance', eyebrow: 'A LITTLE MOVEMENT. A LOT OF POSSIBILITY.', icon: 'play' },
  { id: 'vision', path: '/vision', title: 'Camera & vision', eyebrow: 'SEE FROM A DIFFERENT PERSPECTIVE', icon: 'camera' },
  { id: 'status', path: '/status', title: 'Servo status', eyebrow: 'EVERY JOINT, ACCOUNTED FOR', icon: 'servo' },
  { id: 'settings', path: '/settings', title: 'Settings', eyebrow: 'MAKE IT YOUR OWN', icon: 'sliders' }
];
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
  target: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3"/><path d="M12 1v4m0 14v4M1 12h4m14 0h4"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6m0-10v1"/>',
  shield: '<path d="m12 3 8 3v6c0 5-8 9-8 9s-8-4-8-9V6Z"/><path d="m8 12 3 3 5-6"/>',
  network: '<circle cx="12" cy="5" r="3"/><circle cx="5" cy="19" r="3"/><circle cx="19" cy="19" r="3"/><path d="M12 8v5m-7 3v-3h14v3"/>',
  eye: '<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>',
  download: '<path d="M12 3v12m-5-5 5 5 5-5M4 17v4h16v-4"/>',
  pause: '<path d="M8 5v14M16 5v14"/>',
  volume: '<path d="M3 9v6h4l5 4V5L7 9Zm13-2a7 7 0 0 1 0 10m3-13a11 11 0 0 1 0 16"/>'
};
export function icon(name, className = '') { return `<svg class="icon ${className}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name] || paths.chip}</svg>`; }
export function esc(value) { return String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
export function format(value, digits = 2, fallback = '—') { return typeof value === 'number' && Number.isFinite(value) ? value.toFixed(digits) : fallback; }
// Settings has tabs. Each tab has its own address, so it can be bookmarked.
export const settingsTabs = [
  { id: 'general', path: '/settings', title: 'Settings', label: 'General' },
  { id: 'imu', path: '/settings/imu-calibration', title: 'IMU Calibration', label: 'IMU Calibration' }
];
// Status has tabs too: positions, isolated single-servo ID setup and the configured count.
export const statusTabs = [
  { id: 'positions', path: '/status', title: 'Servo status', label: 'Positions' },
  { id: 'set-id', path: '/status/set-id', title: 'Set servo ID', label: 'Set ID' },
  { id: 'servo-count', path: '/status/servo-count', title: 'Servo count', label: 'Servo count' }
];
// Actions & dance has two tabs: the movement library and Pose Designer.
export const actionsTabs = [
  { id: 'library', path: '/actions', title: 'Actions & dance', label: 'Library' },
  { id: 'pose-designer', path: '/actions/pose-designer', title: 'Pose Designer', label: 'Pose Designer' }
];
// Old addresses that still work. /sensors was the old Sensors page, now Settings → IMU Calibration.
const legacyPaths = {
  '/index.html': { page: 'overview' }, '/robots.html': { page: 'overview' },
  '/motion.html': { page: 'actions' }, '/controls.html': { page: 'control' },
  '/sensors': { page: 'settings', tab: 'imu' }
};
// Browser address -> { page, tab }. Unknown addresses open Overview.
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
  return { page: 'overview', tab: null };
}
// The current address for a page (and Settings tab).
export function pathFor(page, tab) {
  if (page === 'settings') return (settingsTabs.find(t => t.id === tab) || settingsTabs[0]).path;
  if (page === 'status') return (statusTabs.find(t => t.id === tab) || statusTabs[0]).path;
  if (page === 'actions') return (actionsTabs.find(t => t.id === tab) || actionsTabs[0]).path;
  return pages.find(p => p.id === page)?.path || '/';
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
  { id: 'stand', name: 'Stand at ease', action: 'stand_slow', library: 'ActionGroups', type: 'Posture', icon: 'servo', description: 'Settle into the standing pose.' },
  { id: 'step', name: 'A small step', action: 'go_forward_one_small_step', library: 'ActionGroups', type: 'Movement', icon: 'move', description: 'One short step forward, then stand.' },
  { id: 'wave', name: 'Say hello', action: 'wave', library: 'ActionGroups', type: 'Gesture', icon: 'activity', description: 'A friendly wave from your robot.' },
  { id: 'bow', name: 'Take a bow', action: 'bow', library: 'ActionGroups', type: 'Gesture', icon: 'imu', description: 'A little acknowledgement.' },
  { id: 'turn', name: 'Change direction', action: 'turn_left_small_step', library: 'ActionGroups', type: 'Movement', icon: 'target', description: 'A small turn to the left.' },
  { id: 'dance', name: 'Find the rhythm', action: 'dance1', library: 'ActionGroups', type: 'Dance', icon: 'volume', description: 'Play the first built-in dance routine.' }
];
export const behaviorModes = [{ id: 1, name: 'Remote control' }, { id: 2, name: 'Ball tracking' }, { id: 4, name: 'Line following' }, { id: 5, name: 'Color tracking' }, { id: 6, name: 'Face detection' }, { id: 7, name: 'AprilTag detection' }];
export class ApiError extends Error { constructor(message, code, details) { super(message); this.code = code; this.details = details; } }
export async function requestApi(path, { timeout = 20000, ...options } = {}) { const response = await fetch(path, { ...options, signal: AbortSignal.timeout(timeout), headers: { ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...options.headers } }); const data = await response.json(); if (!response.ok) throw new ApiError(data.error?.message || 'The gateway could not complete this request.', data.error?.code, data.error?.details); return data; }
