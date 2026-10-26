import { connectionNotice } from '../shared/connection-notice.mjs';
// Vision page layout.
// state contains the current robot readings and UI selections from app.js.
// These functions return HTML only. Button data-op values are handled in app.js.
import { icon, esc, behaviorModes } from '../ui-core.mjs';
import { disabled, panelHead } from '../shared/view-helpers.mjs';

export function vision(state) {
  const cam = state.hardware?.hardware?.camera || {};
  return `${connectionNotice(state)}<div class="vision-grid">
        <section>
        <div class="camera-view ${state.preview ? 'camera-active' : ''}" id="camera-view">
        <div class="camera-topline">
        <span>
        <span class="status-dot ${state.preview ? 'online' : ''}">
        </span>${state.preview ? state.demo ? 'SIMULATED PREVIEW' : 'LIVE PREVIEW' : 'CAMERA STANDBY'}</span>
        <span>${esc(cam.width || '—')} × ${esc(cam.height || '—')}</span>
        </div>${state.preview && !state.demo && state.streamUrl ? `<img id="camera-feed" src="${esc(state.streamUrl)}" alt="Live robot camera stream">` : `<div class="camera-placeholder ${state.preview && state.demo ? 'demo-camera' : ''}">
        <div class="focus-frame">
        <span>
        </span>
        <span>
        </span>
        <span>
        </span>
        <span>
        </span>${icon('camera')}</div>
        <h2>${state.preview && state.demo ? 'A simulated point of view.' : 'A fresh perspective awaits.'}</h2>
        <p>${state.preview && state.demo ? 'Connect a robot for a real camera feed.' : 'Start the preview to see through your robot’s eyes.'}</p>
        </div>`}<div class="camera-bottomline">
        <span>${esc(cam.backend?.toUpperCase() || 'NO SOURCE')} / ${state.demo ? 'DEMO' : 'ROBOT CAMERA'}</span>
        <span>${state.preview ? 'PREVIEW REQUESTED' : 'NOT STREAMING'}</span>
        </div>
        </div>
        <div class="camera-controls">
        <span>${icon('camera')} <strong>Robot camera</strong>
        <small>${state.preview ? 'Preview session' : 'Ready when you are'}</small>
        </span>
        <button class="button ${state.preview ? '' : 'primary'}" data-op="${state.preview ? 'stop-preview' : 'start-preview'}" ${disabled(state, state.preview ? 'StopCameraPreview' : 'StartCameraPreview')}>${icon(state.preview ? 'pause' : 'play')}${state.preview ? 'Stop preview' : 'Start preview'}</button>
        </div>
        <div class="vision-hint">${icon('info')}Starting a preview opens the robot’s camera. Camera configuration can be changed while it is closed.</div>
        </section>
        <aside class="vision-right">
        <section class="panel">${panelHead('A little autonomy', 'Choose a vision behavior.')}<label class="field">Behavior<select id="behavior-mode">${behaviorModes.map(m => `<option value="${m.id}" ${state.behaviorMode === m.id ? 'selected' : ''}>${m.name}</option>`).join('')}</select>
        </label>
        <button class="button ${state.modeOwned ? '' : 'primary'} full" data-op="${state.modeOwned ? 'stop-behavior' : 'start-behavior'}" ${disabled(state, state.modeOwned ? 'StopFunc' : 'LoadFunc')}>${icon(state.modeOwned ? 'pause' : 'play')}${state.modeOwned ? 'Stop behavior' : 'Start behavior'}</button>
        <p class="inline-note">${state.modeOwned ? 'This tab maintains the active behavior heartbeat.' : 'Starting a behavior can move the robot and its head.'}</p>
        <div class="health-row">
        <span>Session</span>
        <strong>${state.modeOwned ? 'Owned by this tab' : 'Not active'}</strong>
        </div>
        </section>
        <section class="panel">${panelHead('Vision target', 'For tracking and line following.')}<label class="field">Target X <output id="target-x-output">0.50</output>
        <input id="vision-x" type="range" min="0" max="1" step="0.01" value="0.5">
        </label>
        <label class="field">Target Y <output id="target-y-output">0.50</output>
        <input id="vision-y" type="range" min="0" max="1" step="0.01" value="0.5">
        </label>
        <label class="field">Threshold<input id="vision-threshold" type="number" min="0" max="1" step="0.01" value="0.2">
        </label>
        <button class="button full" data-op="apply-vision" ${disabled(state, 'SetPoint')}>Apply target</button>
        <p class="inline-note">Available for ball tracking, line following and color tracking.</p>
        </section>
        <a class="simple-link" href="/settings" data-nav="settings">Camera source & resolution ${icon('arrow')}</a>
        </aside>
        </div>`;
}
