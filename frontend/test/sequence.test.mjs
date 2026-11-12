import test from 'node:test';
import assert from 'node:assert/strict';
import { addStep, removeStep, moveStep, setTimes, cleanSequence, resolveSteps, isAction, MAX_STEPS } from '../public/controls/sequence.mjs';
import { actionPresets } from '../public/ui-core.mjs';
import { actions } from '../public/pages/actions.mjs';
import { createDemo } from '../public/demo.mjs';

const records = actionPresets.map(r => ({ ...r, kind: 'action' }));
const pose = { id: 'p1', kind: 'pose', name: 'My pose', duration: 500, targets: [[1, 500]] };

test('sequence editing: add, reorder, remove, repetitions are clamped', () => {
  let list = addStep([], 'wave'); list = addStep(list, 'bow'); list = addStep(list, 'dance');
  assert.deepEqual(list.map(s => s.id), ['wave', 'bow', 'dance']);
  assert.deepEqual(moveStep(list, 2, -1).map(s => s.id), ['wave', 'dance', 'bow']);
  assert.equal(moveStep(list, 0, -1), list, 'cannot move past the start');
  assert.deepEqual(removeStep(list, 1).map(s => s.id), ['wave', 'dance']);
  assert.equal(setTimes(list, 0, 99)[0].times, 5);
  assert.equal(setTimes(list, 0, 'x')[0].times, 1);
  let full = []; for (let i = 0; i < 20; i++) full = addStep(full, 'wave');
  assert.equal(full.length, MAX_STEPS);
});

test('only installed action shortcuts can be sequenced; stored junk is dropped', () => {
  assert.equal(isAction(pose), false, 'poses are not actions');
  const cleaned = cleanSequence([{ id: 'wave', times: 2 }, { id: 'p1', times: 1 }, { id: 'nope', times: 1 }, { id: 'bow', times: 0 }, 'junk'], [...records, pose]);
  assert.deepEqual(cleaned, [{ id: 'wave', times: 2 }]);
  assert.deepEqual(resolveSteps(cleaned, records), [{ name: 'Say hello', library: 'ActionGroups', action: 'wave', times: 2 }]);
  assert.deepEqual(cleanSequence('not a list', records), []);
});

test('Actions library shows the Sequence panel; Run is off when empty', () => {
  const demo = createDemo();
  const base = { demo: true, robot: demo.robot, hardware: demo.hardware, catalog: [], records: [], logs: [], actionSearch: '', actionFilter: 'All', repeats: 1, actionsTab: 'library', recovery: null };
  const empty = actions({ ...base, sequence: [] });
  assert.match(empty, /data-op="seq-run"[^>]*disabled/);
  assert.match(empty, /data-op="seq-add" data-id="wave"/);
  const filled = actions({ ...base, sequence: [{ id: 'wave', times: 2 }] });
  assert.match(filled, /data-op="seq-run"(?![^>]*disabled)/);
  assert.match(filled, /data-sequence-times="0"/);
});
