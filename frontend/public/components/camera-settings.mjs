// Settings → General: camera source and size (HTML only; clicks and saving in app.js,
// rules in controls/camera-settings.mjs).
//   SAVED       what the robot will open next time (GetCameraConfig)
//   CAMERA NOW  what is open right now (GetCameraStatus)
// The form shows the unsaved draft, so re-rendering the page never resets a choice.
import { esc, hasCommand } from '../ui-core.mjs';
import { panelHead, tag, ready } from '../shared/view-helpers.mjs';
import { SOURCES, formValues, savedCamera, isDirty, saveBlocker, canClosePreview, describeCamera } from '../controls/camera-settings.mjs';

function nowText(status) {
  if (!status) return 'Not read yet';
  const active = status.active_camera?.backend ? (status.active_camera.backend === 'csi' ? 'CSI ribbon camera' : status.active_camera.backend === 'usb' ? 'USB camera' : String(status.active_camera.backend)) : '';
  const size = Array.isArray(status.frame_size) ? status.frame_size.join(' × ') : status.frame_size && typeof status.frame_size === 'object' ? `${status.frame_size.width} × ${status.frame_size.height}` : '';
  if (status.preview_active) return `Preview open${active ? ` · ${active}` : ''}${size ? ` · ${size}` : ''}${status.frame_available === false ? ' · no frames yet' : ''}`;
  if (status.camera_open) return `Open by another owner${active ? ` · ${active}` : ''}`;
  return 'Closed';
}

export function cameraPanel(state) {
  const view = state.camera || {};
  const supported = state.demo || hasCommand(state.catalog, 'SetCameraConfig', state.hardware);
  const canRead = state.demo || (hasCommand(state.catalog, 'GetCameraConfig', state.hardware) && hasCommand(state.catalog, 'GetCameraStatus', state.hardware));
  const canStop = state.demo || hasCommand(state.catalog, 'StopCameraPreview', state.hardware);
  const values = formValues(state), saved = savedCamera(state), status = view.status;
  const dirty = isDirty(state), blocker = ready(state) ? saveBlocker(state) : '';
  const off = !ready(state) || state.busy || !supported;
  const savedName = saved ? (saved.backend === 'csi' ? 'CSI ribbon camera' : 'USB camera') : '—';
  // The saved source is used the next time the camera opens; an open camera may still
  // show the previous one. That is expected, not a failed save.
  const pending = status?.camera_open && status.active_camera?.backend && saved?.backend && status.active_camera.backend !== saved.backend;
  const field = (id, label, key, attrs) => `<label class="field">${label}<input id="${id}" data-camera-field="${key}" type="number" ${attrs} value="${Number.isFinite(values[key]) ? esc(values[key]) : ''}"></label>`;
  return `<section class="panel camera-settings-panel">${panelHead('Camera', '', dirty ? tag('Unsaved change') : saved ? tag('Saved', 'green') : '')}
    ${!supported ? '<p class="mode-hint">This gateway does not provide SetCameraConfig.</p>' : ''}
    ${view.error ? `<p class="mode-hint timing-error" role="alert">${esc(view.error)}</p>` : ''}
    <div class="board-links">
      <div class="board-link"><span class="eyebrow">SAVED · USED WHEN THE CAMERA OPENS</span><strong>${esc(describeCamera(saved))}</strong><small>${view.config ? 'Read from the robot' : saved ? 'From the hardware profile read at connect — press Refresh' : 'Not read yet'}</small></div>
      <div class="board-link"><span class="eyebrow">CAMERA NOW</span><strong>${esc(nowText(status))}</strong><small>${status?.last_error ? `Last camera error: ${esc(status.last_error)}` : status ? 'No camera error reported' : canRead ? 'Press Refresh to read it' : 'This gateway cannot read the camera status'}</small></div>
    </div>
    ${pending ? `<p class="inline-note" role="status">The saved ${esc(savedName)} is used the next time the camera opens. Close the preview, then start it again.</p>` : ''}
    <form id="camera-config-form">
      <div class="settings-fields">
        <label class="field">Camera source<select id="camera-source" data-camera-field="backend">
          ${SOURCES.map(item => `<option value="${item.id}" ${values.backend === item.id ? 'selected' : ''}>${esc(item.label)}</option>`).join('')}
        </select></label>
        ${field('camera-fps', 'Frames per second', 'fps', 'min="1" max="120"')}
        ${field('camera-width', 'Width', 'width', 'min="16" max="8192" step="2"')}
        ${field('camera-height', 'Height', 'height', 'min="16" max="8192" step="2"')}
      </div>
      ${dirty ? `<p class="mode-hint" role="status"><strong>Not saved yet.</strong> The robot still has ${esc(savedName)}${saved ? ` (${esc(describeCamera(saved))})` : ''}.</p>` : ''}
      ${blocker ? `<p class="mode-hint" role="status">${esc(blocker)}</p>` : ''}
      <div class="mode-button-row">
        <button class="button primary" type="submit" ${off || blocker ? 'disabled' : ''}>Save camera settings</button>
        ${canClosePreview(state) ? `<button class="button" type="button" data-op="camera-close-preview" ${!ready(state) || state.busy || !canStop ? 'disabled' : ''}>Close camera preview</button>` : ''}
        ${dirty ? `<button class="button" type="button" data-op="camera-discard" ${state.busy ? 'disabled' : ''}>Discard changes</button>` : ''}
      </div>
    </form>
    ${view.note ? `<p class="mode-hint ${view.note.tone === 'error' ? 'timing-error' : ''}" role="${view.note.tone === 'error' ? 'alert' : 'status'}">${esc(view.note.text)}</p>` : ''}
  </section>
  ${headPanTiltPanel(state)}`;
}

function headPanTiltPanel(state) {
  const connected = ready(state);
  const headOff = !connected || state.busy || (!state.demo && (!hasCommand(state.catalog, 'set_pwm_servo', state.hardware) || !state.hardware?.head_centers)) ? 'disabled' : '';
  const centerOff = !connected || state.busy || (!state.demo && !hasCommand(state.catalog, 'CenterHead', state.hardware)) ? 'disabled' : '';
  const setCenterOff = !connected || state.busy || (!state.demo && !hasCommand(state.catalog, 'SetHeadCalibration', state.hardware)) ? 'disabled' : '';
  const pan = Number.isInteger(state.headPan) ? state.headPan : (state.hardware?.head_centers?.servo2 ?? 1500);
  const tilt = Number.isInteger(state.headTilt) ? state.headTilt : (state.hardware?.head_centers?.servo1 ?? 1500);
  const centerPan = state.hardware?.head_centers?.servo2 ?? '—';
  const centerTilt = state.hardware?.head_centers?.servo1 ?? '—';
  const actions = `<div class="vs-head-actions">
    <button class="button small" type="button" data-op="vision-head-set-center" ${setCenterOff}>Set Center Head</button>
    <button class="button small" type="button" data-op="vision-head-center" ${centerOff}>Center Head</button>
  </div>`;
  return `<section class="panel head-pan-tilt-panel">
    ${panelHead('Head Pan-Tilt', '', actions)}
    <div class="vs-head-sliders">
      <div class="vs-slider-row vs-head-row">
        <label for="vision-head-pan">Pan</label>
        <button class="button small vs-step-btn" type="button" data-op="vision-head-step" data-axis="pan" data-delta="-10" aria-label="Decrease pan" ${headOff}>−</button>
        <input id="vision-head-pan" type="range" min="500" max="2500" step="10" value="${pan}" data-vision-head="pan" ${headOff}>
        <button class="button small vs-step-btn" type="button" data-op="vision-head-step" data-axis="pan" data-delta="10" aria-label="Increase pan" ${headOff}>+</button>
        <strong class="mono ov-num" id="vision-head-pan-val">${pan}</strong>
      </div>
      <div class="vs-slider-row vs-head-row">
        <label for="vision-head-tilt">Tilt</label>
        <button class="button small vs-step-btn" type="button" data-op="vision-head-step" data-axis="tilt" data-delta="-10" aria-label="Decrease tilt" ${headOff}>−</button>
        <input id="vision-head-tilt" type="range" min="500" max="2500" step="10" value="${tilt}" data-vision-head="tilt" ${headOff}>
        <button class="button small vs-step-btn" type="button" data-op="vision-head-step" data-axis="tilt" data-delta="10" aria-label="Increase tilt" ${headOff}>+</button>
        <strong class="mono ov-num" id="vision-head-tilt-val">${tilt}</strong>
      </div>
      <div class="vs-head-center-ref mono ov-num" id="vision-head-center-ref">Saved center: Pan ${centerPan} · Tilt ${centerTilt} µs</div>
    </div>
  </section>`;
}
