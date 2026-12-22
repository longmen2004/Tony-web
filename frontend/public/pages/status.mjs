// Status (Diagnostics) page layout (HTML only), with two focused tabs:
//   Positions     /status               detailed read-only table of measured positions & offsets
//   Joint Test    /status/joint-test    shared Move joints sliders + Servo workspace (Assembly pose / repair)
// (Servo count moved to Settings -> Board connection; Set servo ID moved to Settings -> Servo Setup.)
// Logic: controls/servo-status.mjs. Clicks: app.js.
import { esc, hasCommand, statusTabs } from '../ui-core.mjs';
import { connectionNotice } from '../shared/connection-notice.mjs';
import { panelHead, tag, ready } from '../shared/view-helpers.mjs';
import { PAGE_STATES, summarize, freshServoStatus } from '../controls/servo-status.mjs';
import { MAPPING_VERIFIED, servoDiagnosticsTable, servoIdReferenceMap } from '../components/servo-diagram.mjs';
import { servoWorkspacePanel } from '../components/servo-workspace.mjs';
import { jointMoveTable } from '../components/joint-move-table.mjs';
import { freshWorkspace } from '../controls/servo-workspace.mjs';
import { apiSessionPanel } from '../components/api-session.mjs';

const TONE = { ok: 'green', loading: 'neutral', idle: 'neutral', busy: 'neutral' };

function positions(state) {
  const view = state.servoStatus;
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
    ${panelHead('Servo positions', '', tag(PAGE_STATES[phase] || phase, TONE[phase] || ''))}
    <div class="status-toolbar">
      <button class="button small" type="button" data-op="servo-status-refresh" ${!supported ? 'disabled' : ''}>Refresh</button>
      <span class="mode-hint ov-num">Last read ${esc(time)}${summarize(view) ? ` · ${esc(summarize(view))}` : ''}${view.retried ? ` · ${view.retried} skipped ID(s) re-read` : ''}</span>
    </div>
    ${message ? `<p class="status-message ${esc(phase)}" role="status">${esc(message)}</p>` : ''}
    <div class="diag-pos-layout">
      ${servoIdReferenceMap()}
      ${servoDiagnosticsTable(state)}
    </div>
    <p class="inline-note">Reads are sequential, not simultaneous, and stop while this page is hidden. The robot refuses reads while a mode or movement is running. Temperature for several servos is not supported by this board; it is shown only by the single-servo diagnostic under Settings → Servo Setup.</p>
  </section>`;
}

function jointTest(state) {
  const options = workspaceOptions(state);
  const jt = state.jointTest || { viewFilter: 'all', jogMode: false, pairMode: 'off' };
  const connected = ready(state);
  return `<section class="panel">
    ${panelHead('Move joints', 'Individual or paired joint sliders, − / + buttons, and pulse entry. Turn Move joints ON to unlock movement.', tag(jt.jogMode ? 'Unlocked' : 'Locked', jt.jogMode ? 'amber' : 'neutral'))}
    ${jointMoveTable(state, {
      context: 'diagnostics',
      viewFilter: jt.viewFilter,
      jogMode: jt.jogMode,
      pairMode: jt.pairMode || 'off',
      disabled: !connected || state.busy
    })}
  </section>
  ${servoWorkspacePanel(state, options)}
  ${options.ready && options.supported && !options.v2 ? apiSessionPanel(state) : ''}`;
}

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
  const state = { ...input, servoStatus: input.servoStatus || freshServoStatus(), servoWorkspace: input.servoWorkspace || freshWorkspace() };
  const options = workspaceOptions(state);
  const current = statusTabs.some(t => t.id === state.statusTab) ? state.statusTab : 'positions';
  state.servoWorkspaceUsable = current === 'joint-test' && options.ready && options.supported && !state.busy && state.servoWorkspace.phase !== 'sending';
  if (!ready(state)) state.servoStatus = { ...freshServoStatus(), ids: state.servoStatus.ids, phase: 'disconnected', error: 'No robot connected.' };
  const tabs = `<nav class="settings-tabs" aria-label="Status sections">${statusTabs.map(tab =>
    `<a href="${tab.path}" data-nav="status" data-status-tab="${tab.id}" class="${tab.id === current ? 'selected' : ''}" ${tab.id === current ? 'aria-current="page"' : ''}>${esc(tab.label)}</a>`).join('')}</nav>`;
  const body = current === 'joint-test' ? jointTest(state) : positions(state);
  return `${connectionNotice(state)}${tabs}${body}`;
}
