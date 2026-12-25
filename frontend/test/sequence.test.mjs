import test from 'node:test';
import assert from 'node:assert/strict';
import { addStep, insertStep, removeStep, moveStep, reorderStep, setTimes, adjustTimes, cleanSequence, resolveSteps, isAction, MAX_STEPS } from '../public/controls/sequence.mjs';
import { emptyFolders, createFolder, renameFolder, deleteFolder, moveActionToFolder, folderOfAction, folderPath, folderItemCount } from '../public/controls/custom-folders.mjs';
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

test('custom folders: create, nest, rename, move action, count, and safe delete to root', () => {
  let data = emptyFolders();
  const r1 = createFolder(data, 'Hurdle_Race', 'root');
  assert.equal(r1.error, null);
  data = r1.data;
  const r2 = createFolder(data, 'Leg_Tests', r1.folder.id);
  assert.equal(r2.error, null);
  data = r2.data;
  assert.deepEqual(folderPath(data, r2.folder.id).map(f => f.name), ['Custom', 'Hurdle_Race', 'Leg_Tests']);

  data = moveActionToFolder(data, 'cross_hurdle', r1.folder.id);
  assert.equal(folderOfAction(data, 'cross_hurdle'), r1.folder.id);
  assert.equal(folderItemCount(data, r1.folder.id, ['cross_hurdle', 'keep_up']), 2); // Leg_Tests + cross_hurdle

  const rn = renameFolder(data, r1.folder.id, 'Race_2026');
  assert.equal(rn.error, null);
  data = rn.data;
  assert.equal(folderPath(data, r1.folder.id).at(-1).name, 'Race_2026');

  data = deleteFolder(data, r1.folder.id);
  assert.equal(data.folders.length, 0, 'deleting parent removes subfolders');
  assert.equal(folderOfAction(data, 'cross_hurdle'), 'root', 'actions safely return to root');
});

test('Actions library renders Full-Width 5-column Grid/List with ... menu and without right sidebar or factory presets', () => {
  const demo = createDemo();
  const folderRes = createFolder(emptyFolders(), 'Hurdle_Race', 'root');
  const folders = moveActionToFolder(folderRes.data, 'keep_up', folderRes.folder.id);
  const base = {
    demo: true, robot: demo.robot, hardware: demo.hardware, catalog: [], records: [], logs: [],
    actionSearch: '', libraryView: 'grid', currentFolderId: 'root', openActionMenu: null,
    customFolders: folders, repeats: 1, actionsTab: 'library', recovery: null,
    poseDesigner: { actions: [{ name: 'keep_up', frames: 7, modified: null }, { name: 'cross_hurdle', frames: 14, modified: null }] }
  };
  const grid = actions(base);
  assert.ok(grid.includes('class="cx-full"') && grid.includes('class="cx-grid-5"'), 'full-width 5-column grid');
  assert.ok(!grid.includes('sequence-panel') && !grid.includes('data-trash-dropzone') && !grid.includes('id="auto-standup"'), 'right sidebar removed');
  assert.ok(!grid.includes('Say hello') && !grid.includes('CUSTOM ACTIONS EXPLORER') && !grid.includes('action-sort'), 'factory presets, headers, and sort removed');
  assert.ok(grid.includes('Path:') && grid.includes('All Actions'), 'breadcrumb path shown');
  assert.ok(grid.includes('Hurdle_Race') && grid.includes('1 action · Folder'), 'folder card renders');
  assert.ok(grid.includes('cross_hurdle') && grid.includes('14 frames'), 'action card renders');
  assert.ok(!grid.includes('keep_up'), 'action inside subfolder is hidden at root');
  assert.match(grid, /draggable="true" data-action-move-name="cross_hurdle"/, 'action card is draggable into folders');
  assert.doesNotMatch(grid, /<article[^>]*data-op="pose-edit-from-library"/, 'clicking card body does not open Pose Designer');
  assert.match(grid, /data-op="cx-menu-toggle" data-menu-id="action:cross_hurdle"/);
  assert.ok(!grid.includes('style="'), 'strict CSP: no inline style attributes');

  // Opening "..." menu shows Edit above Rename, then Move to folder, Duplicate, Delete
  const menuOpen = actions({ ...base, openActionMenu: 'action:cross_hurdle' });
  assert.match(menuOpen, /data-op="pose-edit-from-library" data-name="cross_hurdle">Edit<\/button>\s*<button[^>]*data-op="library-rename-action"[^>]*>Rename<\/button>/);
  assert.ok(menuOpen.includes('Move to folder') && menuOpen.includes('Duplicate') && menuOpen.includes('Delete'));

  // Inside subfolder + List view: Duration column replaces Actions header and shows total frame duration
  const sub = actions({ ...base, currentFolderId: folderRes.folder.id, libraryView: 'list', actionDurations: { keep_up: 8100 } });
  assert.ok(sub.includes('Back to Parent') && sub.includes('keep_up') && sub.includes('<table class="cx-table">'));
  assert.ok(sub.includes('<th>Duration</th>') && !sub.includes('>Actions</th>'), 'Duration header replaces Actions header');
  assert.ok(sub.includes('8.1 s (8,100 ms)'), 'shows total frame duration in List view');
});

test('Pose Designer user actions resolve cleanly in Sequence helper', () => {
  const userRecord = { id: 'user-action:my_dance', kind: 'user-action', name: 'my_dance', library: 'UserActions', action: 'my_dance', type: 'Custom' };
  assert.equal(isAction(userRecord), true);
  assert.deepEqual(resolveSteps([{ id: 'user-action:my_dance', times: 3 }], [userRecord]), [
    { name: 'my_dance', library: 'UserActions', action: 'my_dance', times: 3, userAction: true }
  ]);
});
