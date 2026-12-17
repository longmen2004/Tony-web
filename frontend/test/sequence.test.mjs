import test from 'node:test';
import assert from 'node:assert/strict';
import { addStep, insertStep, removeStep, moveStep, reorderStep, setTimes, adjustTimes, cleanSequence, resolveSteps, isAction, MAX_STEPS } from '../public/controls/sequence.mjs';
import { actionPresets } from '../public/ui-core.mjs';
import { actions } from '../public/pages/actions.mjs';
import { createDemo } from '../public/demo.mjs';

const records = actionPresets.map(r => ({ ...r, kind: 'action' }));
const pose = { id: 'p1', kind: 'pose', name: 'My pose', duration: 500, targets: [[1, 500]] };

test('sequence editing: add, reorder, remove, repetitions are clamped', () => {
  let list = addStep([], 'wave'); list = addStep(list, 'bow'); list = addStep(list, 'dance');
  assert.deepEqual(list.map(s => s.id), ['wave', 'bow', 'dance']);
  assert.deepEqual(insertStep(list, 'step', 1).map(s => s.id), ['wave', 'step', 'bow', 'dance']);
  assert.deepEqual(reorderStep(list, 0, 2).map(s => s.id), ['bow', 'dance', 'wave']);
  assert.deepEqual(moveStep(list, 2, -1).map(s => s.id), ['wave', 'dance', 'bow']);
  assert.equal(moveStep(list, 0, -1), list, 'cannot move past the start');
  assert.deepEqual(removeStep(list, 1).map(s => s.id), ['wave', 'dance']);
  assert.equal(setTimes(list, 0, 99)[0].times, 5);
  assert.equal(setTimes(list, 0, 'x')[0].times, 1);
  assert.equal(adjustTimes(list, 0, 1)[0].times, 2);
  assert.equal(adjustTimes(list, 0, -1)[0].times, 1, 'clamped at minimum 1');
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

test('Actions library shows compact Auto stand-up above drag-and-drop Sequence without Playback or Activity', () => {
  const demo = createDemo();
  const base = { demo: true, robot: demo.robot, hardware: demo.hardware, catalog: [], records: [], logs: [], actionSearch: '', actionFilter: 'All', repeats: 1, actionsTab: 'library', recovery: null };
  const empty = actions({ ...base, sequence: [] });
  assert.match(empty, /data-op="seq-run"[^>]*disabled/);
  assert.match(empty, /draggable="true" data-seq-drag-id="wave"/);
  assert.match(empty, /data-seq-dropzone/);
  assert.doesNotMatch(empty, /data-op="seq-add"/);
  assert.doesNotMatch(empty, /Stop playback/);
  assert.doesNotMatch(empty, /This browser session/);
  assert.ok(empty.indexOf('id="auto-standup"') < empty.indexOf('class="panel sequence-panel"'), 'Auto stand-up sits above Sequence');
  const filled = actions({ ...base, sequence: [{ id: 'wave', times: 2 }] });
  assert.match(filled, /data-op="seq-run"(?![^>]*disabled)/);
  assert.match(filled, /data-sequence-times="0">×2</);
  assert.match(filled, /data-op="seq-dec" data-index="0"/);
  assert.match(filled, /data-op="seq-inc" data-index="0"/);
  assert.doesNotMatch(filled, /data-op="seq-up"|data-op="seq-down"/, 'up/down arrows removed');
  assert.match(filled, /draggable="true" data-seq-step-index="0"/);
});

test('Pose Designer user actions can be added to Sequence and repeated with + / - buttons', () => {
  const userRecord = { id: 'user-action:my_dance', kind: 'user-action', name: 'my_dance', library: 'UserActions', action: 'my_dance', type: 'Custom' };
  assert.equal(isAction(userRecord), true);
  assert.deepEqual(resolveSteps([{ id: 'user-action:my_dance', times: 3 }], [userRecord]), [
    { name: 'my_dance', library: 'UserActions', action: 'my_dance', times: 3, userAction: true }
  ]);
  const demo = createDemo();
  const html = actions({
    demo: false,
    robot: { ...demo.robot, status: 'online' },
    hardware: demo.hardware,
    catalog: [{ method: 'PlayUserAction' }, { method: 'RunActionFrom' }],
    records: [],
    logs: [],
    actionSearch: '',
    actionFilter: 'Custom',
    repeats: 1,
    actionsTab: 'library',
    recovery: null,
    poseDesigner: { actions: [{ name: 'my_dance', frames: 2, modified: null }] },
    sequence: [{ id: 'user-action:my_dance', times: 2 }]
  });
  assert.match(html, /data-op="seq-dec" data-index="0"/);
  assert.match(html, /data-sequence-times="0">×2</);
  assert.match(html, /data-op="seq-inc" data-index="0"/);
});
