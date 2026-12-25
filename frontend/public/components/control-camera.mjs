import { esc, icon } from '../ui-core.mjs';
import { disabled, panelHead } from '../shared/view-helpers.mjs';
import { selectedMode, mode1InputUnknown } from '../controls/modes.mjs';
import { ballOverlay } from './mode-settings.mjs';
import { lineOverlay } from './line-following.mjs';

// This panel stays on the control page in both Action and Function modes.
// options.overlay: extra HTML laid over the picture (Mode 1 key hints and movement status).
export function controlCamera(state, options = {}) {
  const isLive = !!state.preview && !state.demo && !state.cameraError;
  const isActiveLive = isLive && !!state.controlRunning;
  const mode = selectedMode(state);
  const source = mode.id === 1 ? mode1InputUnknown(state) ? 'Input method unknown' : state.controlMethod === 'gamepad' ? 'Physical gamepad' : 'Manual PC' : mode.name;
  return `<section class="panel control-camera">
    ${panelHead('Robot camera', `${esc(source)} · ${state.controlRunning?'function output':'preview'}`, options.headAction ? `<div class="camera-head-right">${options.headAction}</div>` : '')}
    <div class="control-camera-view ${(state.robotMode === 2 && state.ballSelection?.armed) || (state.robotMode === 4 && state.lineSelection?.armed) || (state.robotMode === 5 && state.controlRunning) ? 'selecting' : ''}" data-camera-target>
      ${isLive && state.streamUrl
        ? `<img id="camera-feed" src="${esc(state.streamUrl)}" alt="Live robot camera stream"><span class="camera-feed-live${isActiveLive ? '' : ' offline'}" aria-hidden="true"><span class="live-dot"></span>LIVE</span>`
        : `<div class="control-camera-placeholder">${icon('camera')}<strong>${state.preview && state.demo ? 'Demo camera preview' : state.cameraError ? 'Camera stream unavailable' : 'See through your robot’s eyes'}</strong><span>${state.demo ? 'Simulated preview — connect a robot for live video.' : 'Use Start camera to open the live feed.'}</span></div><span class="camera-feed-live offline" aria-hidden="true"><span class="live-dot"></span>LIVE</span>`}
      ${ballOverlay(state)}
      ${lineOverlay(state)}
      ${options.overlay || ''}
    </div>
    <div class="mode-camera-footer"><span>${state.demo?'Simulated preview':`${state.hardware?.hardware?.camera?.width || '—'} × ${state.hardware?.hardware?.camera?.height || '—'}`} · Camera stays visible across modes</span><button class="button small" data-op="start-preview" ${disabled(state, 'StartCameraPreview')}>${state.preview?'Reconnect camera':'Start camera'}</button></div>
  </section>`;
}
