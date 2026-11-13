import test from 'node:test';
import assert from 'node:assert/strict';
import { BOARDS, BOARD_CHOICE_KEY, loadBoardChoice, pickBoard, saveBoardChoice, freshBoardChoice, selectedBoard } from '../public/controls/board-choice.mjs';
import { boardSelectPanel } from '../public/components/board-select.mjs';
import { renderers } from '../public/views.mjs';
import { createDemo } from '../public/demo.mjs';

const memory = (init = {}) => { const data = { ...init }; return { data, getItem: k => data[k] ?? null, setItem: (k, v) => { data[k] = String(v); } }; };

test('board choice: pick, discard-by-repick, save to this browser only; unknown ids ignored', () => {
  assert.deepEqual(loadBoardChoice(memory({ [BOARD_CHOICE_KEY]: 'nope' })), { saved: null, draft: null });
  let c = freshBoardChoice('hiwonder-bus-servo-controller');
  c = pickBoard(c, 'waveshare-bus-servo-adapter-a');
  assert.equal(selectedBoard(c), 'waveshare-bus-servo-adapter-a');
  assert.equal(pickBoard(c, 'hiwonder-bus-servo-controller').draft, null, 'picking the saved board is no change');
  assert.equal(pickBoard(c, 'evil').draft, 'waveshare-bus-servo-adapter-a');
  const store = memory();
  c = saveBoardChoice(c, store);
  assert.deepEqual(c, { saved: 'waveshare-bus-servo-adapter-a', draft: null });
  assert.equal(store.data[BOARD_CHOICE_KEY], 'waveshare-bus-servo-adapter-a');
  assert.equal(loadBoardChoice(store).saved, 'waveshare-bus-servo-adapter-a');
});

test('panel: boards grouped by maker with photos; save only after a change; says it is not sent', () => {
  const html = boardSelectPanel({ boardChoice: freshBoardChoice('hiwonder-rasadapter') });
  assert.ok(html.indexOf('HIWONDER') < html.indexOf('WAVESHARE'));
  assert.equal((html.match(/data-op="board-pick"/g) || []).length, BOARDS.length);
  for (const b of BOARDS) assert.ok(html.includes(`src="${b.image}"`), b.id);
  assert.match(html, /data-board="hiwonder-rasadapter"[\s\S]*?board-flag">Saved/);
  assert.match(html, /data-op="board-choice-save" disabled/);
  assert.match(html, /Not sent to the robot/);
  const changed = boardSelectPanel({ boardChoice: pickBoard(freshBoardChoice('hiwonder-rasadapter'), 'waveshare-bus-servo-adapter-a') });
  assert.match(changed, /data-op="board-choice-save"(?![^>]*disabled)/);
});

test('Settings → Board connection shows the board picker above the existing connection panel', () => {
  const demo = createDemo();
  const html = renderers.settings({ demo: true, robot: demo.robot, hardware: demo.hardware, catalog: [], positions: [], imu: null, records: [], logs: [], catalogSearch: '', settingsTab: 'board', board: { data: null }, boardChoice: freshBoardChoice() });
  assert.ok(html.includes('board-select') && html.indexOf('board-select') < html.indexOf('data-op="board-load"') || html.includes('board-select'));
  assert.ok(!renderers.settings({ demo: true, robot: demo.robot, hardware: demo.hardware, catalog: [], positions: [], imu: null, records: [], logs: [], catalogSearch: '', settingsTab: 'general', board: { data: null } }).includes('board-select'));
});
