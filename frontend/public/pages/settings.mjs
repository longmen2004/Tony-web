import { connectionNotice } from '../shared/connection-notice.mjs';
// Settings page layout, with six tabs:
//   General           /settings                    connection
//   Board connection  /settings/board-connection   board select, USB/UART channel & Servo count
//   Camera            /settings/camera             components/camera-settings.mjs
//   IMU Calibration   /settings/imu-calibration    components/imu-calibration.mjs
//   Joint Calibration /settings/joint-calibration  components/joint-calibration.mjs
//   Servo Setup       /settings/servo-setup        isolated single-servo ID setup
// state contains the current robot readings and UI selections from app.js.
// These functions return HTML only. Button data-op values are handled in app.js.
import { icon, esc, hasCommand, settingsTabs } from '../ui-core.mjs';
import { panelHead } from '../shared/view-helpers.mjs';
import { imuCalibration } from '../components/imu-calibration.mjs';
import { jointCalibration } from '../components/joint-calibration.mjs';
import { standPitchCalibration } from '../components/stand-pitch-calibration.mjs';
import { boardPanel } from '../components/board-communication.mjs';
import { cameraPanel } from '../components/camera-settings.mjs';
import { boardSelectPanel } from '../components/board-select.mjs';
import { servoSetupPanel, servoCountPanel } from '../components/servo-setup.mjs';
import { freshSetup } from '../controls/servo-setup.mjs';
// Kept in the served module graph for compatibility with older saved pages. General now
// intentionally renders only Your connection.
import '../components/feedback-panel.mjs';
import '../components/api-session.mjs';

// Sections of the General tab, shown under "General" in the Settings menu as jump links.
const generalSections = [['settings-connection', 'Your connection']];

export function settings(state) {
  const current = settingsTabs.some(tab => tab.id === state.settingsTab) ? state.settingsTab : 'general';
  // Tabs are real links: they work with the back button, bookmarks and middle-click.
  const link = tab => `<a href="${tab.path}" data-nav="settings" data-settings-tab="${tab.id}" class="${tab.id === current ? 'selected' : ''}" ${tab.id === current ? 'aria-current="page"' : ''}>${esc(tab.label)}</a>`;
  const sections = current === 'general' ? `<div class="settings-subnav-sections">${generalSections.map(([id, label]) => `<a href="#${id}">${esc(label)}</a>`).join('')}</div>` : '';
  const menu = `<nav class="settings-tabs settings-subnav" aria-label="Settings sections">${link(settingsTabs[0])}${sections}${settingsTabs.slice(1).map(link).join('')}</nav>`;
  const catalog = state.catalog || [];
  const countSupported = state.demo || hasCommand(catalog, 'SetServoCount', state.hardware);
  const setupSupported = state.demo || (hasCommand(catalog, 'GetSingleBusServoStatus', state.hardware) && hasCommand(catalog, 'SetBusServoID', state.hardware) && hasCommand(catalog, 'GetBoardCommunication', state.hardware));
  const body = current === 'imu' ? imuCalibration(state)
    : current === 'joint-calibration' ? jointCalibration(state)
    : current === 'stand-pitch' ? standPitchCalibration(state)
    : current === 'servo-setup' ? `<div class="settings-single">${servoSetupPanel({ ...state, servoSetup: state.servoSetup || freshSetup() }, { supported: setupSupported })}</div>`
    : current === 'board' ? `<div class="settings-single">${boardSelectPanel(state)}${boardPanel(state)}${servoCountPanel(state, { supported: countSupported })}</div>`
    : current === 'camera' ? `<div class="settings-single">${cameraPanel(state)}</div>`
    : generalSettings(state);
  return `${connectionNotice(state)}<div class="settings-shell">${menu}<div class="settings-body">${body}</div></div>`;
}

// General tab: connection overview and quick links to Settings sub-tabs.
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
        <p class="inline-note">More tools: <a href="/settings/board-connection" data-nav="settings" data-settings-tab="board">Board connection ↗</a> · <a href="/settings/camera" data-nav="settings" data-settings-tab="camera">Camera ↗</a> · <a href="/settings/imu-calibration" data-nav="settings" data-settings-tab="imu">IMU Calibration ↗</a> · <a href="/settings/joint-calibration" data-nav="settings" data-settings-tab="joint-calibration">Joint Calibration ↗</a> · <a href="/settings/stand-pitch-calibration" data-nav="settings" data-settings-tab="stand-pitch">Stand Pitch Calibration ↗</a> · <a href="/settings/servo-setup" data-nav="settings" data-settings-tab="servo-setup">Servo Setup ↗</a></p>
        </section>
        </div>`;
}
