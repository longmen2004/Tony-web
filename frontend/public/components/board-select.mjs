// Settings → Board connection: "Choose the controller board" (redesign 2026-11, slide 09D).
// HTML only; clicks in app.js (data-op board-pick / board-choice-save / board-choice-discard).
// Frontend only: the choice stays in this browser until the Pi offers an API for it.
import { esc } from '../ui-core.mjs';
import { panelHead, tag } from '../shared/view-helpers.mjs';
import { BOARDS, BOARD_MAKERS, freshBoardChoice, selectedBoard } from '../controls/board-choice.mjs';

function card(board, choice) {
  const picked = selectedBoard(choice) === board.id, saved = choice.saved === board.id;
  return `<button type="button" role="radio" aria-checked="${picked}" class="board-card${picked ? ' picked' : ''}" data-op="board-pick" data-board="${esc(board.id)}">
    <span class="board-photo"><img src="${esc(board.image)}" alt="" loading="lazy"></span>
    ${saved ? '<span class="board-flag">Saved</span>' : ''}${picked ? '<span class="board-check" aria-hidden="true">✓</span>' : ''}
    <span class="board-body"><small>${esc(BOARD_MAKERS.find(m => m.id === board.maker)?.label || board.maker)}</small><strong>${esc(board.name)}</strong>
      <span class="board-tags">${board.tags.map(t => `<span>${esc(t)}</span>`).join('')}</span></span>
  </button>`;
}

export function boardSelectPanel(state) {
  const choice = state.boardChoice || freshBoardChoice();
  const current = BOARDS.find(b => b.id === selectedBoard(choice));
  const groups = BOARD_MAKERS.map(maker => ({ maker, boards: BOARDS.filter(b => b.maker === maker.id) })).filter(g => g.boards.length);
  return `<section class="panel board-select" aria-labelledby="board-select-title">
    ${panelHead('<span id="board-select-title">Controller board</span>', 'The board between the Raspberry Pi and the bus servos.', tag('This browser only', 'amber'))}
    <div class="board-groups" role="radiogroup" aria-labelledby="board-select-title">
      ${groups.map(g => `<div class="board-group" role="group" aria-label="${esc(g.maker.label)} boards">
        <div class="board-group-head"><strong>${esc(g.maker.label.toUpperCase())}</strong><span>${g.boards.length} board${g.boards.length === 1 ? '' : 's'}</span></div>
        <div class="board-grid">${g.boards.map(b => card(b, choice)).join('')}</div>
      </div>`).join('')}
    </div>
    <div class="board-choice-bar">
      <div><strong>${current ? `Selected: ${esc(current.name)}` : 'No board selected yet'}</strong>
        <span>${current ? esc(current.note) : 'Pick the board your robot uses.'}</span></div>
      <button class="button" type="button" data-op="board-choice-discard" ${choice.draft ? '' : 'disabled'}>Discard</button>
      <button class="button primary" type="button" data-op="board-choice-save" ${choice.draft ? '' : 'disabled'}>Save choice</button>
    </div>
    <p class="inline-note">Not sent to the robot: the Pi has no board-selection API yet, so this choice is only remembered in this browser. The connection below (USB or UART/GPIO) is what the robot actually uses.</p>
  </section>`;
}
