// Status -> Positions: Servo Workspace panel (HTML only). Logic:
// controls/servo-workspace.mjs. Clicks and inputs: app.js (data-op / data-ws-*).
// Every write is one API V2 command; nothing here polls.
import { esc, servoNames } from '../ui-core.mjs';
import { tag } from '../shared/view-helpers.mjs';
import { PULSE, DURATION, ASSEMBLY_DURATION, RESULT_STATES, ASSEMBLY_WARNING, freshWorkspace, perIdValue } from '../controls/servo-workspace.mjs';

const pad = id => String(id).padStart(2, '0');
const PHASE_TAG = {
  idle: ['Ready', 'neutral'], sending: ['Sending…', 'neutral'], done: ['Sent', 'green'],
  error: ['Not applied', ''], unknown: ['Outcome unknown', 'amber']
};
const MESSAGE_CLASS = { sending: '', done: 'ok', error: 'error', unknown: 'rejected' };

// Session reasons meaning the gateway itself was started without API V2 browser sessions.
const GATEWAY_WITHOUT_SESSIONS = ['sessions_unavailable'];

// options: { supported: boolean, v2: boolean, ready: boolean }
// Selecting IDs and typing pulses sends nothing, so it works as soon as a real robot
// with the commands is connected. The four write buttons also need API V2 (`v2`).
export function servoWorkspacePanel(state, { supported = true, v2 = true, ready = true } = {}) {
  const ws = state.servoWorkspace || freshWorkspace();
  const count = Number.isInteger(state.hardware?.servo_count) ? state.hardware.servo_count : 0;
  const ids = Array.from({ length: count }, (_, index) => index + 1);
  const sending = ws.phase === 'sending';
  const editable = ready && supported && !sending && !state.busy;
  const usable = editable && v2;
  const edit = editable ? '' : 'disabled';
  const off = usable ? '' : 'disabled';
  const selected = new Set(ws.selected);
  const noSelection = !ws.selected.length ? 'disabled' : '';
  const [phaseText, tone] = PHASE_TAG[ws.phase] || PHASE_TAG.idle;
  const gatewayHint = GATEWAY_WITHOUT_SESSIONS.includes(state.apiSession?.reason)
    ? ' This gateway was started without API V2 browser sessions: set V2_ENABLED, V2_API_TOKEN, V2_BROWSER_SESSIONS_ENABLED, V2_BROWSER_LOGIN_SECRET and V2_BROWSER_ORIGINS in backend/.env (or also V2_BROWSER_AUTO_LOCALHOST=true for automatic localhost sign-in; see backend/README.md), then restart the gateway.'
    : '';
  const notice = state.demo ? 'The Servo Workspace moves real servos, so it is not available in demo mode.'
    : !ready ? 'Connect a robot to use the Servo Workspace.'
    : !supported ? 'This gateway does not provide the Servo Workspace commands (SetServoPulses, ReleaseServoTorque, ResetServoPose, MoveToAssemblyPose).'
    : !v2 ? `You can select IDs and set pulses now. Moving, releasing or posing servos is sent through API V2 only, so sign in under “API V2 session” below first. Nothing is sent through V1.${gatewayHint}`
    : '';

  const picker = ids.length
    ? `<div class="ws-ids" role="group" aria-label="Select servo IDs">${ids.map(id => {
      const result = ws.results[id];
      return `<button class="ws-id${selected.has(id) ? ' selected' : ''}${result ? ` result-${esc(result.state)}` : ''}" type="button" data-op="servo-ws-toggle" data-id="${id}" aria-pressed="${selected.has(id)}" title="${esc(`ID ${id}: ${servoNames[id - 1] || 'bus servo'}`)}" ${edit}>${pad(id)}</button>`;
    }).join('')}</div>`
    : '<p class="mode-hint">The robot did not report a configured servo count.</p>';

  const perId = ws.mode === 'per-id' && ws.selected.length
    ? `<div class="ws-per-id">${ws.selected.map(id => `<label class="field">ID ${pad(id)}<input type="number" data-ws-pulse="${id}" min="${PULSE.min}" max="${PULSE.max}" step="1" value="${esc(perIdValue(ws, id, state.servoStatus?.byId) ?? '')}" ${edit}></label>`).join('')}</div>`
    : '';

  const results = Object.keys(ws.results).length
    ? `<ol class="ws-results" aria-label="Per-ID result">${Object.entries(ws.results).map(([id, result]) =>
      `<li class="result-${esc(result.state)}"><span class="servo-list-id">ID ${pad(Number(id))}</span><strong>${esc(RESULT_STATES[result.state] || result.state)}</strong>${Number.isInteger(result.pulse) ? `<small>target ${esc(result.pulse)}</small>` : ''}</li>`).join('')}</ol>`
    : '';

  return `<section class="panel ws-panel" aria-labelledby="ws-title">
    <div class="panel-heading"><div><h2 id="ws-title">Servo workspace</h2><p>Move, release or pose bus servos directly. Each button sends one command and is never repeated automatically. Press Refresh above to read measured positions.</p></div>${tag(phaseText, tone)}</div>
    ${notice ? `<p class="status-message disconnected" role="status">${esc(notice)}</p>` : ''}
    <p class="status-warning">Direct servo moves bypass walking and actions. The robot refuses them while a mode, PC movement, action, recovery or IMU calibration owns the body, and stops the joystick service before an accepted move.</p>

    <h3 class="status-subhead">1. Select servo IDs <span class="mode-hint">${esc(ws.selected.length)} selected</span></h3>
    <div class="status-toolbar">
      <button class="button small" type="button" data-op="servo-ws-select-all" ${editable && ids.length ? '' : 'disabled'}>Select all</button>
      <button class="button small" type="button" data-op="servo-ws-clear" ${editable && ws.selected.length ? '' : 'disabled'}>Clear</button>
      <span class="mode-hint">You can also click the cards in the diagram.</span>
    </div>
    ${picker}

    <h3 class="status-subhead">2. Set pulse</h3>
    <div class="ws-mode" role="radiogroup" aria-label="Pulse mode">
      <label class="check-field"><input type="radio" name="ws-mode" value="same" data-ws-field="mode" ${ws.mode === 'same' ? 'checked' : ''} ${edit}> One pulse for every selected ID</label>
      <label class="check-field"><input type="radio" name="ws-mode" value="per-id" data-ws-field="mode" ${ws.mode === 'per-id' ? 'checked' : ''} ${edit}> A pulse per ID (starts from the last measured position)</label>
    </div>
    <div class="setup-form">
      ${ws.mode === 'same' ? `<label class="field">Pulse (ticks)<input type="number" data-ws-field="pulse" min="${PULSE.min}" max="${PULSE.max}" step="1" value="${esc(ws.pulse ?? '')}" ${edit}></label>` : ''}
      <label class="field">Duration (ms)<input type="number" data-ws-field="durationMs" min="${DURATION.min}" max="${DURATION.max}" step="1" value="${esc(ws.durationMs ?? '')}" ${edit}></label>
      <button class="button primary" type="button" data-op="servo-ws-apply" ${usable ? noSelection : 'disabled'}>Move selected</button>
    </div>
    ${perId}
    <p class="inline-note">Pulse ${PULSE.min}–${PULSE.max} ticks, duration ${DURATION.min}–${DURATION.max} ms. All selected IDs are sent in one SetServoPulses command.</p>

    <h3 class="status-subhead">3. Torque and poses</h3>
    <div class="setup-form">
      <button class="button" type="button" data-op="servo-ws-release" ${usable ? noSelection : 'disabled'}>Release torque (selected)</button>
      <button class="button" type="button" data-op="servo-ws-reset" ${off}>Reset initial pose</button>
      <label class="field">Assembly duration (ms)<input type="number" data-ws-field="assemblyDurationMs" min="${ASSEMBLY_DURATION.min}" max="${ASSEMBLY_DURATION.max}" step="1" value="${esc(ws.assemblyDurationMs ?? '')}" ${edit}></label>
      <button class="button danger" type="button" data-op="servo-ws-assembly" ${off}>Assembly pose</button>
    </div>
    <p class="inline-note">Each asks for confirmation first. ${esc(ASSEMBLY_WARNING)}</p>

    ${ws.message ? `<p class="status-message ${MESSAGE_CLASS[ws.phase] ?? ''}" role="status">${esc(ws.message)}</p>` : ''}
    ${results}
  </section>`;
}
