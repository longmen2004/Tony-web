import { esc, icon } from '../ui-core.mjs';
import { disabled, panelHead } from '../shared/view-helpers.mjs';
import { selectedMode, mode1InputUnknown } from '../controls/modes.mjs';
import { ballOverlay } from './mode-settings.mjs';
import { lineOverlay } from './line-following.mjs';

// This panel stays on the control page in both Action and Function modes.
// options.overlay: extra HTML laid over the picture (Mode 1 key hints and movement status).
export function controlCamera(state, options = {}) {
  const status = state.preview ? state.demo ? 'SIMULATED CAMERA' : state.cameraError ? 'STREAM UNAVAILABLE' : 'LIVE CAMERA' : 'CAMERA STANDBY';
  const mode = selectedMode(state);
  const source = mode.id === 1 ? mode1InputUnknown(state) ? 'Input method unknown' : state.controlMethod === 'gamepad' ? 'Physical gamepad' : 'Manual PC' : mode.name;
  return `<section class="panel control-camera">
    ${panelHead('Robot camera', `${esc(source)} · ${state.controlRunning?'function output':'preview'}`, `<span class="tag">${status}</span>`)}
    <div class="control-camera-view ${(state.robotMode === 2 && state.ballSelection?.armed) || (state.robotMode === 4 && state.lineSelection?.armed) ? 'selecting' : ''}" data-camera-target>
      ${state.preview && !state.demo && state.streamUrl && !state.cameraError
        ? `<img id="camera-feed" src="${esc(state.streamUrl)}" alt="Live robot camera stream">`
        : `<div class="control-camera-placeholder">${icon('camera')}<strong>${state.preview && state.demo ? 'Demo camera preview' : state.cameraError ? 'Camera stream unavailable' : 'See through your robot’s eyes'}</strong><span>${state.demo ? 'Simulated preview — connect a robot for live video.' : 'Use Start camera to open the live feed.'}</span></div>`}
      ${ballOverlay(state)}
      ${lineOverlay(state)}
      ${options.overlay || ''}
    </div>
    <div class="mode-camera-footer"><span>${state.demo?'Simulated preview':`${state.hardware?.hardware?.camera?.width || '—'} × ${state.hardware?.hardware?.camera?.height || '—'}`} · Camera stays visible across modes</span><button class="button small" data-op="start-preview" ${disabled(state, 'StartCameraPreview')}>${state.preview?'Reconnect camera':'Start camera'}</button></div>
  </section>`;
}
