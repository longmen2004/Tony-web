import { connectionNotice } from '../shared/connection-notice.mjs';
// Settings page layout, with two tabs:
//   General          /settings                  connection, hardware, AI keys, workspace, API
//   IMU Calibration  /settings/imu-calibration  components/imu-calibration.mjs
// state contains the current robot readings and UI selections from app.js.
// These functions return HTML only. Button data-op values are handled in app.js.
import { icon, esc, hasCommand, capability, settingsTabs } from '../ui-core.mjs';
import { disabled, count, panelHead } from '../shared/view-helpers.mjs';
import { imuCalibration } from '../components/imu-calibration.mjs';
import { feedbackPanel } from '../components/feedback-panel.mjs';
import { boardPanel } from '../components/board-communication.mjs';

export function settings(state) {
  const current = state.settingsTab === 'imu' ? 'imu' : 'general';
  // Tabs are real links: they work with the back button, bookmarks and middle-click.
  const tabs = `<nav class="settings-tabs" aria-label="Settings sections">${settingsTabs.map(tab =>
    `<a href="${tab.path}" data-nav="settings" data-settings-tab="${tab.id}" class="${tab.id === current ? 'selected' : ''}" ${tab.id === current ? 'aria-current="page"' : ''}>${esc(tab.label)}</a>`).join('')}</nav>`;
  return `${connectionNotice(state)}${tabs}${current === 'imu' ? imuCalibration(state) : generalSettings(state)}`;
}

// General tab: everything Settings showed before the IMU Calibration tab existed.
function generalSettings(state) {
  const hw = state.hardware?.hardware, camera = hw?.camera || {}, matching = state.catalog.filter(c => `${c.method} ${c.category}`.toLowerCase().includes(state.catalogSearch.toLowerCase()));
  return `<div class="settings-layout">
        <section class="settings-primary">
        <section class="panel">${panelHead('Your connection', 'One robot. One workspace.', icon('network'))}<div class="settings-info">
        <div>
        <span class="eyebrow">SELECTED ROBOT</span>
        <strong>${esc(state.robot?.model || 'No robot selected')}</strong>
        <small>${esc(state.demo ? 'Preview workspace · no physical connection' : state.robot?.ip || 'Discover a robot on your LAN')}</small>
        </div>
        <button class="button" data-op="connect">Change robot ${icon('arrow')}</button>
        </div>
        <p class="inline-note">Board connection (USB or UART/GPIO) is set in its own panel below.</p>
        </section>
        ${boardPanel(state)}
        <section class="panel">${panelHead('Hardware that fits', 'Settings exposed by the robot API.')}<div class="health-row">
        <span>Configured bus servo count</span>
        <strong>${count(state) || '—'}</strong>
        </div>
        <p class="inline-note">The servo count is edited in one place: <a href="/status/servo-count" data-nav="status" data-status-tab="servo-count">Status → Servo count ↗</a></p>
        <div class="form-divider">
        </div>
        <form id="camera-config-form">
        <div class="settings-fields">
        <label class="field">Camera source<select id="camera-source">
        <option value="usb" ${camera.backend !== 'csi' ? 'selected' : ''}>USB camera</option>
        <option value="csi" ${camera.backend === 'csi' ? 'selected' : ''}>CSI ribbon camera</option>
        </select>
        </label>
        <label class="field">Frames per second<input id="camera-fps" type="number" min="1" max="120" value="${camera.fps || 30}">
        </label>
        <label class="field">Width<input id="camera-width" type="number" min="16" max="8192" step="2" value="${camera.width || 640}">
        </label>
        <label class="field">Height<input id="camera-height" type="number" min="16" max="8192" step="2" value="${camera.height || 480}">
        </label>
        </div>
        <button class="button" type="submit" ${disabled(state, 'SetCameraConfig')}>Save camera settings</button>
        <span class="form-note">Close the preview before changing camera settings.</span>
        </form>
        </section>
        <section class="panel">${panelHead('AI connections', 'Update keys without displaying existing credentials.')}<form id="ai-key-form">
        <div class="settings-fields">
        <label class="field">Language model API key<input id="llm-key" type="password" autocomplete="new-password" placeholder="Enter a new key">
        </label>
        <label class="field">Vision model API key<input id="vllm-key" type="password" autocomplete="new-password" placeholder="Enter a new key">
        </label>
        </div>
        <button class="button" type="submit" ${disabled(state, 'SetLLMKey')}>Update entered keys</button>
        <span class="form-note">Keys are never saved in browser storage or the activity log.</span>
        </form>
        </section>
        </section>
        <aside class="settings-side">
        <section class="panel">${panelHead('Your workspace', 'Personal, local and yours.')}<div class="health-row">
        <span>Saved poses & shortcuts</span>
        <strong>${state.records.length}</strong>
        </div>
        <button class="button full" data-op="export-workspace">${icon('download')} Export workspace</button>
        <p class="inline-note">Downloads your saved poses and action shortcuts as JSON. Robot credentials are not included.</p>
        </section>
        <section class="panel api-panel">${panelHead('API coverage', `${state.catalog.length} registered methods`)}<div class="api-summary">
        <strong>${state.catalog.filter(c => hasCommand(state.catalog, c.method, state.hardware)).length}<span>in catalog / compatible profile</span>
        </strong>${icon('chip')}</div>
        <label class="search-field">${icon('target')}<input id="catalog-search" value="${esc(state.catalogSearch)}" placeholder="Find an API…" aria-label="Find an API">
        </label>
        <div class="catalog-list">${matching.map(c => `<div class="catalog-item">
        <div>
        <strong>${esc(c.method)}</strong>
        <span>${esc(c.category)} · ${c.readOnly ? 'Query' : 'Write'}${c.sensitive ? ' · Sensitive' : ''}</span>
        </div>
        <span class="api-state ${capability(c.method, state.catalog, state.hardware)}" title="${capability(c.method, state.catalog, state.hardware)}">${icon(capability(c.method, state.catalog, state.hardware) === 'available' ? 'check' : 'info')}</span>
        </div>`).join('')}</div>
        <p class="inline-note">Catalog support is not a live execution test. The driver still checks each command against the connected hardware.</p>
        </section>
        ${feedbackPanel(state)}
        </aside>
        </div>`;
}
