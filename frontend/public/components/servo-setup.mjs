// Status → Set ID and Status → Servo count (HTML only; app.js handles data-op clicks).
import { esc } from '../ui-core.mjs';
import { panelHead, tag } from '../shared/view-helpers.mjs';
import { CHECKS } from '../controls/servo-setup.mjs';

const CHECK_LABEL = { ok: '✓', fail: '✗', running: '…' };
const fmt = (value, unit = '') => (value === null || value === undefined ? '—' : `${esc(value)}${unit}`);
const range = value => (Array.isArray(value) && value.length === 2 ? `${esc(value[0])}–${esc(value[1])}` : '—');

function diagnostic(diag) {
  if (!diag) return '';
  const rows = [
    ['ID', fmt(diag.id)],
    ['Position', fmt(diag.position_ticks, ' ticks')],
    ['Temperature', fmt(diag.temperature_c, ' °C')],
    ['Voltage', diag.voltage_mv === null || diag.voltage_mv === undefined ? '—' : `${(diag.voltage_mv / 1000).toFixed(2)} V`],
    ['Offset', fmt(diag.offset_ticks, ' ticks')],
    ['Position limits', `${range(diag.position_limits_ticks)} ticks`],
    ['Voltage limits', Array.isArray(diag.voltage_limits_mv) ? `${(diag.voltage_limits_mv[0] / 1000).toFixed(1)}–${(diag.voltage_limits_mv[1] / 1000).toFixed(1)} V` : '—'],
    ['Temperature limit', fmt(diag.temperature_limit_c, ' °C')],
    ['Read at', Number.isFinite(diag.sampled_at) ? new Date(diag.sampled_at * 1000).toLocaleTimeString() : '—']
  ];
  const unsupported = Array.isArray(diag.unsupported) && diag.unsupported.length ? `<p class="mode-hint">Not supported by this diagnostic: ${esc(diag.unsupported.join(', '))}.</p>` : '';
  return `<div class="setup-diag">${rows.map(([name, value]) => `<div class="health-row"><span>${name}</span><strong>${value}</strong></div>`).join('')}</div>${unsupported}`;
}

export function servoSetupPanel(state, { supported }) {
  const s = state.servoSetup;
  const ready = s.phase === 'ready' && s.epoch === state.epoch;
  const working = s.phase === 'checking' || s.phase === 'writing';
  const offline = !(state.demo || (state.robot?.status === 'online' && state.hardware));
  const result = s.result ? `<p class="setup-result ${esc(s.result.kind)}" role="status">${esc(s.result.text)}</p>` : '';
  return `<section class="panel setup-panel">${panelHead('Set servo ID', 'One isolated bus servo, over USB or UART/GPIO.', tag(ready ? 'Ready to edit' : working ? 'Working…' : 'Locked', ready ? 'green' : 'neutral'))}
    <ol class="setup-steps">
      <li>Stop the robot mode first (Control → Stop). The robot refuses diagnostics while a mode runs.</li>
      <li>Disconnect every other bus servo, so <strong>exactly one</strong> servo is connected to the controller.</li>
      <li>Press <strong>Get Status</strong>. The checks below run; editing unlocks only if all pass.</li>
    </ol>
    <p class="inline-note">The board cannot count connected servos, so a reply does not prove only one is connected — your confirmation is required. IDs 0–253 are allowed; 254 (broadcast) is not. This changes the servo's saved ID, not the website's joint labels or the robot's action files.</p>
    <ul class="setup-checks">${CHECKS.map(([key, label]) => `<li class="${esc(s.checks[key] || 'pending')}"><span aria-hidden="true">${CHECK_LABEL[s.checks[key]] || '○'}</span>${esc(label)}</li>`).join('')}</ul>
    <div class="mode-button-row"><button class="button primary" type="button" data-op="setup-get-status" ${offline || working || !supported ? 'disabled' : ''}>Get Status</button>
      ${supported ? '' : '<span class="mode-hint">This gateway or robot does not provide the single-servo setup requests.</span>'}</div>
    ${s.error ? `<p class="setup-result refused" role="alert">${esc(s.error)}</p>` : ''}
    ${s.notice ? `<p class="mode-hint">${esc(s.notice)}</p>` : ''}
    ${diagnostic(ready ? s.diag : null)}
    <form id="servo-id-form" class="setup-form">
      <label class="field">Current ID<input id="setup-current-id" type="number" min="0" max="253" step="1" value="${ready ? esc(s.currentId) : ''}" ${ready && s.phase !== 'writing' ? '' : 'disabled'}></label>
      <label class="field">New ID<input id="setup-new-id" type="number" min="0" max="253" step="1" value="${ready && Number.isInteger(s.newId) ? esc(s.newId) : ''}" ${ready && s.phase !== 'writing' ? '' : 'disabled'} placeholder="0–253"></label>
      <button class="button primary" type="submit" ${ready && s.phase !== 'writing' ? '' : 'disabled'}>${s.phase === 'writing' ? 'Writing…' : 'Set ID'}</button>
    </form>
    ${result}
    <p class="inline-note">Set ID is sent once. If the result is uncertain it is not repeated: press Get Status to read the actual ID. When you reconnect the other servos, make sure every ID is unique.</p>
  </section>`;
}

export function servoCountPanel(state, { supported }) {
  const count = state.hardware?.servo_count;
  const offline = !(state.demo || (state.robot?.status === 'online' && state.hardware));
  return `<section class="panel setup-panel">${panelHead('Configured servo count', 'How many bus IDs (1 … count) the robot uses.')}
    <div class="health-row"><span>Saved on the robot</span><strong>${Number.isInteger(state.servoCount) ? state.servoCount : Number.isInteger(count) ? count : '—'}</strong></div>
    <form id="servo-count-form" class="inline-form">
      <label class="field">Bus servo count<input id="servo-count-setting" type="number" min="1" max="253" step="1" required value="${Number.isInteger(state.servoCount) ? state.servoCount : count || 16}"></label>
      <button class="button" type="submit" ${offline || state.busy || !supported ? 'disabled' : ''}>Save count</button>
      <button class="button subtle" type="button" data-op="servo-count-load" ${offline || state.busy ? 'disabled' : ''}>Read from robot</button>
    </form>
    <p class="inline-note">Allowed: 1–253 (checked by the robot). This is the configured count, not a discovery of connected servos, and it does not assign IDs. Bulk servo commands and the Status page use IDs 1 … count. Hardware and action files must match. The robot refuses the change while it is moving.</p>
  </section>`;
}
