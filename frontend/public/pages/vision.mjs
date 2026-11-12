import { connectionNotice } from '../shared/connection-notice.mjs';
// Camera page: the robot camera preview and where to go next.
// Vision behaviors run from Robot control (modes 2-7), so they are linked, not duplicated.
import { icon, esc } from '../ui-core.mjs';
import { disabled, panelHead, tag } from '../shared/view-helpers.mjs';
import { activeModes, modeIcons } from '../controls/modes.mjs';

export function vision(state) {
  const cam = state.hardware?.hardware?.camera || {};
  const visionModes = activeModes.filter(mode => mode.id !== 1);
  return `${connectionNotice(state)}<div class="two-col">
    <section>
      <div class="camera-view ${state.preview ? 'camera-active' : ''}" id="camera-view">
        <div class="camera-topline">
          <span><span class="status-dot ${state.preview ? 'online' : ''}"></span>${state.preview ? state.demo ? 'SIMULATED PREVIEW' : 'LIVE PREVIEW' : 'CAMERA STANDBY'}</span>
          <span>${esc(cam.width || '—')} × ${esc(cam.height || '—')}</span>
        </div>${state.preview && !state.demo && state.streamUrl ? `<img id="camera-feed" src="${esc(state.streamUrl)}" alt="Live robot camera stream">` : `<div class="camera-placeholder ${state.preview && state.demo ? 'demo-camera' : ''}">
          <div class="focus-frame"><span></span><span></span><span></span><span></span>${icon('camera')}</div>
          <h2>${state.preview && state.demo ? 'A simulated point of view.' : 'Camera is on standby'}</h2>
          <p>${state.preview && state.demo ? 'Connect a robot for a real camera feed.' : 'Start the preview to see through your robot’s eyes.'}</p>
        </div>`}
        <div class="camera-bottomline">
          <span>${esc(cam.backend?.toUpperCase() || 'NO SOURCE')} / ${state.demo ? 'DEMO' : 'ROBOT CAMERA'}</span>
          <span>${state.preview ? 'PREVIEW REQUESTED' : 'NOT STREAMING'}</span>
        </div>
      </div>
      <div class="camera-controls">
        <span>${icon('camera')} <strong>Robot camera</strong><small>${state.preview ? 'Preview session' : 'Ready when you are'}</small></span>
        <button class="button ${state.preview ? '' : 'primary'}" data-op="${state.preview ? 'stop-preview' : 'start-preview'}" ${disabled(state, state.preview ? 'StopCameraPreview' : 'StartCameraPreview')}>${icon(state.preview ? 'pause' : 'play')}${state.preview ? 'Stop preview' : 'Start preview'}</button>
      </div>
      <div class="vision-hint">${icon('info')}Starting a preview opens the robot’s camera. Camera configuration can be changed while it is closed.</div>
    </section>
    <aside class="side-stack">
      <section class="panel">${panelHead('Camera details', 'From the robot hardware profile.', tag(state.preview ? 'Streaming' : 'Standby', state.preview ? 'green' : 'neutral'))}
        <div class="health-row"><span>Source</span><strong>${esc(cam.backend === 'csi' ? 'CSI ribbon camera' : cam.backend === 'usb' ? 'USB camera' : cam.backend || '—')}</strong></div>
        <div class="health-row"><span>Resolution</span><strong>${esc(cam.width || '—')} × ${esc(cam.height || '—')}</strong></div>
        <div class="health-row"><span>Preview</span><strong>${state.preview ? state.demo ? 'Simulated' : 'Open' : 'Closed'}</strong></div>
      </section>
      <section class="panel">${panelHead('Vision modes', 'Run them from Robot control, with the camera beside the controls.')}
        <div class="mode-chip-list">${visionModes.map(mode => `<a class="mode-chip" href="/control" data-nav="control">${icon(modeIcons[mode.id] || 'chip')}<small>${mode.id}</small>${esc(mode.name)}</a>`).join('')}</div>
      </section>
      <div class="link-list">
        <a class="link-card" href="/control" data-nav="control"><span class="quick-icon tone-blue">${icon('move')}</span><span><strong>Robot control</strong><small>Start a mode and watch its camera output</small></span>${icon('arrow')}</a>
        <a class="link-card" href="/settings" data-nav="settings" data-settings-tab="general"><span class="quick-icon tone-amber">${icon('sliders')}</span><span><strong>Camera settings</strong><small>Source, frame size and frame rate</small></span>${icon('arrow')}</a>
      </div>
    </aside>
  </div>`;
}
