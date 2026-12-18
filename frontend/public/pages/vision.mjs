// Vision Studio page:
//   - Top Toolbar: Live status, real FPS / latency, overlay toggles (Grid 3×3, Crosshair,
//     Flip H/V, Mask/Split, Dry-run Detect), Snapshot & Record clip.
//   - Main Stage (70%): Large camera viewport supporting Single / Split Original vs Mask /
//     Mask view, Eyedropper click sampling, live (x, y) coordinates, and detection overlay.
//   - Inspector Panel (30%) with 3 tabs:
//       1. Color / LAB (GetLABValue / SetLABValue / SaveLABValue + Eyedropper)
//       2. Camera (Source / Resolution / FPS auto-apply + Head Pan-Tilt / Center Head)
//       3. Captures (Snapshot & recorded clip mini-gallery with Download)
import { connectionNotice } from '../shared/connection-notice.mjs';
import { icon, esc, hasCommand } from '../ui-core.mjs';
import { disabled, ready } from '../shared/view-helpers.mjs';
import { formValues, SOURCES } from '../controls/camera-settings.mjs';
import { freshVisionStudio, currentLabRange, RESOLUTION_PRESETS, FPS_PRESETS } from '../controls/vision-studio.mjs';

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
  if (v.detectOverlay && v.detection?.found && v.detection.bounds) {
    const b = v.detection.bounds;
    const c = v.detection.center || { x: b.x + b.w / 2, y: b.y + b.h / 2 };
    const x = (b.x * 1000).toFixed(1), y = (b.y * 1000).toFixed(1);
    const w = (b.w * 1000).toFixed(1), h = (b.h * 1000).toFixed(1);
    const cx = (c.x * 1000).toFixed(1), cy = (c.y * 1000).toFixed(1);
    parts.push(
      `<rect class="vs-detect-box" x="${x}" y="${y}" width="${w}" height="${h}" rx="8"/>`,
      `<circle class="vs-detect-dot" cx="${cx}" cy="${cy}" r="10"/>`,
      `<text class="vs-detect-label" x="${x}" y="${Math.max(28, Number(y) - 10).toFixed(1)}">${esc(v.detection.color)} (${c.x.toFixed(2)}, ${c.y.toFixed(2)})</text>`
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
  const loadedKeys = Object.keys(state.labValues || {});
  const colors = loadedKeys.length ? loadedKeys : ['red', 'green', 'blue'];
  const off = !connected || !canLab || state.busy ? 'disabled' : '';
  return `<div class="vs-tab-body">
    <div class="vs-section-head">
      <strong>Color profile</strong>
      <button class="button small" type="button" data-op="vision-lab-load" ${!connected || !canLab || state.busy ? 'disabled' : ''}>${icon('refresh')} Load</button>
    </div>
    <div class="vs-color-pills" role="group" aria-label="Target color">
      ${colors.map(name => `<button type="button" class="vs-color-pill${name === color ? ' selected' : ''}" data-op="vision-lab-color" data-color="${esc(name)}">${esc(name)}</button>`).join('')}
    </div>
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
    <div class="vs-divider"></div>
    <div class="vs-section-head">
      <strong>Dry-run Detection</strong>
      <button class="button small${v.detectOverlay ? ' primary' : ''}" type="button" data-op="vision-toggle" data-key="detectOverlay" ${!connected || !state.preview ? 'disabled' : ''}>${v.detectOverlay ? 'Stop' : 'Run'}</button>
    </div>
    <div class="vs-detect-meta">
      <label class="vs-inline-field"><span>Color</span>
        <select id="vision-detect-color" data-vision-detect-color>
          ${['red', 'green', 'blue'].map(c => `<option value="${c}" ${v.detectColor === c ? 'selected' : ''}>${c}</option>`).join('')}
        </select>
      </label>
      <span class="mono vs-detect-read" id="vision-detect-read">${v.detection ? (v.detection.found ? `(${v.detection.center.x.toFixed(2)}, ${v.detection.center.y.toFixed(2)})` : 'No match') : 'Idle · legs stay still'}</span>
    </div>
  </div>`;
}

function cameraTab(state) {
  const connected = ready(state);
  const values = formValues(state);
  const currentRes = `${values.width}x${values.height}`;
  const resOptions = RESOLUTION_PRESETS.some(r => r.id === currentRes)
    ? RESOLUTION_PRESETS
    : [...RESOLUTION_PRESETS, { id: currentRes, label: `${values.width} × ${values.height}`, width: values.width, height: values.height }];
  const fpsOptions = FPS_PRESETS.includes(values.fps) ? FPS_PRESETS : [...FPS_PRESETS, values.fps].sort((a, b) => a - b);
  const canConfig = state.demo || hasCommand(state.catalog, 'SetCameraConfig', state.hardware);
  const off = !connected || !canConfig || state.busy ? 'disabled' : '';
  const headOff = !connected || state.busy || (!state.demo && (!hasCommand(state.catalog, 'set_pwm_servo', state.hardware) || !state.hardware?.head_centers)) ? 'disabled' : '';
  const centerOff = !connected || state.busy || (!state.demo && !hasCommand(state.catalog, 'CenterHead', state.hardware)) ? 'disabled' : '';
  const pan = Number.isInteger(state.headPan) ? state.headPan : (state.hardware?.head_centers?.servo2 ?? 1500);
  const tilt = Number.isInteger(state.headTilt) ? state.headTilt : (state.hardware?.head_centers?.servo1 ?? 1500);

  return `<div class="vs-tab-body">
    <div class="vs-section-head">
      <strong>Camera settings</strong>
      <button class="button small ${state.preview ? '' : 'primary'}" type="button" data-op="${state.preview ? 'stop-preview' : 'start-preview'}" ${disabled(state, state.preview ? 'StopCameraPreview' : 'StartCameraPreview')}>${state.preview ? 'Stop preview' : 'Start preview'}</button>
    </div>
    <div class="vs-cam-form">
      <label class="vs-field"><span>Source</span>
        <select id="vision-cam-source" data-vision-cam="backend" ${off}>
          ${SOURCES.map(s => `<option value="${s.id}" ${values.backend === s.id ? 'selected' : ''}>${esc(s.label)}</option>`).join('')}
        </select>
      </label>
      <label class="vs-field"><span>Resolution</span>
        <select id="vision-cam-res" data-vision-cam="resolution" ${off}>
          ${resOptions.map(r => `<option value="${r.id}" ${currentRes === r.id ? 'selected' : ''}>${esc(r.label)}</option>`).join('')}
        </select>
      </label>
      <label class="vs-field"><span>FPS</span>
        <select id="vision-cam-fps" data-vision-cam="fps" ${off}>
          ${fpsOptions.map(f => `<option value="${f}" ${values.fps === f ? 'selected' : ''}>${f} fps</option>`).join('')}
        </select>
      </label>
      <button class="button small primary" type="button" data-op="vision-cam-apply" ${off}>Save &amp; reopen preview</button>
    </div>
    <div class="vs-divider"></div>
    <div class="vs-section-head">
      <strong>Head Pan-Tilt</strong>
      <button class="button small" type="button" data-op="vision-head-center" ${centerOff}>Center Head</button>
    </div>
    <div class="vs-head-sliders">
      <label class="vs-slider-row"><span>Pan</span><input id="vision-head-pan" type="range" min="500" max="2500" step="10" value="${pan}" data-vision-head="pan" ${headOff}><strong class="mono" id="vision-head-pan-val">${pan}</strong></label>
      <label class="vs-slider-row"><span>Tilt</span><input id="vision-head-tilt" type="range" min="500" max="2500" step="10" value="${tilt}" data-vision-head="tilt" ${headOff}><strong class="mono" id="vision-head-tilt-val">${tilt}</strong></label>
    </div>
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
        <div class="vs-capture-thumb">
          ${item.kind === 'video'
            ? `<video src="${esc(item.url)}" controls muted playsinline></video>`
            : `<img src="${esc(item.url)}" alt="${esc(item.name)}">`}
        </div>
        <div class="vs-capture-meta">
          <span class="mono">${esc(item.at)}</span>
          <div class="vs-capture-actions">
            <a class="button small" href="${esc(item.url)}" download="${esc(item.name)}">${icon('download')}</a>
            <button class="button small" type="button" data-op="vision-capture-delete" data-id="${esc(item.id)}" aria-label="Delete capture">×</button>
          </div>
        </div>
      </article>`).join('')}
    </div>` : '<p class="vs-empty">No snapshots or clips yet. Use Snapshot or Record above the camera.</p>'}
  </div>`;
}

export function vision(state) {
  const v = state.visionStudio || freshVisionStudio();
  const cam = state.hardware?.hardware?.camera || {};
  const connected = ready(state);
  const isLive = !!state.preview && !state.demo && !state.cameraError;
  const showMaskCanvas = state.preview && v.maskMode !== 'single';
  const flipClass = `${v.flipH ? ' flip-h' : ''}${v.flipV ? ' flip-v' : ''}`;
  const maskLabel = v.maskMode === 'single' ? 'Mask' : v.maskMode === 'split' ? 'Split' : 'Mask Only';
  const sampled = v.sampled;
  const cursorText = v.cursor ? `(${v.cursor.x.toFixed(2)}, ${v.cursor.y.toFixed(2)})` : '—';
  const fpsText = Number.isFinite(v.fps) ? `${v.fps.toFixed(0)} FPS` : (cam.fps ? `${cam.fps} fps` : '—');
  const latencyText = Number.isFinite(state.latency) ? `${state.latency} ms` : '—';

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
        <button class="button small${v.maskMode !== 'single' ? ' primary' : ''}" type="button" data-op="vision-mask-cycle">${maskLabel}</button>
      </div>
      <div class="vs-toolbar-group">
        <button class="button small" type="button" data-op="vision-snapshot" ${!connected || !state.preview ? 'disabled' : ''}>${icon('camera')} Snapshot</button>
        <button class="button small${v.recording ? ' danger' : ''}" type="button" data-op="vision-record" ${!connected || !state.preview ? 'disabled' : ''}>${v.recording ? `■ Stop (${v.recordSec}s)` : '● Record'}</button>
      </div>
    </div>

    <div class="vs-layout">
      <section class="vs-stage-col">
        <div class="vs-viewport${v.eyedropper ? ' eyedropper' : ''}${state.preview ? ' active' : ''}" id="vision-stage" data-vision-stage>
          ${isLive && state.streamUrl
            ? `<img id="camera-feed" class="vs-feed${flipClass}${showMaskCanvas ? ' vs-hidden' : ''}" src="${esc(state.streamUrl)}" alt="Live robot camera stream">`
            : `<div class="camera-placeholder ${state.preview && state.demo ? 'demo-camera' : ''}${showMaskCanvas ? ' vs-hidden' : ''}">
                <div class="focus-frame"><span></span><span></span><span></span><span></span>${icon('camera')}</div>
                <h2>${state.preview && state.demo ? 'Demo Vision Studio' : 'Camera is on standby'}</h2>
                <p>${state.preview && state.demo ? 'Click Eyedropper, Split Mask, Snapshot, or Record to test.' : 'Press Start preview to open the robot camera.'}</p>
              </div>`}
          <canvas id="vision-mask-canvas" class="vs-mask-canvas${flipClass}${showMaskCanvas ? '' : ' vs-hidden'}" width="640" height="480" aria-label="LAB mask preview"></canvas>
          ${overlaySvg(v)}
          ${v.maskMode === 'split' && state.preview ? `<div class="vs-split-bar"><span class="vs-split-tag">Original</span><input id="vision-split-slider" type="range" min="0" max="100" step="1" value="${v.splitPos}" aria-label="Original vs Mask split"><span class="vs-split-tag">Mask</span></div>` : ''}
        </div>
        <div class="vs-stage-foot">
          <div class="vs-foot-left">
            <button class="button small${v.eyedropper ? ' primary' : ''}" type="button" data-op="vision-toggle" data-key="eyedropper" ${!connected || !state.preview ? 'disabled' : ''}>${icon('target')} ${v.eyedropper ? 'Click image to sample…' : 'Eyedropper'}</button>
            ${sampled ? `<span class="vs-sample-chip mono"><svg class="vs-swatch-svg" viewBox="0 0 16 16" aria-hidden="true"><rect width="16" height="16" rx="3" fill="rgb(${sampled.rgb.join(',')})"/></svg>RGB(${sampled.rgb.join(',')}) · LAB(${sampled.lab.join(',')})</span>` : '<span class="vs-foot-muted">Click Eyedropper to pick LAB color from frame</span>'}
          </div>
          <div class="vs-foot-right">
            <span class="mono vs-coord" id="vision-cursor-coord">${cursorText}</span>
            <button class="button small ${state.preview ? '' : 'primary'}" type="button" data-op="${state.preview ? 'stop-preview' : 'start-preview'}" ${disabled(state, state.preview ? 'StopCameraPreview' : 'StartCameraPreview')}>${state.preview ? 'Stop preview' : 'Start preview'}</button>
          </div>
        </div>
      </section>

      <aside class="vs-inspector panel" aria-label="Vision Inspector">
        <div class="vs-tabs" role="tablist">
          <button type="button" role="tab" aria-selected="${v.tab === 'lab'}" class="${v.tab === 'lab' ? 'selected' : ''}" data-op="vision-tab" data-tab="lab">Color / LAB</button>
          <button type="button" role="tab" aria-selected="${v.tab === 'camera'}" class="${v.tab === 'camera' ? 'selected' : ''}" data-op="vision-tab" data-tab="camera">Camera</button>
          <button type="button" role="tab" aria-selected="${v.tab === 'captures'}" class="${v.tab === 'captures' ? 'selected' : ''}" data-op="vision-tab" data-tab="captures">Captures${v.captures?.length ? ` (${v.captures.length})` : ''}</button>
        </div>
        ${v.tab === 'camera' ? cameraTab(state) : v.tab === 'captures' ? capturesTab(v) : labTab(state, v)}
      </aside>
    </div>
  </div>`;
}
