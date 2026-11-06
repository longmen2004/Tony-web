// Settings → Camera: switching from a stale / failed CSI preview to USB.
// Everything is simulated (fake command functions and the demo robot). No request
// leaves the test process; nothing here touches a real robot.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createDemo } from '../public/demo.mjs';
import { renderers } from '../public/views.mjs';
import { freshCamera, updateDraft, formValues, isDirty, changedFields, checkValues, settingsToSend, saveBlocker, canClosePreview,
  readCamera, saveCamera, closePreview, previewIsStale, matchesSaved } from '../public/controls/camera-settings.mjs';
const require = createRequire(import.meta.url);
const definitions = require('../../backend/src/domain/commands/index.cjs');
const catalog = Object.entries(definitions).map(([method, details]) => ({ method, ...details }));

const CSI = { backend: 'csi', csi_index: 'auto', width: 640, height: 480, fps: 30 };
const USB = { backend: 'usb', usb_device: 'auto', width: 640, height: 480, fps: 30 };
const CLOSED = { preview_active: false, camera_open: false, frame_available: false, running_func: 0, active_camera: null, frame_size: null, last_error: null };

// A connected (non-demo) robot whose saved camera is CSI, as the supervisor found it.
function liveState(extra = {}) {
  const demo = createDemo();
  const hardware = structuredClone(demo.hardware); hardware.hardware.camera = { ...CSI };
  return { demo: false, robot: { id: 'R1', status: 'online', ip: '192.168.0.205' }, hardware, catalog, positions: [], imu: null, recovery: null,
    records: [], logs: [], history: [[], [], []], actionFilter: 'All', actionSearch: '', repeats: 1, catalogSearch: '', busy: false,
    page: 'settings', settingsTab: 'general', board: { data: null, error: '', draft: null, epoch: null },
    preview: false, modeOwned: false, controlRunning: false, camera: freshCamera(), ...extra };
}
const settingsHtml = state => renderers.settings(state);
const selected = html => html.match(/<option value="(\w+)" selected>/)?.[1];
const saveButton = html => html.match(/<button class="button primary" type="submit"[^>]*>/)[0];

// A fake robot: records every call; `replies` decides each answer.
function fakeRobot(replies) {
  const calls = [];
  const command = async (method, params = []) => {
    calls.push([method, structuredClone(params)]);
    const reply = replies[method];
    if (reply instanceof Error) throw reply;
    return typeof reply === 'function' ? reply(params) : structuredClone(reply);
  };
  return { command, calls, sent: method => calls.filter(c => c[0] === method) };
}
const timeout = () => Object.assign(new Error('The gateway timed out.'), { name: 'TimeoutError' });
const refused = reason => Object.assign(new Error('Robot rejected SetCameraConfig'), { code: 'ROBOT_REJECTED', details: { reason, outcomeUnknown: true } });

// ---------- Form draft ----------

test('regression: a chosen USB source survives any re-render until saved (it used to reset to the saved CSI)', () => {
  const state = liveState();
  assert.equal(selected(settingsHtml(state)), 'csi', 'starts with the saved source');
  state.camera = updateDraft(state.camera, 'backend', 'usb');
  // Telemetry, the board panel and every finished request re-render the whole page.
  for (let i = 0; i < 3; i++) assert.equal(selected(settingsHtml(state)), 'usb');
  const html = settingsHtml(state);
  assert.match(html, /Not saved yet\./);
  assert.match(html, /Unsaved change/);
  assert.match(html, /data-op="camera-discard"/);
  assert.deepEqual(changedFields(state), ['backend']);
  // Choosing the saved value again is not an unsaved change.
  state.camera = updateDraft(state.camera, 'backend', 'csi');
  assert.equal(isDirty(state), false);
  assert.doesNotMatch(settingsHtml(state), /Not saved yet/);
});

test('number fields keep their draft too, and invalid values are explained before sending', () => {
  const state = liveState();
  state.camera = updateDraft(state.camera, 'width', '641');
  assert.match(settingsHtml(state), /id="camera-width"[^>]*value="641"/);
  assert.match(checkValues(formValues(state)), /Width must be an even whole number/);
  state.camera = updateDraft(state.camera, 'fps', '');
  state.camera = updateDraft(state.camera, 'width', '1280');
  assert.match(checkValues(formValues(state)), /Frames per second/);
  assert.equal(checkValues({ ...USB }), '');
});

test('the saved config read from the robot wins over the hardware profile cached at connect', () => {
  const state = liveState({ camera: { ...freshCamera(), config: { ...USB } } }); // supervisor already saved USB
  const html = settingsHtml(state);
  assert.equal(selected(html), 'usb');
  assert.match(html, /USB camera · 640 × 480 · 30 fps/);
  assert.match(html, /Read from the robot/);
  const cached = settingsHtml(liveState());
  assert.match(cached, /From the hardware profile read at connect — press Refresh/);
});

test('the sent object is the one the supervisor verified on the Pi', () => {
  const state = liveState();
  state.camera = updateDraft(state.camera, 'backend', 'usb');
  assert.deepEqual(settingsToSend(formValues(state)), USB);
  assert.deepEqual(settingsToSend({ ...CSI }), CSI);
});

// ---------- Preview / mode ownership ----------

test('regression: a preview left open by the Control page can be closed from Settings (there was no way before)', () => {
  // Control auto-starts the preview; navigating to Settings keeps state.preview = true.
  const state = liveState({ preview: true, camera: { ...freshCamera(), draft: { backend: 'usb' } } });
  const html = settingsHtml(state);
  assert.match(saveButton(html), /disabled/);
  assert.match(html, /The camera preview is open\. Close the preview here, then save\./);
  assert.match(html, /<button class="button" type="button" data-op="camera-close-preview" >Close camera preview<\/button>/);
  // Once closed (and the robot confirms a closed camera) the draft is still USB and Save works.
  const after = { ...state, preview: false, camera: { ...state.camera, status: { ...CLOSED } } };
  const next = settingsHtml(after);
  assert.equal(selected(next), 'usb');
  assert.doesNotMatch(saveButton(next), /disabled/);
  assert.doesNotMatch(next, /camera-close-preview/);
});

test('a preview the robot still reports (another tab, or before a page reload) also blocks and can be closed', () => {
  const state = liveState({ camera: { ...freshCamera(), status: { ...CLOSED, preview_active: true, camera_open: true, active_camera: { backend: 'csi' } } } });
  assert.equal(canClosePreview(state), true);
  assert.match(saveBlocker(state), /preview is open/);
});

test('a running mode blocks saving with a clear reason; Settings offers no way to stop it', () => {
  for (const extra of [{ modeOwned: true }, { controlRunning: true }, { camera: { ...freshCamera(), status: { ...CLOSED, running_func: 5, camera_open: true } } }]) {
    const state = liveState(extra);
    const html = settingsHtml(state);
    assert.match(saveBlocker(state), /Stop it on the Control page first — Settings never stops it for you/);
    assert.match(saveButton(html), /disabled/);
    assert.doesNotMatch(html, /data-op="(stop|mode-stop|stop-behavior|confirm-restart)"/);
  }
  // Camera open by another owner without a preview: Close preview would not help.
  const owner = liveState({ camera: { ...freshCamera(), status: { ...CLOSED, camera_open: true } } });
  assert.match(saveBlocker(owner), /still open by another owner/);
  assert.equal(canClosePreview(owner), false);
});

test('a stale preview flag is cleared only when the robot reports no preview and a closed camera', () => {
  assert.equal(previewIsStale(true, CLOSED), true);
  assert.equal(previewIsStale(true, { ...CLOSED, camera_open: true }), false);
  assert.equal(previewIsStale(true, { ...CLOSED, preview_active: true }), false);
  assert.equal(previewIsStale(true, undefined), false, 'unread status changes nothing');
  assert.equal(previewIsStale(false, CLOSED), false);
});

test('saved USB while the open camera is still CSI is shown as "used next time", not as a failed save', () => {
  const state = liveState({ camera: { ...freshCamera(), config: { ...USB }, status: { ...CLOSED, preview_active: true, camera_open: true, frame_available: true, active_camera: { backend: 'csi' }, frame_size: [640, 480] } } });
  const html = settingsHtml(state);
  assert.match(html, /Preview open · CSI ribbon camera · 640 × 480/);
  assert.match(html, /The saved USB camera is used the next time the camera opens\./);
  assert.doesNotMatch(html, /role="alert"/);
});

test('robot camera errors are shown escaped', () => {
  const state = liveState({ camera: { ...freshCamera(), status: { ...CLOSED, last_error: '<img src=x onerror=alert(1)>' } } });
  const html = settingsHtml(state);
  assert.ok(!html.includes('<img src=x'));
  assert.match(html, /Last camera error: &lt;img/);
});

// ---------- Save / readback ----------

test('save sends SetCameraConfig once and confirms it by reading the saved config back', async () => {
  const robot = fakeRobot({ SetCameraConfig: { camera: USB }, GetCameraConfig: { camera: USB } });
  const result = await saveCamera(robot.command, USB);
  assert.deepEqual(robot.calls, [['SetCameraConfig', [USB]], ['GetCameraConfig', []]]);
  assert.deepEqual(result, { config: USB, recovered: false, unverified: false });
});

test('lost save answer + readback shows USB: reported as saved, never resent', async () => {
  const robot = fakeRobot({ SetCameraConfig: timeout(), GetCameraConfig: { camera: USB } });
  const result = await saveCamera(robot.command, USB);
  assert.equal(result.recovered, true);
  assert.equal(robot.sent('SetCameraConfig').length, 1);
});

test('lost save answer + readback still CSI: a clear "not applied" error, never resent', async () => {
  const robot = fakeRobot({ SetCameraConfig: timeout(), GetCameraConfig: { camera: CSI } });
  await assert.rejects(saveCamera(robot.command, USB), error => error.code === 'CAMERA_SAVE_NOT_APPLIED' && /still reports CSI ribbon camera/.test(error.message) && /Nothing was resent/.test(error.message));
  assert.equal(robot.sent('SetCameraConfig').length, 1);
});

test('lost save answer + readback fails too: unknown, asks for Refresh, never resent', async () => {
  const robot = fakeRobot({ SetCameraConfig: timeout(), GetCameraConfig: timeout() });
  await assert.rejects(saveCamera(robot.command, USB), error => error.code === 'CAMERA_SAVE_UNKNOWN' && /Press Refresh/.test(error.message));
  assert.equal(robot.sent('SetCameraConfig').length, 1);
});

test('the Pi\'s own refusal reason is shown (the gateway marks it outcomeUnknown, which used to hide it)', async () => {
  const robot = fakeRobot({ SetCameraConfig: refused('camera must be closed before changing configuration'), GetCameraConfig: { camera: CSI } });
  await assert.rejects(saveCamera(robot.command, USB), error => error.code === 'CAMERA_SAVE_REFUSED' && /camera must be closed/.test(error.message));
  assert.deepEqual(robot.calls.map(c => c[0]), ['SetCameraConfig']);
});

test('a Pi-side "Camera request timed out" is uncertain: checked by readback, not treated as a refusal', async () => {
  const robot = fakeRobot({ SetCameraConfig: refused('Camera request timed out'), GetCameraConfig: { camera: USB } });
  const result = await saveCamera(robot.command, USB);
  assert.equal(result.recovered, true);
  assert.equal(robot.sent('SetCameraConfig').length, 1);
});

test('accepted save but the readback disagrees: reported as a mismatch with the robot\'s values', async () => {
  const robot = fakeRobot({ SetCameraConfig: { camera: USB }, GetCameraConfig: { camera: { ...USB, width: 320, height: 240 } } });
  await assert.rejects(saveCamera(robot.command, USB), error => error.code === 'CAMERA_SAVE_MISMATCH' && /320 × 240/.test(error.message));
});

test('accepted save but the readback fails: saved but unverified (no second write)', async () => {
  const robot = fakeRobot({ SetCameraConfig: { camera: USB }, GetCameraConfig: timeout() });
  assert.deepEqual(await saveCamera(robot.command, USB), { config: null, recovered: false, unverified: true });
  assert.equal(robot.sent('SetCameraConfig').length, 1);
});

test('readCamera keeps whichever half answered and reports the other half\'s reason', async () => {
  const robot = fakeRobot({ GetCameraConfig: { camera: USB }, GetCameraStatus: refused('RPC task queue is busy') });
  const read = await readCamera(robot.command);
  assert.deepEqual(read.config, USB);
  assert.equal(read.status, undefined);
  assert.match(read.error, /RPC task queue is busy/);
  assert.equal(matchesSaved(USB, read.config), true);
});

// ---------- Close preview ----------

test('close preview never reports "closed" when another owner keeps the camera open', async () => {
  const kept = fakeRobot({ StopCameraPreview: { camera_kept_open_by_other_owner: true }, GetCameraStatus: { ...CLOSED, camera_open: true, running_func: 3 } });
  assert.equal((await closePreview(kept.command)).keptOpen, true);
  const flagOnly = fakeRobot({ StopCameraPreview: { camera_kept_open_by_other_owner: true }, GetCameraStatus: timeout() });
  assert.equal((await closePreview(flagOnly.command)).keptOpen, true);
  const closed = fakeRobot({ StopCameraPreview: { preview_active: false }, GetCameraStatus: { ...CLOSED } });
  const result = await closePreview(closed.command);
  assert.equal(result.keptOpen, false);
  assert.deepEqual(result.status, CLOSED);
  assert.deepEqual(closed.calls.map(c => c[0]), ['StopCameraPreview', 'GetCameraStatus'], 'only camera requests; no mode stop, no restart');
});

// ---------- End to end with the demo robot (Pi rules) ----------

test('demo: CSI preview open → save refused → close preview → save USB → next open uses USB', async () => {
  const demo = createDemo();
  const command = (method, params) => demo.command(method, params);
  await command('SetCameraConfig', [CSI]);
  await command('StartCameraPreview');
  const open = await command('GetCameraStatus');
  assert.equal(open.preview_active, true);
  assert.equal(open.active_camera.backend, 'csi');
  await assert.rejects(saveCamera(command, USB), error => error.code === 'CAMERA_SAVE_REFUSED' && /Close the camera/.test(error.message));
  const closed = await closePreview(command);
  assert.equal(closed.keptOpen, false);
  assert.equal((await saveCamera(command, USB)).config.backend, 'usb');
  assert.equal((await command('GetCameraStatus')).active_camera, null, 'saving does not open the camera');
  await command('StartCameraPreview');
  const reopened = await command('GetCameraStatus');
  assert.equal(reopened.active_camera.backend, 'usb');
  assert.equal(reopened.frame_available, true);
});

test('demo: a running function blocks the camera change and nothing is stopped for it', async () => {
  const demo = createDemo();
  const command = (method, params) => demo.command(method, params);
  await command('LoadFunc', [5]); await command('StartFunc');
  assert.equal((await command('GetCameraStatus')).running_func, 5);
  await assert.rejects(saveCamera(command, USB), /Stop the running function/);
  assert.deepEqual(await command('GetRunningFunc'), [5], 'the mode is still loaded');
});
