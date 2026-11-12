// Settings → Camera: choose USB or CSI, save it, and close a preview that blocks saving.
// No HTML here (see components/camera-settings.mjs); app.js wires clicks and requests.
//
// Pi facts (pi_pc_movement/RPCServer.py; supervisor checked them live on 2026-10-27):
//   GetCameraConfig   → { camera: { backend, usb_device | csi_index, width, height, fps } }
//   GetCameraStatus   → { preview_active, camera_open, frame_available, running_func,
//                         active_camera, frame_size, last_error }
//   SetCameraConfig   refused unless no function runs (running_func 0) and the camera is
//                     closed. The saved source is used the NEXT time the camera opens, so
//                     active_camera may still show the previous source. That is not a failure.
//   StopCameraPreview may answer camera_kept_open_by_other_owner: true — still open.
//
// The website never stops a running mode or restarts the robot program to change cameras.

export const SOURCES = [
  { id: 'usb', label: 'USB camera' },
  { id: 'csi', label: 'CSI ribbon camera' }
];
const DEFAULTS = { backend: 'usb', width: 640, height: 480, fps: 30 };
const FIELDS = ['backend', 'width', 'height', 'fps'];

// Everything Settings knows about the camera, kept in state.camera.
//   config  saved settings read from the robot (GetCameraConfig)
//   status  live camera state (GetCameraStatus)
//   draft   the user's unsaved choices. Kept until saved or discarded, so a re-render
//           (telemetry, board panel, another request) never resets the form.
//   note    result of the last save / close: { text, tone }
//   source, etag, robotId  where `config` was read ('v1'|'v2'), its V2 ETag and robot
//           (Phase 4 step 5: a save goes through V2 only when the shown config did).
export function freshCamera() {
  return { config: null, status: null, draft: null, epoch: null, loading: false, error: '', note: null, source: null, etag: null, robotId: null };
}

// GetCameraConfig answers { camera: {...} }.
export function cameraFromReply(reply) {
  const camera = reply?.camera;
  return camera && typeof camera === 'object' && !Array.isArray(camera) ? camera : null;
}

// Saved settings: the robot's own answer first, then the hardware profile read at connect.
export function savedCamera(state) {
  return state.camera?.config || state.hardware?.hardware?.camera || null;
}

// The saved values in form shape (defaults fill missing fields).
function savedValues(state) {
  const saved = savedCamera(state) || {};
  const values = { ...DEFAULTS };
  for (const key of FIELDS) if (saved[key] !== undefined && saved[key] !== null) values[key] = saved[key];
  if (values.backend !== 'csi') values.backend = 'usb';
  return values;
}

// What the form shows: saved values with the unsaved draft on top.
export function formValues(state) {
  return { ...savedValues(state), ...(state.camera?.draft || {}) };
}

// Record one field the user changed. Numbers stay numbers (NaN when empty).
export function updateDraft(view, field, raw) {
  if (!FIELDS.includes(field)) return view;
  const value = field === 'backend' ? (raw === 'csi' ? 'csi' : 'usb') : raw === '' ? NaN : Number(raw);
  return { ...view, draft: { ...(view.draft || {}), [field]: value }, note: null };
}

// Fields whose draft value differs from the saved value.
export function changedFields(state) {
  const saved = savedValues(state), draft = state.camera?.draft || {};
  return FIELDS.filter(key => key in draft && !Object.is(draft[key], saved[key]));
}
export const isDirty = state => changedFields(state).length > 0;

// Same limits as the gateway (backend/src/domain/validateCommand.cjs). '' = valid.
export function checkValues(values) {
  if (!['usb', 'csi'].includes(values.backend)) return 'Choose USB camera or CSI ribbon camera.';
  for (const key of ['width', 'height']) {
    const n = values[key];
    if (!Number.isInteger(n) || n < 16 || n > 8192 || n % 2 !== 0) return `${key === 'width' ? 'Width' : 'Height'} must be an even whole number from 16 to 8192.`;
  }
  if (!Number.isFinite(values.fps) || values.fps <= 0 || values.fps > 120) return 'Frames per second must be more than 0 and at most 120.';
  return '';
}

// The object sent with SetCameraConfig (the same shape the supervisor saved by hand).
export function settingsToSend(values) {
  return { backend: values.backend, width: values.width, height: values.height, fps: values.fps,
    [values.backend === 'usb' ? 'usb_device' : 'csi_index']: 'auto' };
}

// True when the robot's saved config holds what was asked for.
export function matchesSaved(settings, config) {
  return !!config && FIELDS.every(key => config[key] === settings[key]);
}

// Why saving cannot work right now, or '' when it may be tried. Uses only facts the
// page knows; when the status could not be read, the robot still checks for itself.
export function saveBlocker(state) {
  const status = state.camera?.status;
  if (state.modeOwned || state.controlRunning) return 'A robot mode is running from this page. Stop it on the Control page first — Settings never stops it for you.';
  if (Number.isInteger(status?.running_func) && status.running_func !== 0) return `The robot reports a running function (${status.running_func}). Stop it on the Control page first — Settings never stops it for you.`;
  if (state.preview || status?.preview_active) return 'The camera preview is open. Close the preview here, then save.';
  if (status?.camera_open) return 'The robot reports the camera is still open by another owner (for example a vision mode). Stop that first, then press Refresh.';
  return '';
}

// Can "Close camera preview" help? Only when a preview is open (this tab's or the
// robot's). A camera held open by a running mode is not closed by it.
export const canClosePreview = state => !!(state.preview || state.camera?.status?.preview_active);

// A certain refusal: the robot answered "no" with a reason and did not time out.
function certainRefusal(error) {
  const reason = error?.details?.reason || '';
  return error?.code === 'ROBOT_REJECTED' && !/timed out/i.test(reason);
}
// The robot's own reason when it gave one, otherwise the gateway's message.
export function refusalText(error) {
  const reason = error?.details?.reason;
  return reason && reason !== 'Robot reported failure' ? reason : error?.message || 'The request could not be completed.';
}

// Read saved config and live status together. A failed half is left undefined
// (the caller keeps its last value) and its reason is returned as `error`.
// readConfig (optional, Phase 4 step 5): reads the saved config another way (the
// V2 bridge) and answers { camera, source, etag }. The live status is always V1.
export async function readCamera(command, { readConfig } = {}) {
  const configRead = readConfig ? readConfig() : command('GetCameraConfig').then(reply => ({ camera: cameraFromReply(reply), source: 'v1', etag: null }));
  const [config, status] = await Promise.allSettled([configRead, command('GetCameraStatus')]);
  const read = config.status === 'fulfilled' && config.value?.camera ? config.value : null;
  return {
    config: read ? read.camera : undefined,
    source: read ? read.source : undefined,
    etag: read ? read.etag ?? null : undefined,
    status: status.status === 'fulfilled' && status.value && typeof status.value === 'object' ? status.value : undefined,
    error: [config, status].filter(r => r.status === 'rejected').map(r => refusalText(r.reason))[0] || ''
  };
}

// Save, then confirm by reading the saved config back. A lost answer is never sent
// again: the readback alone decides whether the save happened.
// Returns { config, recovered, unverified } or throws an Error with a readable message.
export async function saveCamera(command, settings) {
  let sendError = null;
  try { await command('SetCameraConfig', [settings]); }
  catch (error) { sendError = error; }
  if (sendError && certainRefusal(sendError)) {
    throw Object.assign(new Error(`The robot refused the camera change: ${refusalText(sendError)}`), { code: 'CAMERA_SAVE_REFUSED' });
  }
  let config = null, readFailed = false;
  try { config = cameraFromReply(await command('GetCameraConfig')); } catch { readFailed = true; }
  if (sendError) {
    // Unknown outcome (gateway timeout, lost connection, camera request timed out on the Pi).
    if (matchesSaved(settings, config)) return { config, recovered: true, unverified: false };
    if (readFailed || !config) throw Object.assign(new Error('The robot did not confirm the save and the saved settings could not be read back. Nothing was resent. Press Refresh before trying again.'), { code: 'CAMERA_SAVE_UNKNOWN' });
    throw Object.assign(new Error(`The robot did not confirm the save; it still reports ${describeCamera(config)}. Nothing was resent.`), { code: 'CAMERA_SAVE_NOT_APPLIED', config });
  }
  if (readFailed || !config) return { config: null, recovered: false, unverified: true };
  if (!matchesSaved(settings, config)) throw Object.assign(new Error(`The robot answered, but its saved settings are ${describeCamera(config)}.`), { code: 'CAMERA_SAVE_MISMATCH', config });
  return { config, recovered: false, unverified: false };
}

// Close the preview. Never reports "closed" when the robot says the camera stays open.
export async function closePreview(command) {
  const reply = await command('StopCameraPreview');
  let status;
  try { status = await command('GetCameraStatus'); } catch { status = undefined; }
  const keptOpen = reply?.camera_kept_open_by_other_owner === true || status?.camera_open === true;
  return { keptOpen, status };
}

export function describeCamera(camera) {
  if (!camera) return '—';
  const name = camera.backend === 'csi' ? 'CSI ribbon camera' : camera.backend === 'usb' ? 'USB camera' : String(camera.backend || '?');
  return `${name} · ${camera.width || '—'} × ${camera.height || '—'} · ${camera.fps || '—'} fps`;
}

// This tab still thinks its preview is open, but the robot reports no preview and a
// closed camera (the stream failed, another tab stopped it, or the program restarted).
export function previewIsStale(preview, status) {
  return !!preview && !!status && status.preview_active === false && status.camera_open === false;
}
