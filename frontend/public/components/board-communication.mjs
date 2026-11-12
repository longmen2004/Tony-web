// Settings → General: Pi ↔ servo drive board connection (HTML only; clicks in app.js).
// Pi contract: pi_pc_movement/BOARD_COMMUNICATION_API.md.
//   active      the connection the running robot program opened at start
//   configured  the saved choice, used after the robot programs restart
// Saving does not switch the open connection; restart the programs (not the Pi).
import { esc, hasCommand } from '../ui-core.mjs';
import { panelHead, tag, ready } from '../shared/view-helpers.mjs';

export const CHANNELS = [
  { id: 'usb', label: 'USB', detail: 'USB HID · /dev/hiwonder-bus · no UART baud rate' },
  { id: 'gpio', label: 'UART / GPIO', detail: 'Pi UART /dev/ttyAMA0 · 9600 baud (GPIO14 TX, GPIO15 RX, GND)' }
];

export function describeLink(link) {
  if (!link) return '—';
  const name = link.channel === 'usb' ? 'USB HID' : link.channel === 'gpio' ? 'UART / GPIO' : String(link.channel || '?');
  const speed = link.channel === 'usb' ? 'no UART baud rate' : Number.isFinite(link.baudrate) ? `${link.baudrate} baud` : 'baud —';
  return `${name} · ${link.port || '—'} · ${speed}`;
}

function linkRows(title, link) {
  return `<div class="board-link"><span class="eyebrow">${title}</span><strong>${esc(describeLink(link))}</strong>
    <small>Device node ${link ? link.device_present === null ? 'not reported' : link.device_present ? 'present' : '<b>missing</b>' : '—'} · ${link?.connection_verified ? 'board answered' : 'not a board response check'}</small></div>`;
}

export function boardPanel(state) {
  const supported = state.demo || (hasCommand(state.catalog, 'GetBoardCommunication', state.hardware) && hasCommand(state.catalog, 'SetBoardCommunication', state.hardware));
  const view = state.board || {};
  const data = view.data;
  const choice = view.draft || data?.configured?.channel || 'usb';
  const off = !ready(state) || state.busy || !supported || !data;
  return `<section class="panel board-panel">${panelHead('Board connection', 'How the Raspberry Pi talks to the servo drive board.', data ? tag(data.restart_required ? 'Restart required' : 'In use = saved', data.restart_required ? '' : 'green') : '')}
    ${!supported ? '<p class="mode-hint">This gateway does not provide GetBoardCommunication / SetBoardCommunication.</p>' : ''}
    ${view.error ? `<p class="mode-hint timing-error" role="alert">${esc(view.error)}</p>` : ''}
    ${supported && !data && !view.error ? '<p class="mode-hint">Reading the board connection…</p>' : ''}
    ${data ? `<div class="board-links">${linkRows('ACTIVE · IN USE NOW', data.active)}${linkRows('SAVED · USED AFTER RESTART', data.configured)}</div>` : ''}
    ${data?.restart_required ? `<p class="board-restart" role="status"><strong>The saved choice is not in use yet.</strong> Reconnect the board cable for ${esc(describeLink(data.configured))}, then restart the robot programs. Restart program restarts TonyPi and stops the joystick service; the gamepad service starts again with the saved connection the next time you start Gamepad control. The Raspberry Pi itself is not restarted.
      <button class="button small" type="button" data-op="confirm-restart" ${!ready(state) || state.busy ? 'disabled' : ''}>Restart program</button></p>` : ''}
    <fieldset class="board-choice" ${off ? 'disabled' : ''}><legend>Connection to use after the next restart</legend>
      ${CHANNELS.map(item => `<label><input type="radio" name="board-channel" value="${item.id}" ${choice === item.id ? 'checked' : ''}> <strong>${esc(item.label)}</strong> <small>${esc(item.detail)}</small></label>`).join('')}
    </fieldset>
    <div class="mode-button-row"><button class="button primary" type="button" data-op="board-save" ${off ? 'disabled' : ''}>Save connection</button><button class="button" type="button" data-op="board-load" ${!ready(state) || state.busy || !supported ? 'disabled' : ''}>Refresh</button></div>
    <p class="inline-note">Saving only stores the choice (other robot settings are kept). The robot refuses it while moving or while a mode is loaded — press Stop on the Control page first. A present device node is not proof that the board answers. Software cannot check the GPIO wiring.</p>
  </section>`;
}
