import { connectionNotice } from '../shared/connection-notice.mjs';
// Settings page layout, with four tabs:
//   General          /settings                  connection, hardware, AI keys, workspace, API
//   Board connection /settings/board-connection components/board-communication.mjs
//   Camera           /settings/camera           components/camera-settings.mjs
//   IMU Calibration  /settings/imu-calibration  components/imu-calibration.mjs
// state contains the current robot readings and UI selections from app.js.
// These functions return HTML only. Button data-op values are handled in app.js.
import { icon, esc, hasCommand, capability, settingsTabs } from '../ui-core.mjs';
import { disabled, count, panelHead } from '../shared/view-helpers.mjs';
import { imuCalibration } from '../components/imu-calibration.mjs';
import { feedbackPanel } from '../components/feedback-panel.mjs';
import { boardPanel } from '../components/board-communication.mjs';
import { cameraPanel } from '../components/camera-settings.mjs';
import { boardSelectPanel } from '../components/board-select.mjs';
import { apiSessionPanel } from '../components/api-session.mjs';

// Sections of the General tab, shown under "General" in the Settings menu as jump links.
const generalSections = [
  ['settings-connection', 'Connection'], ['settings-hardware', 'Hardware'], ['settings-ai', 'AI keys'], ['settings-api-session', 'API V2 session'],
  ['settings-workspace', 'Export workspace'], ['settings-api', 'API catalog'], ['settings-feedback', 'Robot feedback']
];

export function settings(state) {
  const current = settingsTabs.some(tab => tab.id === state.settingsTab) ? state.settingsTab : 'general';
  // Tabs are real links: they work with the back button, bookmarks and middle-click.
  // Redesign: the tabs sit in a left menu; General lists its sections as in-page links.
  const link = tab => `<a href="${tab.path}" data-nav="settings" data-settings-tab="${tab.id}" class="${tab.id === current ? 'selected' : ''}" ${tab.id === current ? 'aria-current="page"' : ''}>${esc(tab.label)}</a>`;
  const sections = current === 'general' ? `<div class="settings-subnav-sections">${generalSections.map(([id, label]) => `<a href="#${id}">${esc(label)}</a>`).join('')}</div>` : '';
  const menu = `<nav class="settings-tabs settings-subnav" aria-label="Settings sections">${link(settingsTabs[0])}${sections}${settingsTabs.slice(1).map(link).join('')}</nav>`;
  const body = current === 'imu' ? imuCalibration(state)
    : current === 'board' ? `<div class="settings-single">${boardSelectPanel(state)}${boardPanel(state)}</div>`
    : current === 'camera' ? `<div class="settings-single">${cameraPanel(state)}</div>`
    : generalSettings(state);
  return `${connectionNotice(state)}<div class="settings-shell">${menu}<div class="settings-body">${body}</div></div>`;
}

// General tab: everything Settings showed before the IMU Calibration tab existed.
function generalSettings(state) {
  const matching = state.catalog.filter(c => `${c.method} ${c.category}`.toLowerCase().includes(state.catalogSearch.toLowerCase()));
  return `<div class="settings-layout">
        <section class="settings-primary">
        <section class="panel" id="settings-connection">${panelHead('Your connection', 'One robot. One workspace.', icon('network'))}<div class="settings-info">
        <div>
        <span class="eyebrow">SELECTED ROBOT</span>
        <strong>${esc(state.robot?.model || 'No robot selected')}</strong>
        <small>${esc(state.demo ? 'Preview workspace · no physical connection' : state.robot?.ip || 'Discover a robot on your LAN')}</small>
        </div>
        <button class="button" data-op="connect">Change robot ${icon('arrow')}</button>
        </div>
        <p class="inline-note">Board connection (USB or UART/GPIO) and the camera have their own pages: <a href="/settings/board-connection" data-nav="settings" data-settings-tab="board">Board connection ↗</a> · <a href="/settings/camera" data-nav="settings" data-settings-tab="camera">Camera ↗</a></p>
        </section>
        <section class="panel" id="settings-hardware">${panelHead('Hardware that fits', 'Settings exposed by the robot API.')}<div class="health-row">
        <span>Configured bus servo count</span>
        <strong>${count(state) || '—'}</strong>
        </div>
        <p class="inline-note">The servo count is edited in one place: <a href="/status/servo-count" data-nav="status" data-status-tab="servo-count">Diagnostics → Servo count ↗</a></p>
        </section>
        <section class="panel" id="settings-ai">${panelHead('AI connections', 'Update keys without displaying existing credentials.')}<form id="ai-key-form">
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
        ${apiSessionPanel(state)}
        </section>
        <aside class="settings-side">
        <section class="panel" id="settings-workspace">${panelHead('Your workspace', 'Personal, local and yours.')}<div class="health-row">
        <span>Saved poses & shortcuts</span>
        <strong>${state.records.length}</strong>
        </div>
        <button class="button full" data-op="export-workspace">${icon('download')} Export workspace</button>
        <p class="inline-note">Downloads your saved poses and action shortcuts as JSON. Robot credentials are not included.</p>
        </section>
        <section class="panel api-panel" id="settings-api">${panelHead('API coverage', `${state.catalog.length} registered methods`)}<div class="api-summary">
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
        <div class="settings-anchor" id="settings-feedback">${feedbackPanel(state)}</div>
        </aside>
        </div>`;
}
