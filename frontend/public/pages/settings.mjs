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

const BOARD_TABS = ['board', 'servo-setup'];
const CALIBRATION_TABS = ['imu', 'joint-calibration', 'stand-pitch'];

export function settings(state) {
  const current = settingsTabs.some(tab => tab.id === state.settingsTab) ? state.settingsTab : 'general';
  const link = tab => `<a href="${tab.path}" data-nav="settings" data-settings-tab="${tab.id}" class="${tab.id === current ? 'selected' : ''}" ${tab.id === current ? 'aria-current="page"' : ''}>${esc(tab.label)}</a>`;
  const groupIds = BOARD_TABS.includes(current) ? BOARD_TABS : CALIBRATION_TABS.includes(current) ? CALIBRATION_TABS : null;
  const groupTabs = groupIds ? settingsTabs.filter(t => groupIds.includes(t.id)) : [];
  const topTabs = groupTabs.length ? `<nav class="settings-tabs" aria-label="Section tabs">${groupTabs.map(link).join('')}</nav>` : '';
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
  return `${connectionNotice(state)}${topTabs}<div class="settings-body">${body}</div>`;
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
        </section>
        </div>`;
}
