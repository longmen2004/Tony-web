// Vision Studio page:
//   - Top Toolbar: Live status, real FPS / latency, overlay toggles (Grid 3×3, Crosshair,
//     Flip H/V, Mask/Split, Dry-run Detect), Snapshot & Record clip.
//   - Main Stage (70%): Large camera viewport supporting Single / Split Original vs Mask /
//     Mask view, Eyedropper click sampling, live (x, y) coordinates, and detection overlay.
//   - Inspector Panel (30%) with 2 tabs:
//       1. Color / LAB (GetLABValue / SetLABValue / SaveLABValue + Eyedropper)
//       2. Captures (Snapshot mini-gallery with Download)
import { connectionNotice } from '../shared/connection-notice.mjs';
import { icon, esc, hasCommand } from '../ui-core.mjs';
import { disabled, ready } from '../shared/view-helpers.mjs';
import { freshVisionStudio, currentLabRange } from '../controls/vision-studio.mjs';

const LAB_CHANNELS = [
  { index: 0, key: 'L', label: 'L (Lightness)' },
  { index: 1, key: 'A', label: 'A (Green–Red)' },
  { index: 2, key: 'B', label: 'B (Blue–Yellow)' }
];

function overlaySvg(v) {
  const parts = [];
  if (v.grid) {
    parts.push(
      '<line class="vs-grid-line" x1="333.3" y1="0" x2="333.3" y2="1000"/>',
      '<line class="vs-grid-line" x1="666.7" y1="0" x2="666.7" y2="1000"/>',
      '<line class="vs-grid-line" x1="0" y1="333.3" x2="1000" y2="333.3"/>',
      '<line class="vs-grid-line" x1="0" y1="666.7" x2="1000" y2="666.7"/>'
    );
  }
  if (v.crosshair) {
    parts.push(
      '<line class="vs-cross-line" x1="500" y1="0" x2="500" y2="1000"/>',
      '<line class="vs-cross-line" x1="0" y1="500" x2="1000" y2="500"/>',
      '<circle class="vs-cross-ring" cx="500" cy="500" r="24"/>'
    );
  }
  if (v.sampled && Number.isFinite(v.sampled.x) && Number.isFinite(v.sampled.y)) {
    const sx = ((Number.isFinite(v.sampled.viewX) ? v.sampled.viewX : (v.flipH ? 1 - v.sampled.x : v.sampled.x)) * 1000).toFixed(1);
    const sy = ((Number.isFinite(v.sampled.viewY) ? v.sampled.viewY : (v.flipV ? 1 - v.sampled.y : v.sampled.y)) * 1000).toFixed(1);
    const fill = `rgb(${v.sampled.rgb.join(',')})`;
    parts.push(
      `<circle class="vs-sample-ring-outer" cx="${sx}" cy="${sy}" r="18"/>`,
      `<circle class="vs-sample-pin" cx="${sx}" cy="${sy}" r="11" fill="${fill}"/>`
    );
  }
  if (!parts.length) return '';
  return `<svg class="vs-overlay-svg" viewBox="0 0 1000 1000" preserveAspectRatio="none" aria-hidden="true">${parts.join('')}</svg>`;
}

function labTab(state, v) {
  const connected = ready(state);
  const canLab = state.demo || (hasCommand(state.catalog, 'GetLABValue', state.hardware) && hasCommand(state.catalog, 'SetLABValue', state.hardware));
  const canSave = state.demo || hasCommand(state.catalog, 'SaveLABValue', state.hardware);
  const { color, min, max } = currentLabRange(state);
  const colors = [...new Set(['red', 'green', 'blue', ...Object.keys(state.labValues || {})])];
  const off = !connected || !canLab || state.busy ? 'disabled' : '';
  const labMaskActive = !!v.labMask && state.robotMode === 9 && state.controlRunning;
  return `<div class="vs-tab-body">
    <div class="vs-section-head">
      <strong>Color profile</strong>
      <button class="button small" type="button" data-op="vision-lab-load" ${!connected || !canLab || state.busy ? 'disabled' : ''}>${icon('refresh')} Load</button>
    </div>
    <div class="vs-color-pills" role="group" aria-label="Target color">
      ${colors.map(name => `<button type="button" class="vs-color-pill${name === color ? ' selected' : ''}" data-op="vision-lab-color" data-color="${esc(name)}">${esc(name)}</button>`).join('')}
    </div>
    ${v.sampled ? `<div class="vs-sample-banner mono" id="vision-sampled-color">
      <svg class="vs-swatch-svg vs-swatch-lg" viewBox="0 0 20 20" aria-hidden="true"><rect x="1" y="1" width="18" height="18" rx="4" fill="rgb(${v.sampled.rgb.join(',')})" stroke="rgba(255,255,255,0.75)" stroke-width="1.5"/></svg>
      <span>Picked: RGB(${v.sampled.rgb.join(', ')}) · LAB(${v.sampled.lab.join(', ')})</span>
    </div>` : ''}
    <div class="vs-lab-sliders">
      ${LAB_CHANNELS.map(ch => `<div class="vs-lab-group">
        <div class="vs-lab-head"><span>${ch.label}</span><strong class="mono" data-vision-lab-read="${ch.index}">${min[ch.index]} – ${max[ch.index]}</strong></div>
        <div class="vs-lab-pair">
          <label><small>Min</small><input type="range" min="0" max="255" step="1" value="${min[ch.index]}" data-vision-lab-min="${ch.index}" aria-label="${ch.key} min" ${off}></label>
          <label><small>Max</small><input type="range" min="0" max="255" step="1" value="${max[ch.index]}" data-vision-lab-max="${ch.index}" aria-label="${ch.key} max" ${off}></label>
        </div>
      </div>`).join('')}
    </div>
    <div class="vs-lab-actions">
      <button class="button small" type="button" data-op="vision-lab-apply" ${off}>Apply to robot</button>
      <button class="button small primary" type="button" data-op="vision-lab-save" ${!connected || !canSave || state.busy ? 'disabled' : ''}>${icon('save')} Save LAB</button>
    </div>
    ${labMaskActive ? `<div class="vs-lab-mask-bar">
      <span class="vs-mask-live-note">LAB Mask active · sliders auto-apply</span>
      <button class="button small" type="button" data-op="vision-lab-exit" ${state.busy ? 'disabled' : ''}>Exit LAB Mask</button>
    </div>` : ''}
  </div>`;
}

function capturesTab(v) {
  const items = v.captures || [];
  return `<div class="vs-tab-body">
    <div class="vs-section-head">
      <strong>Captures (${items.length})</strong>
      ${items.length ? '<button class="button small" type="button" data-op="vision-captures-clear">Clear</button>' : ''}
    </div>
    ${items.length ? `<div class="vs-gallery">
      ${items.map(item => `<article class="vs-capture-card">
        <button class="vs-capture-thumb-btn" type="button" data-op="vision-capture-preview" data-id="${esc(item.id)}" aria-label="Preview ${esc(item.name)}" title="Click to preview">
          <canvas class="vs-capture-canvas" data-capture-canvas="${esc(item.id)}" width="320" height="240"></canvas>
        </button>
        <div class="vs-capture-meta">
          <span class="mono">${esc(item.at)}</span>
          <div class="vs-capture-actions">
            <button class="button small" type="button" data-op="vision-capture-preview" data-id="${esc(item.id)}" aria-label="Preview image" title="Preview">${icon('eye')}</button>
            <a class="button small" href="${esc(item.url)}" download="${esc(item.name)}" aria-label="Download image" title="Download">${icon('download')}</a>
            <button class="button small" type="button" data-op="vision-capture-delete" data-id="${esc(item.id)}" aria-label="Delete capture" title="Delete">×</button>
          </div>
        </div>
      </article>`).join('')}
    </div>` : '<p class="vs-empty">No snapshots yet. Click Snapshot above the camera.</p>'}
  </div>`;
}

export function vision(state) {
  const v = state.visionStudio || freshVisionStudio();
  const cam = state.hardware?.hardware?.camera || {};
  const connected = ready(state);
  const isLive = !!state.preview && !state.demo && !state.cameraError;
  const flipClass = `${v.flipH ? ' flip-h' : ''}${v.flipV ? ' flip-v' : ''}`;
  const sampled = v.sampled;
  const cursorText = v.cursor ? `(${v.cursor.x.toFixed(2)}, ${v.cursor.y.toFixed(2)})` : '—';
  const fpsText = cam.fps ? `${cam.fps} fps` : '—';
  const latencyText = Number.isFinite(state.latency) ? `${state.latency} ms` : '—';
  const counting = Number.isInteger(v.countdown);

  return `${connectionNotice(state)}<div class="vision-studio">
    <div class="vs-toolbar">
      <div class="vs-toolbar-group">
        <span class="camera-live-badge ${isLive ? 'live' : state.preview && state.demo ? 'demo' : 'offline'}"><span class="live-dot" aria-hidden="true"></span>${isLive ? 'LIVE' : state.preview && state.demo ? 'DEMO' : 'OFFLINE'}</span>
        <span class="vs-stat mono" id="vision-fps-stat">${esc(fpsText)}</span>
        <span class="vs-stat mono">${esc(latencyText)}</span>
        <span class="vs-stat mono">${esc(cam.width || '—')}×${esc(cam.height || '—')}</span>
      </div>
      <div class="vs-toolbar-group" role="group" aria-label="Visual debug tools">
        <button class="button small${v.grid ? ' primary' : ''}" type="button" data-op="vision-toggle" data-key="grid">Grid 3×3</button>
        <button class="button small${v.crosshair ? ' primary' : ''}" type="button" data-op="vision-toggle" data-key="crosshair">Crosshair</button>
        <button class="button small${v.flipH ? ' primary' : ''}" type="button" data-op="vision-toggle" data-key="flipH" title="Mirror horizontally">Flip H</button>
        <button class="button small${v.flipV ? ' primary' : ''}" type="button" data-op="vision-toggle" data-key="flipV" title="Flip vertically">Flip V</button>
      </div>
      <div class="vs-toolbar-group">
        <button class="button small primary" type="button" data-op="vision-snapshot" ${!connected || !state.preview || counting ? 'disabled' : ''}>${icon('camera')} ${counting ? `Capturing (${v.countdown})…` : 'Snapshot'}</button>
      </div>
    </div>

    <div class="vs-layout">
      <section class="vs-stage-col">
        <div class="vs-viewport${v.eyedropper ? ' eyedropper' : ''}${state.preview ? ' active' : ''}" id="vision-stage" data-vision-stage>
          ${isLive && state.streamUrl
            ? `<img id="camera-feed" class="vs-feed${flipClass}" src="${esc(state.streamUrl)}" alt="Live robot camera stream">`
            : `<div class="camera-placeholder ${state.preview && state.demo ? 'demo-camera' : ''}">
                <div class="focus-frame"><span></span><span></span><span></span><span></span>${icon('camera')}</div>
                <h2>${state.preview && state.demo ? 'Demo Vision Studio' : 'Camera is on standby'}</h2>
                <p>${state.preview && state.demo ? 'Click Eyedropper or Snapshot to test.' : 'Press Start preview to open the robot camera.'}</p>
              </div>`}
          ${overlaySvg(v)}
          ${counting ? `<div class="vs-countdown" id="vision-countdown" aria-live="assertive"><span>${v.countdown}</span></div>` : ''}
        </div>
        <div class="vs-stage-foot">
          <div class="vs-foot-left">
            <button class="button small${v.eyedropper ? ' primary' : ''}" type="button" data-op="vision-toggle" data-key="eyedropper" ${!connected || !state.preview ? 'disabled' : ''}>${icon('target')} ${v.eyedropper ? 'Click image to sample…' : 'Eyedropper'}</button>
            ${sampled ? `<span class="vs-sample-chip mono"><svg class="vs-swatch-svg" viewBox="0 0 18 18" aria-hidden="true"><rect x="1" y="1" width="16" height="16" rx="3" fill="rgb(${sampled.rgb.join(',')})" stroke="rgba(255,255,255,0.75)" stroke-width="1.5"/></svg>RGB(${sampled.rgb.join(',')}) · LAB(${sampled.lab.join(',')})</span>` : '<span class="vs-foot-muted">Click Eyedropper to pick LAB color from frame</span>'}
          </div>
          <div class="vs-foot-right">
            <span class="mono vs-coord" id="vision-cursor-coord">${cursorText}</span>
            <button class="button small ${state.preview ? '' : 'primary'}" type="button" data-op="${state.preview ? 'stop-preview' : 'start-preview'}" ${disabled(state, state.preview ? 'StopCameraPreview' : 'StartCameraPreview')}>${state.preview ? 'Stop preview' : 'Start preview'}</button>
          </div>
        </div>
      </section>

      <aside class="vs-inspector panel" aria-label="Vision Inspector">
        <div class="vs-tabs" role="tablist">
          <button type="button" role="tab" aria-selected="${v.tab !== 'captures'}" class="${v.tab !== 'captures' ? 'selected' : ''}" data-op="vision-tab" data-tab="lab">Color / LAB</button>
          <button type="button" role="tab" aria-selected="${v.tab === 'captures'}" class="${v.tab === 'captures' ? 'selected' : ''}" data-op="vision-tab" data-tab="captures">Captures${v.captures?.length ? ` (${v.captures.length})` : ''}</button>
        </div>
        ${v.tab === 'captures' ? capturesTab(v) : labTab(state, v)}
      </aside>
    </div>
  </div>`;
}
