// Settings → General: Pi ↔ servo drive board connection (HTML only; clicks in app.js).
// Pi contract: pi_pc_movement/BOARD_COMMUNICATION_API.md.
//   active      the connection the running robot program opened at start
//   configured  the saved choice, used after the robot programs restart
// Saving does not switch the open connection; restart the programs (not the Pi).
import { esc, hasCommand } from '../ui-core.mjs';
import { panelHead, tag, ready } from '../shared/view-helpers.mjs';

export function describeLink(link) {
  if (!link) return '—';
  const channel = link.transport || link.channel;
  const name = channel === 'usb' ? 'USB' : channel === 'gpio' ? 'GPIO UART' : String(channel || '?');
  const speed = channel === 'usb' ? 'no UART baud rate' : Number.isFinite(link.baudrate) ? `${link.baudrate} baud` : 'baud set by driver';
  return `${name} · ${link.port || '—'} · ${speed}`;
}

function linkRows(title, link) {
  return `<div class="board-link"><span class="eyebrow">${title}</span><strong>${esc(describeLink(link))}</strong>
    <small>Device node ${link ? link.device_present === null ? 'not reported' : link.device_present ? 'present' : '<b>missing</b>' : '—'} · ${link?.connection_verified ? 'board answered' : 'not a board response check'}</small></div>`;
}

export function boardPanel(state) {
  const modern = hasCommand(state.catalog, 'GetServoBoardConfig', state.hardware) && hasCommand(state.catalog, 'SetServoBoardConfig', state.hardware);
  const legacy = hasCommand(state.catalog, 'GetBoardCommunication', state.hardware) && hasCommand(state.catalog, 'SetBoardCommunication', state.hardware);
  const supported = state.demo || modern || legacy;
  const view = state.board || {};
  const data = view.data;
  return `<section class="panel board-panel">${panelHead('Board connection', 'How the Raspberry Pi talks to the servo drive board.', data ? tag(data.restart_required ? 'Restart required' : 'In use = saved', data.restart_required ? '' : 'green') : '')}
    ${!supported ? '<p class="mode-hint">This gateway does not provide the servo-board configuration API.</p>' : ''}
    ${view.error ? `<p class="mode-hint timing-error" role="alert">${esc(view.error)}</p>` : ''}
    ${supported && !data && !view.error ? '<p class="mode-hint">Reading the board connection…</p>' : ''}
    ${data ? `<div class="board-links">${linkRows('ACTIVE · IN USE NOW', data.active)}${linkRows('SAVED · USED AFTER RESTART', data.configured)}</div>` : ''}
    ${data?.restart_required ? `<p class="board-restart" role="status"><strong>The saved choice is not in use yet.</strong> Reconnect the board cable for ${esc(describeLink(data.configured))}, then restart the robot programs. Restart program restarts TonyPi and stops the joystick service; the gamepad service starts again with the saved connection the next time you start Gamepad control. The Raspberry Pi itself is not restarted.
      <button class="button small" type="button" data-op="confirm-restart" ${!ready(state) || state.busy ? 'disabled' : ''}>Restart program</button></p>` : ''}
    <p class="inline-note">The selector above owns the board and transport. Saving stores both for the next robot-program start. A detected device node alone is not proof that the board answered.</p>
  </section>`;
}
