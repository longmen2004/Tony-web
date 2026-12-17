import { connectionNotice } from '../shared/connection-notice.mjs';
// Settings page layout, with four tabs:
//   General          /settings                  connection, hardware, AI keys, workspace, API
//   Board connection /settings/board-connection components/board-communication.mjs
//   Camera           /settings/camera           components/camera-settings.mjs
//   IMU Calibration  /settings/imu-calibration  components/imu-calibration.mjs
// state contains the current robot readings and UI selections from app.js.
// These functions return HTML only. Button data-op values are handled in app.js.
import { icon, esc, settingsTabs } from '../ui-core.mjs';
import { panelHead } from '../shared/view-helpers.mjs';
import { imuCalibration } from '../components/imu-calibration.mjs';
import { boardPanel } from '../components/board-communication.mjs';
import { cameraPanel } from '../components/camera-settings.mjs';
import { boardSelectPanel } from '../components/board-select.mjs';
// Kept in the served module graph for compatibility with older saved pages. General now
// intentionally renders only Your connection.
import '../components/feedback-panel.mjs';
import '../components/api-session.mjs';

// Sections of the General tab, shown under "General" in the Settings menu as jump links.
const generalSections = [['settings-connection', 'Your connection']];

export function settings(state) {
  const current = settingsTabs.some(tab => tab.id === state.settingsTab) ? state.settingsTab : 'general';
  // Tabs are real links: they work with the back button, bookmarks and middle-click.
  // Redesign: the tabs sit in a left menu; General lists its sections as in-page links.
  const link = tab => `<a href="${tab.path}" data-nav="settings" data-settings-tab="${tab.id}" class="${tab.id === current ? 'selected' : ''}" ${tab.id === current ? 'aria-current="page"' : ''}>${esc(tab.label)}</a>`;
  const sections = current === 'general' ? `<div class="settings-subnav-sections">${generalSections.map(([id, label]) => `<a href="#${id}">${esc(label)}</a>`).join('')}</div>` : '';
  const menu = `<nav class="settings-tabs settings-subnav" aria-label="Settings sections">${link(settingsTabs[0])}${sections}${settingsTabs.slice(1).map(link).join('')}<a href="/actions/pose-designer" data-nav="actions" data-actions-tab="pose-designer">Pose Designer</a></nav>`;
  const body = current === 'imu' ? imuCalibration(state)
    : current === 'board' ? `<div class="settings-single">${boardSelectPanel(state)}${boardPanel(state)}</div>`
    : current === 'camera' ? `<div class="settings-single">${cameraPanel(state)}</div>`
    : generalSettings(state);
  return `${connectionNotice(state)}<div class="settings-shell">${menu}<div class="settings-body">${body}</div></div>`;
}

// General tab: everything Settings showed before the IMU Calibration tab existed.
function generalSettings(state) {
  return `<div class="settings-single">
        <section class="panel" id="settings-connection">${panelHead('Your connection', 'One robot. One workspace.', icon('network'))}<div class="settings-info">
        <div>
        <span class="eyebrow">SELECTED ROBOT</span>
        <strong>${esc(state.robot?.model || 'No robot selected')}</strong>
        <small>${esc(state.demo ? 'Preview workspace · no physical connection' : state.robot?.ip || 'Discover a robot on your LAN')}</small>
        </div>
        <button class="button" data-op="connect">Change robot ${icon('arrow')}</button>
        </div>
        <p class="inline-note">More tools: <a href="/settings/board-connection" data-nav="settings" data-settings-tab="board">Board connection ↗</a> · <a href="/settings/camera" data-nav="settings" data-settings-tab="camera">Camera ↗</a> · <a href="/settings/imu-calibration" data-nav="settings" data-settings-tab="imu">IMU Calibration ↗</a> · <a href="/actions/pose-designer" data-nav="actions" data-actions-tab="pose-designer">Pose Designer ↗</a></p>
        </section>
        </div>`;
}
