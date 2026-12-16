// Settings → Board connection: "Choose the controller board" (redesign 2026-11, slide 09D).
// HTML only; clicks in app.js (data-op board-pick / board-choice-save / board-choice-discard).
// Frontend only: the choice stays in this browser until the Pi offers an API for it.
import { esc } from '../ui-core.mjs';
import { panelHead, tag, ready } from '../shared/view-helpers.mjs';
import { BOARD_MAKERS, boardCatalog, boardDraft, boardProfile, boardTransport } from '../controls/board-choice.mjs';

function card(board, selected, saved) {
  const picked = selected === board.id;
  return `<button type="button" role="radio" aria-checked="${picked}" class="board-card${picked ? ' picked' : ''}" data-op="board-pick" data-board="${esc(board.id)}">
    <span class="board-photo"><img src="${esc(board.image)}" alt="" loading="lazy"></span>
    ${saved ? '<span class="board-flag">Saved on robot</span>' : ''}${picked ? '<span class="board-check" aria-hidden="true">✓</span>' : ''}
    <span class="board-body"><small>${esc(BOARD_MAKERS.find(m => m.id === board.maker)?.label || board.maker)}</small><strong>${esc(board.name)}</strong>
      <span class="board-tags">${board.tags.map(t => `<span>${esc(t)}</span>`).join('')}</span></span>
  </button>`;
}

export function boardSelectPanel(state) {
  const boards = boardCatalog(state.board?.data), draft = boardDraft(state);
  const current = boardProfile(state), transport = boardTransport(state);
  const saved = state.board?.data?.configured?.board;
  const groups = BOARD_MAKERS.map(maker => ({ maker, boards: boards.filter(b => b.maker === maker.id) })).filter(g => g.boards.length);
  const result = state.board?.test;
  const unavailable = current && current.driver_available === false;
  const locked = !ready(state) || state.busy || state.board?.testing;
  return `<section class="panel board-select" aria-labelledby="board-select-title">
    ${panelHead('<span id="board-select-title">Controller board</span>', 'The board between the Raspberry Pi and the bus servos.', tag(state.board?.source === 'legacy' ? 'Legacy API' : 'Robot configuration', state.board?.source === 'legacy' ? 'amber' : 'green'))}
    <div class="board-groups" role="radiogroup" aria-labelledby="board-select-title">
      ${groups.map(g => `<div class="board-group" role="group" aria-label="${esc(g.maker.label)} boards">
        <div class="board-group-head"><strong>${esc(g.maker.label.toUpperCase())}</strong><span>${g.boards.length} board${g.boards.length === 1 ? '' : 's'}</span></div>
        <div class="board-grid">${g.boards.map(b => card(b, draft.board, saved === b.id)).join('')}</div>
      </div>`).join('')}
    </div>
    <div class="board-choice-bar">
      <div><strong>${current ? `Selected: ${esc(current.name)}` : 'No board selected yet'}</strong>
        <span>${current ? esc(current.note) : 'Pick the board your robot uses.'}</span></div>
    </div>
    ${current ? `<fieldset class="board-choice"><legend>Connection for this board</legend>${current.transports.map(item => `<label><input type="radio" name="board-transport" data-op="board-transport" data-transport="${esc(item.id)}" ${transport?.id === item.id ? 'checked' : ''}> <strong>${esc(item.label)}</strong> <small>${esc(item.port || 'Port selected by driver')} · ${item.baudrate == null ? 'No editable baud rate' : `${esc(item.baudrate)} baud`} · ${esc(item.protocol || 'Protocol selected by driver')}</small></label>`).join('')}</fieldset>` : ''}
    ${unavailable ? '<p class="mode-hint timing-error" role="alert">This driver is not available yet. Confirm the Waveshare adapter and servo family (STS/SCS) before it can be saved.</p>' : ''}
    ${result ? `<p class="mode-hint ${result.ok ? '' : 'timing-error'}" role="status"><strong>${result.ok ? 'Connection test passed.' : 'Connection test did not pass.'}</strong> ${esc(result.message || '')}</p>` : ''}
    <div class="mode-button-row"><button class="button" type="button" data-op="board-test" ${locked || unavailable || !current || !transport ? 'disabled' : ''}>${state.board?.testing ? 'Testing…' : 'Test connection'}</button><button class="button primary" type="button" data-op="board-save" ${locked || unavailable || !current || !transport ? 'disabled' : ''}>Save board &amp; connection</button><button class="button" type="button" data-op="board-load" ${locked ? 'disabled' : ''}>Refresh</button></div>
    <p class="inline-note">Port, baud rate and protocol come from the selected board driver. Testing does not move a servo and does not save the selection.</p>
  </section>`;
}
