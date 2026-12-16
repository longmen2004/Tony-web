// Status page layout (HTML only), with three tabs:
//   Positions     /status               measured positions of every configured bus ID
//   Set ID        /status/set-id        isolated single-servo ID change (USB or UART/GPIO)
//   Servo count   /status/servo-count   configured servo count
// Logic: controls/servo-status.mjs, controls/servo-setup.mjs. Clicks: app.js.
import { esc, hasCommand, statusTabs } from '../ui-core.mjs';
import { connectionNotice } from '../shared/connection-notice.mjs';
import { panelHead, tag, ready } from '../shared/view-helpers.mjs';
import { PAGE_STATES, summarize, freshServoStatus } from '../controls/servo-status.mjs';
import { freshSetup } from '../controls/servo-setup.mjs';
import { MAPPING_VERIFIED, servoDiagram, servoList } from '../components/servo-diagram.mjs';
import { servoSetupPanel, servoCountPanel } from '../components/servo-setup.mjs';
import { servoWorkspacePanel } from '../components/servo-workspace.mjs';
import { freshWorkspace } from '../controls/servo-workspace.mjs';
import { apiSessionPanel } from '../components/api-session.mjs';

const TONE = { ok: 'green', loading: 'neutral', idle: 'neutral', busy: 'neutral' };

function positions(state) {
  const view = state.servoStatus;
  const options = workspaceOptions(state);
  const supported = state.demo || hasCommand(state.catalog, 'GetBusServosStatus', state.hardware);
  const phase = supported ? view.phase : 'unsupported';
  const time = view.readAt ? new Date(view.readAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '—';
  const message = !supported ? 'This gateway does not provide GetBusServosStatus.'
    : phase === 'rejected' ? `The robot refused the read: ${view.error}`
    : phase === 'no_response' ? `No response from the robot: ${view.error}`
    : phase === 'disconnected' ? 'The robot is disconnected. Reconnect it, then press Refresh.'
    : phase === 'unsupported' ? `The robot software does not support addressed position reads: ${view.error}`
    : phase === 'error' ? view.error : '';
  return `<section class="panel status-panel-main">
    ${panelHead('Servo positions', 'Measured position read back from each bus servo — not the last commanded target. Read-only.', tag(PAGE_STATES[phase] || phase, TONE[phase] || ''))}
    <div class="status-toolbar">
      <button class="button small" type="button" data-op="servo-status-live" aria-pressed="${view.live}" ${!supported ? 'disabled' : ''}>Live readback: ${view.live ? 'On' : 'Off'}</button>
      <button class="button small" type="button" data-op="servo-status-refresh" ${!supported ? 'disabled' : ''}>Refresh now</button>
      <span class="mode-hint">Last read ${esc(time)}${summarize(view) ? ` · ${esc(summarize(view))}` : ''}${view.retried ? ` · ${view.retried} skipped ID(s) re-read` : ''}</span>
    </div>
    ${message ? `<p class="status-message ${esc(phase)}" role="status">${esc(message)}</p>` : ''}
    <p class="status-message ${MAPPING_VERIFIED ? 'ok' : 'rejected'}"><strong>${MAPPING_VERIFIED ? 'Physical ID mapping verified.' : 'Diagram mapping unverified.'}</strong> ${MAPPING_VERIFIED ? 'The diagram uses the confirmed rear-view layout: IDs 1–8 are the robot’s left side and IDs 9–16 are its right side.' : 'Use the ID list below for exact values.'}</p>
    ${servoDiagram(state)}
    <h3 class="status-subhead">All configured IDs <span class="mode-hint">(1 … ${esc(state.hardware?.servo_count ?? '—')}, labelled by bus ID)</span></h3>
    ${servoList(state)}
    <p class="inline-note">Reads are sequential, not simultaneous, and stop while this page is hidden. The robot refuses reads while a mode or movement is running. Temperature for several servos is not supported by this board; it is shown only by the single-servo diagnostic under Set ID.</p>
  </section>
  ${servoWorkspacePanel(state, options)}
  ${options.ready && options.supported && !options.v2 ? apiSessionPanel(state) : ''}`;
}

// Servo Workspace availability: a real robot whose gateway lists all four
// commands. Selecting IDs needs only that; the writes also need the page on API V2
// (never sent through V1). Without V2 the existing API V2 session panel
// (components/api-session.mjs, v2/session-controller.mjs) is shown under the
// workspace, so the sign-in is on this page instead of a disabled dead end.
export const WORKSPACE_METHODS = ['SetServoPulses', 'ReleaseServoTorque', 'ResetServoPose', 'MoveToAssemblyPose'];
function workspaceOptions(state) {
  return {
    ready: !state.demo && !!ready(state),
    supported: !state.demo && WORKSPACE_METHODS.every(method => hasCommand(state.catalog || [], method, state.hardware)),
    v2: state.servoWorkspaceV2 === true
  };
}

export function status(input) {
  // Works before app.js has created the page state (tests, first render).
  const state = { ...input, servoStatus: input.servoStatus || freshServoStatus(), servoSetup: input.servoSetup || freshSetup(), servoWorkspace: input.servoWorkspace || freshWorkspace() };
  const options = workspaceOptions(state);
  // Diagram cards become ID toggles while IDs can be selected (selecting sends nothing).
  state.servoWorkspaceUsable = options.ready && options.supported && !state.busy && state.servoWorkspace.phase !== 'sending';
  // No robot: every card says "Disconnected" instead of showing old or invented values.
  if (!ready(state)) state.servoStatus = { ...freshServoStatus(), ids: state.servoStatus.ids, phase: 'disconnected', error: 'No robot connected.' };
  const current = statusTabs.some(t => t.id === state.statusTab) ? state.statusTab : 'positions';
  const tabs = `<nav class="settings-tabs" aria-label="Status sections">${statusTabs.map(tab =>
    `<a href="${tab.path}" data-nav="status" data-status-tab="${tab.id}" class="${tab.id === current ? 'selected' : ''}" ${tab.id === current ? 'aria-current="page"' : ''}>${esc(tab.label)}</a>`).join('')}</nav>`;
  const setupSupported = state.demo || (hasCommand(state.catalog, 'GetSingleBusServoStatus', state.hardware) && hasCommand(state.catalog, 'SetBusServoID', state.hardware) && hasCommand(state.catalog, 'GetBoardCommunication', state.hardware));
  const body = current === 'set-id' ? servoSetupPanel(state, { supported: setupSupported })
    : current === 'servo-count' ? servoCountPanel(state, { supported: state.demo || hasCommand(state.catalog, 'SetServoCount', state.hardware) })
    : positions(state);
  return `${connectionNotice(state)}${tabs}${body}`;
}
