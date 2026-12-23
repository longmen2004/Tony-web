// Actions & dance → Pose Designer V1: pure state/validation, the controller with a scripted
// robot, the gateway contract (every call is checked by the backend validator) and the page.
// Fake command functions only; nothing reaches a robot.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createDemo } from '../public/demo.mjs';
import { renderers } from '../public/views.mjs';
import { servoNames, routeFromPath, pathFor, actionsTabs } from '../public/ui-core.mjs';
import { JOINTS, MAPPING_VERIFIED } from '../public/components/servo-diagram.mjs';
import { statusJointName, statusJointGroup, BODY_GROUPS } from '../public/shared/servo-joints.mjs';
import { poseDesignerPanel } from '../public/components/pose-designer.mjs';
import {
  freshDesigner, createPoseDesigner, normalizeConfig, idsForGroup, releaseNeedsSupport, nameError, durationError, pulseError, parseWhole,
  frameProblems, projectProblems, pulsesFromReadback, makeFrame, canonicalFrame, projectPayload, insertFrame, duplicateFrame, deleteFrame,
  moveFrame, normalizeActionList, normalizeUserAction, userActionRecords, describeError, designerBlocker, DESIGNER_METHODS, POSE_METHODS, MAX_FRAMES, DEMO_TEXT,
  releaseBlocker, GROUP_RELEASE_BLOCKED
} from '../public/controls/pose-designer.mjs';
const require = createRequire(import.meta.url);
const definitions = require('../../backend/src/domain/commands/index.cjs');
const { validateCommand } = require('../../backend/src/domain/validateCommand.cjs');
const catalog = Object.entries(definitions).map(([method, details]) => ({ method, ...details }));

const text = html => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
// The Pi's config: 16 servos, limits like the demo hardware (IDs 6, 7, 14, 15 narrower).
const narrow = id => [6, 7, 14, 15].includes(id);
const CONFIG = { schema_version: 1, servos: Array.from({ length: 16 }, (_, i) => ({ id: i + 1, min: narrow(i + 1) ? 150 : 0, max: narrow(i + 1) ? 850 : 1000 })), duration_ms: { min: 100, max: 30000 }, max_frames: 64 };
const POSE = [500, 388, 500, 594, 500, 575, 800, 725, 500, 612, 500, 406, 500, 425, 200, 275];
const config = () => normalizeConfig(CONFIG).config;
const fullPulses = (values = POSE) => Object.fromEntries(values.map((v, i) => [i + 1, v]));
const methodMissing = method => Object.assign(new Error('The robot software does not provide ' + method + ' yet'), { code: 'ROBOT_METHOD_MISSING', details: { rpcCode: -32601 } });

// ---------- Shared joint mapping ----------

test('joint names and groups come from the one Status → Positions mapping', () => {
  for (let id = 1; id <= servoNames.length; id++) assert.equal(statusJointName(id), servoNames[id - 1]);
  assert.equal(statusJointName(17), null);
  assert.equal(statusJointName(0), null);
  const groups = Object.fromEntries(BODY_GROUPS.map(g => [g.id, []]));
  for (let id = 1; id <= 16; id++) groups[statusJointGroup(id)].push(id);
  // Verified rear-view physical layout: IDs 1-8 left, IDs 9-16 right.
  assert.deepEqual(groups, { left_leg: [1, 2, 3, 4, 5], right_leg: [9, 10, 11, 12, 13], left_arm: [6, 7, 8], right_arm: [14, 15, 16] });
  assert.deepEqual(Object.keys(JOINTS).map(Number), Array.from({ length: 16 }, (_, i) => i + 1), 'Status diagram unchanged');
  assert.equal(MAPPING_VERIFIED, true, 'physical rear-view mapping is verified');
});

// ---------- Config ----------

test('config: limits and IDs from GetActionDesignerConfig; names fall back to the Status mapping', () => {
  const result = normalizeConfig(CONFIG);
  assert.equal(result.ok, true);
  assert.equal(result.config.servos.length, 16);
  assert.deepEqual(result.config.servos[5], { id: 6, name: 'Left elbow', group: 'left_arm', min: 150, max: 850 });
  assert.deepEqual(idsForGroup(result.config, 'left_leg'), [1, 2, 3, 4, 5]);
  assert.deepEqual(idsForGroup(result.config, 'all'), Array.from({ length: 16 }, (_, i) => i + 1));
  assert.deepEqual(result.config.duration, { min: 100, max: 30000 });
  assert.equal(result.config.maxFrames, 64);
});

test('config: the robot\'s names/groups win; object shape, invalid limits and mismatches are reported', () => {
  const result = normalizeConfig({ servos: { 1: { name: 'R shoulder pitch', group: 'right_arm', limit_min: 100, limit_max: 900 }, 2: { min: 600, max: 500 }, 3: { min: 0, max: 1000, group: 'left_leg' }, 999: { min: 0, max: 10 } },
    groups: { right_leg: [4] }, duration_ms: { min: 50, max: 99999 }, max_frames: 500 });
  assert.equal(result.ok, true);
  const [one, three] = result.config.servos;
  assert.deepEqual(one, { id: 1, name: 'R shoulder pitch', group: 'right_arm', min: 100, max: 900 });
  assert.equal(three.group, 'left_leg');
  assert.deepEqual(result.config.mismatchIds, [1], 'Status puts ID 1 on the left leg');
  assert.deepEqual(result.config.invalidIds.map(Number).sort((a, b) => a - b), [2, 999]);
  assert.deepEqual(result.config.duration, { min: 100, max: 30000 }, 'never wider than the gateway allows');
  assert.equal(result.config.maxFrames, MAX_FRAMES);
  for (const bad of [null, [], 'x', {}, { servos: [] }, { servos: [{ id: 1 }] }, { schema_version: 2, servos: CONFIG.servos }]) assert.equal(normalizeConfig(bad).ok, false, JSON.stringify(bad));
});

// ---------- Validation ----------

test('name, duration and pulse validation', () => {
  assert.equal(nameError('my_first_action'), '');
  for (const bad of ['', '  ', 'my action', '../x', 'a/b', 'x.d6a', 'x'.repeat(65), null]) assert.notEqual(nameError(bad), '', String(bad));
  assert.equal(durationError(100), ''); assert.equal(durationError(30000), '');
  for (const bad of [99, 30001, 250.5, NaN, '500']) assert.notEqual(durationError(bad), '', String(bad));
  const servo = config().servos[5];
  assert.equal(pulseError(servo, 0), ''); assert.equal(pulseError(servo, 1000), '');
  for (const bad of [-1, 1001, 500.5, NaN]) assert.notEqual(pulseError(servo, bad), '');
  assert.equal(parseWhole('500'), 500); assert.ok(Number.isNaN(parseWhole('5.5'))); assert.ok(Number.isNaN(parseWhole('')));
});

test('a frame needs a valid pulse for every configured servo; failed IDs are named', () => {
  const c = config();
  assert.deepEqual(frameProblems(makeFrame(fullPulses(), 500), c).errors, []);
  const pulses = fullPulses(); delete pulses[3]; pulses[6] = 1001; pulses[20] = 500;
  const problem = frameProblems({ duration_ms: 50, servos: pulses }, c);
  assert.deepEqual(problem.failedIds, [3, 6, 20]);
  assert.match(problem.errors.join(' '), /Duration must be/);
  assert.match(problem.errors.join(' '), /ID 3 \(no pulse\)/);
  const project = { schema_version: 1, name: 'bad name', frames: [] };
  assert.match(projectProblems(project, c).errors.join(' '), /letters, numbers.*Add at least one frame/);
});

test('capture readback is all-or-nothing and lists failed IDs', () => {
  const c = config();
  const ok = pulsesFromReadback(POSE, c);
  assert.deepEqual(ok.failedIds, []);
  assert.deepEqual(ok.pulses, fullPulses());
  const values = [...POSE]; values[3] = null; values[14] = 1001; // ID 4 missing, ID 15 outside 0–1000
  const bad = pulsesFromReadback(values, c);
  assert.deepEqual(bad.failedIds, [4, 15]);
  assert.equal(bad.measured[15], 1001, 'the reading is still shown');
  assert.deepEqual(pulsesFromReadback(POSE.slice(0, 10), c).failedIds, [11, 12, 13, 14, 15, 16]);
  assert.deepEqual(pulsesFromReadback([POSE], c).failedIds, [], 'nested vendor array is flattened like Overview');
});

// ---------- Frames and payload ----------

test('frame list operations never change the original project', () => {
  const a = makeFrame({ 1: 100 }, 500), b = makeFrame({ 1: 200 }, 600), c = makeFrame({ 1: 300 }, 700);
  const project = { schema_version: 1, name: 'x', frames: [a, b] };
  assert.deepEqual(insertFrame(project, c, 1).project.frames, [a, c, b]);
  const dup = duplicateFrame(project, 0);
  assert.equal(dup.index, 1); assert.deepEqual(dup.project.frames[1], a); assert.notEqual(dup.project.frames[1].servos, a.servos);
  assert.deepEqual(deleteFrame(project, 1), { project: { ...project, frames: [a] }, index: 0 });
  assert.equal(deleteFrame({ ...project, frames: [a] }, 0).index, -1);
  assert.deepEqual(moveFrame(project, 1, -1).project.frames, [b, a]);
  assert.equal(moveFrame(project, 0, -1).project, project, 'cannot move above the first frame');
  assert.deepEqual(project.frames, [a, b]);
});

test('canonical payload matches the V1 shape and passes the gateway validator', () => {
  const project = { schema_version: 1, name: 'my_first_action', frames: [makeFrame({ 2: 388, 1: 500 }, 500)] };
  const payload = projectPayload(project);
  assert.deepEqual(payload, { schema_version: 1, name: 'my_first_action', frames: [{ duration_ms: 500, servos: { 1: 500, 2: 388 } }] });
  assert.deepEqual(Object.keys(payload.frames[0].servos), ['1', '2']);
  assert.equal(JSON.stringify(payload).includes('/'), false, 'no filesystem path anywhere');
  assert.doesNotThrow(() => validateCommand('SaveUserAction', [payload.name, payload.frames, false]));
  assert.doesNotThrow(() => validateCommand('PreviewPose', [canonicalFrame(project.frames[0])]));
  for (const method of [...DESIGNER_METHODS, ...POSE_METHODS]) assert.ok(definitions[method], `${method} is in the gateway catalog`);
});

test('saved action list and GetUserAction are normalized defensively', () => {
  assert.deepEqual(normalizeActionList({ actions: [{ name: 'wave', frames: 3 }, { name: '../x' }, 'bow', { name: 'wave' }] }),
    [{ name: 'bow', frames: null, modified: null }, { name: 'wave', frames: 3, modified: null }]);
  assert.deepEqual(normalizeActionList(['b', 'a']).map(a => a.name), ['a', 'b']);
  assert.deepEqual(normalizeActionList(null), []);
  const loaded = normalizeUserAction({ schema_version: 1, name: 'wave', frames: [{ duration_ms: 500, servos: { 1: 500, 2: 388 } }] }, 'wave');
  assert.deepEqual(loaded, { ok: true, project: { schema_version: 1, name: 'wave', frames: [{ duration_ms: 500, servos: { 1: 500, 2: 388 } }] } });
  for (const bad of [null, [], { frames: 'x' }, { frames: [{ duration_ms: 1 }] }, { frames: [{ duration_ms: 1, servos: { abc: 1 } }] }, { schema_version: 2, frames: [] }]) {
    assert.equal(normalizeUserAction(bad, 'wave').ok, false, JSON.stringify(bad));
  }
});

test('error text: unsupported Pi method, offline, refusal', () => {
  assert.match(describeError(methodMissing('PreviewPose'), 'PreviewPose'), /does not provide PreviewPose yet/);
  assert.match(describeError({ code: 'ROBOT_STALE', message: 'x' }, 'ListUserActions'), /offline/);
  assert.match(describeError({ code: 'ROBOT_REJECTED', details: { reason: 'limit', outcomeUnknown: true } }, 'PreviewPose'), /refused PreviewPose: limit\. Check the robot/);
});

// ---------- Controller ----------

function fakeRunWrite(state, log) {
  return async (label, task, { stop = false } = {}) => {
    if (state.busy && !stop) { log.push(['refused', label]); return; }
    const revision = ++state.revision; state.busy = true;
    const guard = () => { if (revision !== state.revision) throw Object.assign(new Error('cancelled'), { code: 'COMMAND_CANCELLED' }); };
    try { await task(guard); guard(); log.push(['ok', label]); } catch (error) { log.push(['error', label, error.code || error.message]); }
    finally { if (revision === state.revision) state.busy = false; }
  };
}
// reply(method, params, n) returns or throws. Every call must pass the gateway validator.
function harness({ reply = () => [], confirmAnswer = true, name = 'my_first_action', extra = {}, designerOptions = {} } = {}) {
  const demo = createDemo();
  const state = { demo: false, robot: { id: 'R1', status: 'online' }, hardware: demo.hardware, catalog, epoch: 1, busy: false, revision: 0, positions: [], poseDesigner: freshDesigner(), ...extra };
  const calls = [], log = [], confirms = [], prompts = [], counts = {};
  const command = async (method, params = []) => {
    validateCommand(method, params); // the exact payload the gateway would accept
    calls.push([method, params]); counts[method] = (counts[method] || 0) + 1;
    return reply(method, params, counts[method]);
  };
  const designer = createPoseDesigner({ state, command, runWrite: fakeRunWrite(state, log),
    confirm: async question => { confirms.push(question); return typeof confirmAnswer === 'function' ? confirmAnswer(question) : confirmAnswer; },
    promptName: async question => { prompts.push(question); return name; },
    schedule: () => 1, unschedule: () => {}, zeroPointSettleMs: 0, ...designerOptions });
  return { state, designer, calls, log, confirms, prompts, d: () => state.poseDesigner, methods: () => calls.map(([m]) => m) };
}
const robotReply = overrides => (method, params, n) => {
  if (overrides?.[method]) return overrides[method](params, n);
  if (method === 'GetActionDesignerConfig') return structuredClone(CONFIG);
  if (method === 'GetBusServosPulse') return [...POSE];
  if (method === 'ListUserActions') return { actions: [] };
  return { ok: true };
};
async function readyHarness(options = {}) {
  const h = harness({ reply: robotReply(options.overrides), ...options });
  await h.designer.loadConfig();
  assert.equal(h.d().phase, 'ready');
  return h;
}

test('a Pi without GetActionDesignerConfig shows a safe unsupported state; nothing else is sent', async () => {
  const h = harness({ reply: method => { throw methodMissing(method); } });
  await h.designer.loadConfig();
  assert.equal(h.d().phase, 'unsupported');
  assert.match(h.d().error, /does not provide GetActionDesignerConfig yet/);
  await h.designer.capture(); await h.designer.release(); await h.designer.preview(); await h.designer.save(); await h.designer.play();
  assert.deepEqual(h.methods(), ['GetActionDesignerConfig']);
  const html = text(poseDesignerPanel(h.state));
  assert.match(html, /Pose Designer is not available/);
  assert.match(html, /Unsupported/);
  assert.doesNotMatch(poseDesignerPanel(h.state), /data-op="pose-release"/, 'no joint controls without a config');
});

test('demo, offline and an older gateway never call the robot', async () => {
  const demo = harness({ extra: { demo: true } });
  await demo.designer.loadConfig();
  assert.equal(demo.d().phase, 'unsupported'); assert.equal(demo.d().error, DEMO_TEXT);
  const offline = harness({ extra: { robot: { id: 'R1', status: 'stale' } } });
  await offline.designer.loadConfig();
  assert.equal(offline.d().phase, 'idle');
  assert.equal(designerBlocker(offline.state), 'Connect a robot first.');
  const old = harness({ extra: { catalog: catalog.filter(c => !DESIGNER_METHODS.includes(c.method)) } });
  await old.designer.loadConfig();
  assert.match(old.d().error, /gateway does not provide GetActionDesignerConfig/);
  assert.deepEqual([...demo.calls, ...offline.calls, ...old.calls], []);
});

// ---- Unverified joint mapping: group/all release is blocked until the Pi enables it ----
const UNVERIFIED = { mapping_verified: false, mapping_notice: 'Status → Positions mapping is illustrative; IDs not yet checked on this robot.', group_torque_release_enabled: false };
const VERIFIED = { mapping_verified: true, group_torque_release_enabled: true };
const withConfig = extra => ({ GetActionDesignerConfig: () => ({ ...structuredClone(CONFIG), ...extra }) });

test('config: mapping flags are stored; absent or non-boolean values default to false', () => {
  const absent = config();
  assert.equal(absent.mappingVerified, false); assert.equal(absent.groupTorqueRelease, false); assert.equal(absent.mappingNotice, '');
  const loose = normalizeConfig({ ...CONFIG, mapping_verified: 'true', group_torque_release_enabled: 1, mapping_notice: 42 }).config;
  assert.equal(loose.mappingVerified, false); assert.equal(loose.groupTorqueRelease, false); assert.equal(loose.mappingNotice, '');
  const pi = normalizeConfig({ ...CONFIG, ...UNVERIFIED }).config;
  assert.equal(pi.mappingVerified, false); assert.equal(pi.groupTorqueRelease, false); assert.equal(pi.mappingNotice, UNVERIFIED.mapping_notice);
  const ok = normalizeConfig({ ...CONFIG, ...VERIFIED }).config;
  assert.equal(ok.mappingVerified, true); assert.equal(ok.groupTorqueRelease, true);
});

test('unverified mapping: a prominent warning shows the Pi notice (escaped); verified mapping hides it', async () => {
  const h = await readyHarness({ overrides: withConfig({ ...UNVERIFIED, mapping_notice: '<i>check IDs</i> first' }) });
  const html = poseDesignerPanel(h.state);
  assert.match(html, /data-pose-mapping="unverified"/);
  assert.match(text(html), /Joint mapping not verified\. &lt;i&gt;check IDs&lt;\/i&gt; first/);
  const pi = await readyHarness({ overrides: withConfig(UNVERIFIED) });
  assert.match(text(poseDesignerPanel(pi.state)), /Status → Positions mapping is illustrative; IDs not yet checked on this robot\./, 'Pi notice shown verbatim');
  assert.match(html, /&lt;i&gt;check IDs&lt;\/i&gt;/); assert.doesNotMatch(html, /<i>check IDs/);
  assert.match(text(html), /tick the exact servo IDs individually/);
  const fallback = await readyHarness();
  assert.match(text(poseDesignerPanel(fallback.state)), /has not been verified/, 'no notice from the Pi: generic warning');
  const verified = await readyHarness({ overrides: withConfig(VERIFIED) });
  assert.doesNotMatch(poseDesignerPanel(verified.state), /data-pose-mapping/);
});

test('unverified mapping: All body and body-group release is refused, nothing is sent; editing and hold still work', async () => {
  const h = await readyHarness({ overrides: withConfig(UNVERIFIED) });
  for (const group of ['all', 'left_leg', 'right_leg', 'left_arm', 'right_arm']) {
    h.designer.selectGroup(group);
    assert.equal(h.d().group, group); assert.ok(h.d().selected.length, `${group} selects joints for editing`);
    assert.equal(releaseBlocker(h.d()), GROUP_RELEASE_BLOCKED);
    const html = poseDesignerPanel(h.state);
    assert.match(html, /data-op="pose-release"[^>]*disabled/, `${group}: Release disabled`);
    assert.match(text(html), /Select the exact servo IDs individually/);
    await h.designer.release();
    assert.equal(h.d().notice.tone, 'error'); assert.match(h.d().notice.text, /individually/);
  }
  assert.equal(h.confirms.length, 0, 'refused before any confirmation');
  assert.ok(!h.methods().includes('UnloadBusServoIDs'), h.methods().join(','));
  h.designer.selectGroup('right_arm');
  await h.designer.hold();
  assert.deepEqual(h.calls.at(-1), ['HoldBusServoIDs', [14, 15, 16]], 'hold stays available for a group');
  assert.doesNotMatch(poseDesignerPanel(h.state), /data-op="pose-hold"[^>]*disabled/);
});

test('unverified mapping: individually selected IDs release only after the usual confirmation', async () => {
  const h = await readyHarness({ overrides: withConfig(UNVERIFIED), confirmAnswer: false });
  h.designer.toggleServo(1, true); h.designer.toggleServo(12, true);
  assert.equal(h.d().group, 'custom'); assert.equal(releaseBlocker(h.d()), '');
  assert.doesNotMatch(poseDesignerPanel(h.state), /data-op="pose-release"[^>]*disabled/);
  await h.designer.release();
  assert.equal(h.confirms.length, 1); assert.match(h.confirms[0].checkbox, /physically supported/, 'ID 12 is a leg: support checkbox');
  assert.ok(!h.methods().includes('UnloadBusServoIDs'), 'cancelled: nothing sent');
  const yes = await readyHarness({ overrides: withConfig(UNVERIFIED) });
  yes.designer.toggleServo(2, true); yes.designer.toggleServo(3, true);
  await yes.designer.release();
  assert.equal(yes.confirms.length, 1);
  assert.deepEqual(yes.calls.at(-1), ['UnloadBusServoIDs', [2, 3]]);
  assert.equal(yes.d().torque[2], 'released');
});

test('releasing legs or the whole body needs the physical-support confirmation; cancel sends nothing', async () => {
  // Group release is only offered when the robot enables it (verified mapping).
  const h = await readyHarness({ confirmAnswer: false, overrides: withConfig(VERIFIED) });
  h.designer.selectGroup('left_leg');
  await h.designer.release();
  assert.equal(h.confirms.length, 1);
  assert.match(h.confirms[0].checkbox, /physically supported/);
  assert.match(h.confirms[0].title, /leg/);
  assert.ok(!h.methods().includes('UnloadBusServoIDs'), 'cancelled: no release');
  h.designer.selectGroup('all');
  await h.designer.release();
  assert.match(h.confirms[1].title, /whole body/); assert.ok(h.confirms[1].checkbox);
  h.designer.selectGroup('right_arm');
  await h.designer.release();
  assert.equal(h.confirms[2].checkbox, null, 'arms: plain confirmation');
  assert.equal(releaseNeedsSupport([1, 2, 14], h.d().config), true);
  assert.equal(releaseNeedsSupport([14, 15], h.d().config), false);
});

test('release / hold send exactly the selected IDs and record the requested torque state', async () => {
  const h = await readyHarness();
  h.designer.selectGroup('right_arm');
  h.designer.toggleServo(12, true);
  assert.deepEqual(h.d().selected, [12, 14, 15, 16]);
  assert.equal(h.d().group, 'custom');
  await h.designer.release();
  assert.ok(h.confirms[0].checkbox, 'ID 12 is a leg joint');
  assert.deepEqual(h.calls.at(-1), ['UnloadBusServoIDs', [12, 14, 15, 16]]);
  assert.equal(h.d().torque[12], 'released');
  await h.designer.hold();
  assert.deepEqual(h.calls.at(-1), ['HoldBusServoIDs', [12, 14, 15, 16]]);
  assert.equal(h.d().torque[14], 'held');
  assert.match(text(poseDesignerPanel(h.state)), /4 held/);
});

test('torque is never released automatically by any other operation', async () => {
  const h = await readyHarness({ overrides: { ListUserActions: () => ({ actions: [] }), GetUserAction: () => ({ schema_version: 1, name: 'wave', frames: [{ duration_ms: 500, servos: fullPulses() }] }) } });
  h.designer.selectGroup('all');
  await h.designer.capture({ asNewFrame: true });
  await h.designer.preview();
  await h.designer.save();
  await h.designer.play();
  await h.designer.stop(); await h.designer.stop({ stand: true });
  await h.designer.newProject(); await h.designer.open('wave');
  assert.ok(!h.methods().some(m => m.startsWith('Unload')), h.methods().join(','));
});

test('capture with a missing pulse adds no frame and names the failed IDs', async () => {
  const values = [...POSE]; values[4] = null;
  const h = await readyHarness({ overrides: { GetBusServosPulse: () => values } });
  await h.designer.capture({ asNewFrame: true });
  assert.equal(h.d().project.frames.length, 0);
  assert.deepEqual(h.d().failedIds, [5]);
  assert.match(h.d().notice.text, /Nothing captured: ID 5 \(no valid reading\)/);
  assert.deepEqual(h.d().draft, {}, 'editor unchanged');
  assert.match(poseDesignerPanel(h.state), /class="failed[^"]*"/);
});

test('capture → frames → edit → timeline operations', async () => {
  const h = await readyHarness();
  await h.designer.capture();
  assert.deepEqual(h.calls.at(-1), ['GetBusServosPulse', ['angularReadback']]);
  assert.deepEqual(h.d().draft, fullPulses());
  assert.equal(h.d().project.frames.length, 0, 'Capture current pose only fills the editor');
  h.designer.addFrame();
  assert.deepEqual(h.d().project.frames, [{ duration_ms: 500, servos: fullPulses(), label: 'Frame 1' }]);
  assert.equal(h.d().dirty, true);
  h.designer.setDraft(1, '650'); h.designer.setDraft(6, '1001');
  h.designer.applyToFrame();
  assert.deepEqual(h.d().failedIds, [6], '1001 is outside 0–1000');
  assert.equal(h.d().project.frames[0].servos[1], 500, 'nothing applied');
  h.designer.setDraft(6, '800'); h.designer.applyToFrame();
  assert.equal(h.d().project.frames[0].servos[1], 650);
  h.designer.setDraft(1, '100'); h.designer.restore(1);
  assert.equal(h.d().draft[1], 650, 'restored from the frame');
  await h.designer.capture({ asNewFrame: true });
  assert.equal(h.d().project.frames.length, 2); assert.equal(h.d().selectedFrame, 1);
  h.designer.frameOp('duplicate'); assert.equal(h.d().project.frames.length, 3); assert.equal(h.d().selectedFrame, 2);
  h.designer.frameOp('up'); assert.equal(h.d().selectedFrame, 1);
  h.designer.setDuration(1, '30001');
  assert.match(frameProblems(h.d().project.frames[1], h.d().config).errors[0], /from 100 to 30000/);
  h.designer.setDuration(1, '1200');
  assert.equal(h.d().project.frames[1].duration_ms, 1200);
  h.designer.frameOp('delete'); assert.equal(h.d().project.frames.length, 2);
  h.designer.selectFrame(0); assert.equal(h.d().draft[1], 650);
});

test('preview sends PreviewPose(frame) for a valid selected frame only', async () => {
  const h = await readyHarness();
  await h.designer.capture({ asNewFrame: true });
  h.designer.setDuration(0, '50');
  await h.designer.preview();
  assert.ok(!h.methods().includes('PreviewPose'), 'invalid duration');
  assert.match(h.d().notice.text, /Not previewed/);
  h.designer.setDuration(0, '800');
  await h.designer.preview();
  const [method, params] = h.calls.at(-1);
  assert.equal(method, 'PreviewPose');
  assert.deepEqual(params, [{ duration_ms: 800, servos: Object.fromEntries(POSE.map((v, i) => [String(i + 1), v])) }]);
  assert.equal(h.d().running.kind, 'preview');
  assert.match(text(poseDesignerPanel(h.state)), /Preview running/);
});

test('save asks for a name, confirms a duplicate from the list, then overwrites', async () => {
  const h = await readyHarness({ overrides: { ListUserActions: () => ({ actions: [{ name: 'my_first_action' }] }) } });
  await h.designer.capture({ asNewFrame: true });
  await h.designer.save();
  assert.equal(h.prompts.length, 1, 'no name yet: asked');
  assert.match(h.confirms[0].title, /Replace my_first_action/);
  const [method, params] = h.calls.at(-1);
  assert.equal(method, 'SaveUserAction');
  assert.deepEqual(params, ['my_first_action', [canonicalFrame(h.d().project.frames[0])], true]);
  assert.equal(h.d().savedName, 'my_first_action'); assert.equal(h.d().dirty, false);
  assert.match(text(poseDesignerPanel(h.state)), /Saved on robot/);
});

test('duplicate refused by the Pi (action_exists): confirm then overwrite; cancel keeps it unsaved', async () => {
  const exists = () => { throw Object.assign(new Error('Robot rejected SaveUserAction'), { code: 'ROBOT_REJECTED', details: { reason: 'Action already exists', robot: { code: 'action_exists' }, outcomeUnknown: true } }); };
  const h = await readyHarness({ overrides: { SaveUserAction: (params) => params[2] ? { saved: true } : exists() } });
  await h.designer.capture({ asNewFrame: true });
  h.designer.setName('wave');
  await h.designer.save();
  assert.equal(h.prompts.length, 0, 'name already set');
  assert.deepEqual(h.calls.filter(([m]) => m === 'SaveUserAction').map(([, p]) => p[2]), [false, true]);
  assert.equal(h.d().savedName, 'wave');

  const no = await readyHarness({ confirmAnswer: false, overrides: { SaveUserAction: exists } });
  await no.designer.capture({ asNewFrame: true });
  no.designer.setName('wave');
  await no.designer.save();
  assert.equal(no.calls.filter(([m]) => m === 'SaveUserAction').length, 1);
  assert.equal(no.d().savedName, null); assert.equal(no.d().dirty, true);
  assert.match(no.d().notice.text, /Not saved: wave already exists/);
});

test('invalid project is not saved and names the problem', async () => {
  const h = await readyHarness({ name: 'bad name!' });
  await h.designer.save();
  assert.match(h.d().notice.text, /letters, numbers/);
  h.designer.setName('ok_name');
  await h.designer.save();
  assert.match(h.d().notice.text, /Add at least one frame/);
  assert.ok(!h.methods().includes('SaveUserAction'));
});

test('Play once needs a saved, unchanged action and always sends repeat = 1', async () => {
  const h = await readyHarness();
  await h.designer.capture({ asNewFrame: true });
  await h.designer.play();
  assert.ok(!h.methods().includes('PlayUserAction'));
  assert.match(h.d().notice.text, /Save the action to the robot first/);
  await h.designer.save();
  await h.designer.play();
  assert.deepEqual(h.calls.at(-1), ['PlayUserAction', ['my_first_action', 1]]);
  assert.equal(h.d().running.kind, 'action');
  h.designer.setDuration(0, '900');
  await h.designer.play();
  assert.equal(h.calls.filter(([m]) => m === 'PlayUserAction').length, 1, 'unsaved changes: not played');
  assert.match(h.d().notice.text, /unsaved changes/);
});

test('Stop and Stop & stand are sent even while another request is running', async () => {
  const h = await readyHarness();
  h.state.busy = true;
  await h.designer.capture();
  assert.ok(!h.methods().includes('GetBusServosPulse'), 'normal requests wait');
  await h.designer.stop();
  await h.designer.stop({ stand: true });
  assert.deepEqual(h.methods().slice(-2), ['StopUserAction', 'StopUserActionAndStand']);
  assert.match(h.d().notice.text, /stand/);
});

test('load, rename and delete use action names only', async () => {
  const stored = { schema_version: 1, name: 'wave', frames: [{ duration_ms: 400, servos: fullPulses() }, { duration_ms: 600, servos: fullPulses() }] };
  const h = await readyHarness({ name: 'wave_v2', overrides: { ListUserActions: () => ({ actions: [{ name: 'wave', frames: 2 }] }), GetUserAction: () => structuredClone(stored) } });
  await h.designer.toggleLibrary();
  assert.equal(h.d().libraryOpen, true);
  assert.match(poseDesignerPanel(h.state), /data-op="pose-open" data-name="wave"/);
  await h.designer.open('wave');
  assert.deepEqual(h.calls.at(-1), ['GetUserAction', ['wave']]);
  assert.equal(h.d().savedName, 'wave'); assert.equal(h.d().dirty, false); assert.equal(h.d().project.frames.length, 2);
  assert.equal(h.d().selectedFrame, 0);
  await h.designer.rename('wave');
  assert.deepEqual(h.calls.find(([m]) => m === 'RenameUserAction'), ['RenameUserAction', ['wave', 'wave_v2']]);
  assert.equal(h.d().savedName, 'wave_v2'); assert.equal(h.d().project.name, 'wave_v2');
  await h.designer.remove('wave_v2');
  assert.match(h.confirms.at(-1).title, /Delete wave_v2/);
  assert.deepEqual(h.calls.find(([m]) => m === 'DeleteUserAction'), ['DeleteUserAction', ['wave_v2']]);
  assert.equal(h.d().savedName, null); assert.equal(h.d().dirty, true, 'frames stay in the browser, unsaved');
  for (const [, params] of h.calls) assert.ok(!JSON.stringify(params).includes('/'), 'never a path');
});

test('loading over unsaved changes asks first', async () => {
  const h = await readyHarness({ confirmAnswer: false });
  await h.designer.capture({ asNewFrame: true });
  await h.designer.open('wave');
  await h.designer.newProject();
  assert.equal(h.confirms.length, 2);
  assert.ok(!h.methods().includes('GetUserAction'));
  assert.equal(h.d().project.frames.length, 1);
});

test('a new robot keeps the browser frames but forgets config, torque and saved status', async () => {
  const h = await readyHarness();
  await h.designer.capture({ asNewFrame: true });
  await h.designer.save();
  h.designer.selectGroup('all'); await h.designer.hold();
  h.designer.reset();
  assert.equal(h.d().config, null); assert.equal(h.d().phase, 'idle'); assert.deepEqual(h.d().torque, {});
  assert.equal(h.d().project.frames.length, 1); assert.equal(h.d().savedName, null); assert.equal(h.d().dirty, true);
});

// ---------- Page ----------

test('Actions & dance has a Library tab and an addressable Pose Designer tab', () => {
  assert.deepEqual(actionsTabs.map(t => t.id), ['library', 'pose-designer']);
  assert.deepEqual(routeFromPath('/actions/pose-designer'), { page: 'actions', tab: 'pose-designer' });
  assert.deepEqual(routeFromPath('/actions/pose-designer/'), { page: 'actions', tab: 'pose-designer' });
  assert.equal(routeFromPath('/actions').page, 'actions');
  assert.equal(pathFor('actions', 'pose-designer'), '/actions/pose-designer');
  assert.equal(pathFor('actions'), '/actions');
  const base = { demo: false, robot: null, hardware: null, catalog, positions: [], records: [], logs: [], actionFilter: 'All', actionSearch: '', repeats: 1 };
  const library = renderers.actions(base);
  assert.match(library, /data-actions-tab="library" class="selected"/);
  assert.match(library, /Run a move with one click/);
  const designer = renderers.actions({ ...base, actionsTab: 'pose-designer' });
  assert.match(designer, /data-actions-tab="pose-designer" class="selected"/);
  assert.match(text(designer), /Pose Designer is not available Connect a robot first/);
  assert.doesNotMatch(designer, /Run a move with one click/);
});

test('ready page: unified Release + Move joints view, pulse inputs, pair controls and timeline; names are escaped', async () => {
  const h = await readyHarness({ overrides: { GetActionDesignerConfig: () => ({ ...structuredClone(CONFIG), servos: CONFIG.servos.map(s => s.id === 1 ? { ...s, name: '<b>x</b>' } : s) }) } });
  await h.designer.capture({ asNewFrame: true });
  const html = poseDesignerPanel(h.state);
  for (const op of ['pose-new', 'pose-load', 'pose-save', 'pose-stop',
    'pose-release', 'pose-hold', 'pose-capture-frame', 'pose-frame-duplicate', 'pose-frame-delete',
    'pose-frame-preview', 'pose-play-all', 'pose-nudge', 'pose-pair-mode']) assert.match(html, new RegExp(`data-op="${op}"`), op);
  assert.doesNotMatch(html, /data-op="pose-read-positions"/, 'Read positions button removed');
  for (const removed of ['pose-save-as', 'pose-play', 'pose-stop-stand', 'pose-capture', 'pose-add-frame', 'pose-apply-frame', 'pose-frame-up', 'pose-frame-down', 'pose-preview', 'pose-restore', 'pose-joint-tab']) {
    assert.doesNotMatch(html, new RegExp(`data-op="${removed}"`), `${removed} removed`);
  }
  assert.doesNotMatch(html, /data-pose-autosync/, 'auto-apply checkbox removed');
  assert.doesNotMatch(html, /Target pulse|data-pose-pulse|data-pose-slider/, 'Target pulse inputs removed');
  assert.match(html, /data-pose-release-mode/, 'Release ON/OFF switch rendered');
  assert.match(html, /data-pose-jog-mode/, 'Move joints ON/OFF switch rendered on the same page');
  assert.match(html, /data-joint-move-table="pose-designer"/, 'shared Move joints component rendered alongside Release mode');
  assert.match(html, /data-pose-select-all/, 'All checkbox rendered below robot');
  assert.ok(html.indexOf('class="pose-view-filter"') < html.indexOf('<table class="pose-table jm-table">'), 'SHOW bar sits directly above the unified joints table');
  assert.match(html, /href="\/imag\/robot_front\.jpg"/, 'robot diagram rendered');
  for (const group of ['all', 'left_leg', 'right_leg', 'left_arm', 'right_arm']) assert.match(html, new RegExp(`data-view-filter="${group}"`), group);
  assert.match(html, /value="575"[^>]*data-joint-move-input="6"[^>]*data-pose-measured="6" data-min="0" data-max="1000"/, 'editable pulse input shows full 0–1000 range');
  assert.match(html, /data-pose-step-dec="6"[^>]*disabled/, 'jog off by default: minus disabled');
  assert.match(html, /data-pose-step-inc="6"[^>]*disabled/, 'jog off by default: plus disabled');
  assert.doesNotMatch(html, /<th>Frame<\/th><\/tr><\/thead><tbody/, 'Frame column removed from Joints table');
  assert.match(html, /data-pose-duration="0" min="100" max="30000"/);
  assert.match(html, /&lt;b&gt;x&lt;\/b&gt;/); assert.doesNotMatch(html, /<b>x<\/b>/);
  assert.match(text(html), /Unsaved changes/);
  assert.match(html, /data-op="pose-play-all"[^>]*disabled/, 'unsaved: Play all disabled');
  assert.match(text(html), /Play all/);
  assert.doesNotMatch(html, /pose-strip-frame/, 'frame strip boxes removed');
  assert.doesNotMatch(html, /data-op="pose-stop"[^>]*disabled/, 'Stop available');
  assert.doesNotMatch(html, /style="/, 'no inline styles (CSP)');
  assert.match(html, /duration_ms is the transition time into each frame/);
});

test('Release switch ON unlocks whole-limb clicking (outline selected) and turns green only after Release', async () => {
  const h = await readyHarness({ overrides: withConfig(VERIFIED) });
  // Release switch OFF: diagram limbs are not clickable and All checkbox is disabled.
  const offHtml = poseDesignerPanel(h.state);
  assert.doesNotMatch(offHtml, /data-op="pose-limb"/);
  assert.match(offHtml, /data-pose-select-all[^>]*disabled/);

  // Turn Release switch ON: clicking a limb selects all its joints (outline selected, not released yet).
  h.designer.setReleaseMode(true);
  h.designer.toggleGroup('right_arm');
  assert.deepEqual(h.d().selected, [14, 15, 16]);
  const selectedHtml = poseDesignerPanel(h.state);
  assert.match(selectedHtml, /class="pose-limb-zone selected interactive" data-op="pose-limb" data-group="right_arm"/);
  assert.doesNotMatch(selectedHtml, /class="pose-limb-zone selected released/);
  assert.match(selectedHtml, /data-op="pose-joint-dot"/, 'individual servo ID circles are clickable in Release mode');
  assert.doesNotMatch(selectedHtml, /data-pose-select-all[^>]*disabled/);
  assert.doesNotMatch(selectedHtml, /style="/, 'no inline styles (CSP)');

  // After pressing Release, the limb and all 3 joints get the released (green) state.
  await h.designer.release();
  const releasedHtml = poseDesignerPanel(h.state);
  assert.match(releasedHtml, /class="pose-limb-zone selected released interactive" data-op="pose-limb" data-group="right_arm"/);
  assert.match(releasedHtml, /class="pose-joint-dot selected released"/);

  // After pressing Hold, the limb and all 3 joints get the held (red) locked state.
  await h.designer.hold();
  const heldHtml = poseDesignerPanel(h.state);
  assert.match(heldHtml, /class="pose-limb-zone selected held interactive" data-op="pose-limb" data-group="right_arm"/);
  assert.match(heldHtml, /class="pose-joint-dot selected held"/);

  // Turning Release mode ON or picking a limb again shows blue selection outline only (not red from previous Hold).
  h.designer.setReleaseMode(true);
  const reselectHtml = poseDesignerPanel(h.state);
  assert.match(reselectHtml, /class="pose-limb-zone selected interactive" data-op="pose-limb" data-group="right_arm"/);
  assert.doesNotMatch(reselectHtml, /pose-limb-zone selected held/);

  // Toggling a second limb adds all its joints; toggling again deselects it.
  h.designer.toggleGroup('left_arm');
  assert.deepEqual(h.d().selected, [6, 7, 8, 14, 15, 16]);
  h.designer.toggleGroup('right_arm');
  assert.deepEqual(h.d().selected, [6, 7, 8]);
});

test('timeline frame rows are clickable, draggable to reorder, and Play all disables while running', async () => {
  const h = await readyHarness();
  h.state.poseDesigner.project.frames = [{ duration_ms: 500, servos: fullPulses() }, { duration_ms: 3000, servos: fullPulses() }, { duration_ms: 100, servos: fullPulses() }];
  h.state.poseDesigner.selectedFrame = 1;
  const html = poseDesignerPanel(h.state);
  assert.match(html, /data-pose-frame-row="0"/);
  assert.match(html, /class="pose-frame-row selected" draggable="true" data-pose-frame-row="1" aria-selected="true"/);
  assert.match(html, /Total 3\.6 s/);
  h.designer.moveFrameTo(0, 2);
  assert.deepEqual(h.d().project.frames.map(f => f.duration_ms), [3000, 100, 500]);
  assert.equal(h.d().selectedFrame, 2);
  h.designer.setName('smooth_move');
  await h.designer.save();
  assert.doesNotMatch(poseDesignerPanel(h.state), /data-op="pose-play-all"[^>]*disabled/);
  h.designer.setReleaseMode(true);
  h.designer.toggleGroup('right_arm');
  assert.deepEqual(h.d().selected, [14, 15, 16]);
  await h.designer.play();
  assert.deepEqual(h.d().selected, [], 'Play all clears previous joint selection');
  assert.equal(h.d().releaseMode, false, 'Play all turns Release mode off');
  const playingHtml = poseDesignerPanel(h.state);
  assert.match(playingHtml, /data-op="pose-play-all"[^>]*disabled/, 'Play all disabled while playing to avoid overlap');
  assert.match(playingHtml, /class="pose-robot-box playing"/, 'red warning frame shown around robot during Play all');
  assert.match(playingHtml, /Playing — do not touch robot/);
  assert.match(text(playingHtml), /Playing…/);
});

test('saved Pose Designer actions split into Pose (1 frame) before Custom (2+ frames), with Trash only on Pose/Custom', async () => {
  const stored = [];
  const h = await readyHarness({
    overrides: {
      ListUserActions: () => ({ actions: stored.map(a => ({ ...a })) }),
      SaveUserAction: ([name, frames]) => {
        const rest = stored.filter(a => a.name !== name);
        stored.length = 0;
        stored.push(...rest, { name, frames: frames.length, modified: null });
        return { ok: true };
      }
    }
  });
  // 1-frame action -> Pose category.
  await h.designer.capture({ asNewFrame: true });
  h.designer.setName('single_pose');
  await h.designer.save();
  assert.deepEqual(h.d().actions, [{ name: 'single_pose', frames: 1, modified: null }]);
  assert.equal(userActionRecords(h.d().actions)[0].type, 'Pose');

  // 2-frame action -> Custom category (start a new project first so single_pose is kept).
  await h.designer.newProject();
  await h.designer.capture({ asNewFrame: true });
  await h.designer.capture({ asNewFrame: true });
  h.designer.setName('multi_custom');
  await h.designer.save();
  assert.equal(userActionRecords(h.d().actions).find(r => r.name === 'multi_custom').type, 'Custom');

  const libraryState = {
    ...h.state,
    actionsTab: 'library',
    records: [],
    logs: [],
    sequence: [],
    actionSearch: '',
    actionFilter: 'Pose',
    repeats: 1
  };
  const poseHtml = renderers.actions(libraryState);
  assert.ok(poseHtml.indexOf('data-filter="Pose"') < poseHtml.indexOf('data-filter="Custom"'), 'Pose tab sits before Custom');
  assert.doesNotMatch(poseHtml, /data-op="add-action"/, 'Add action shortcut button removed');
  assert.match(poseHtml, /Pose \(1\)/);
  assert.match(poseHtml, /single_pose/);
  assert.doesNotMatch(poseHtml, /multi_custom/);
  assert.match(poseHtml, /data-trash-dropzone/, 'Trash shown on Pose tab');
  assert.match(poseHtml, /data-trash-drag-id="user-action:single_pose"/);

  const customHtml = renderers.actions({ ...libraryState, actionFilter: 'Custom' });
  assert.match(customHtml, /Custom \(1\)/);
  assert.match(customHtml, /multi_custom/);
  assert.doesNotMatch(customHtml, /single_pose/);
  assert.match(customHtml, /USER ACTION/);
  assert.match(customHtml, /data-op="pose-edit-from-library" data-name="multi_custom"/);
  assert.match(customHtml, /draggable="true"[^>]*data-seq-drag-id="user-action:multi_custom"/);
  assert.match(customHtml, /data-trash-dropzone/, 'Trash shown on Custom tab');
  assert.match(customHtml, /data-op="run-record" data-id="user-action:multi_custom"/);
  assert.doesNotMatch(customHtml, /Stand at ease/, 'Custom filter shows only custom items');

  const allHtml = renderers.actions({ ...libraryState, actionFilter: 'All' });
  assert.match(allHtml, /single_pose/);
  assert.match(allHtml, /multi_custom/);
  assert.match(allHtml, /Stand at ease/);
  assert.doesNotMatch(allHtml, /data-trash-dropzone/, 'Trash hidden on All tab');
});

test('Pose Designer usability: view filter, clear selection, auto-apply slider edits and per-frame preview', async () => {
  const h = await readyHarness();
  await h.designer.capture({ asNewFrame: true });
  h.designer.selectGroup('left_arm');
  assert.deepEqual(h.d().selected, [6, 7, 8]);
  h.designer.clearSelection();
  assert.deepEqual(h.d().selected, []);

  // View filter hides other body groups from the table without changing config or frames.
  h.designer.setViewFilter('left_arm');
  const armHtml = poseDesignerPanel(h.state);
  assert.match(armHtml, /data-pose-measured="6"/);
  assert.doesNotMatch(armHtml, /data-pose-measured="1"/);
  assert.doesNotMatch(armHtml, /style="/, 'no inline styles (CSP)');

  // Auto-apply updates the selected frame when commitDraft runs on a valid pulse; invalid values are ignored.
  h.designer.setDraft(6, '700');
  assert.equal(h.designer.commitDraft(6), true);
  assert.equal(h.d().project.frames[0].servos[6], 700);
  h.designer.setDraft(6, '1001'); // outside 0-1000
  assert.equal(h.designer.commitDraft(6), false);
  assert.equal(h.d().project.frames[0].servos[6], 700);

  // Turning auto-apply off keeps edits in draft until Apply to selected frame.
  h.designer.setAutoApply(false);
  h.designer.setDraft(6, '650');
  assert.equal(h.designer.commitDraft(6), false);
  assert.equal(h.d().project.frames[0].servos[6], 700);

  // Per-frame preview selects that frame and sends PreviewPose.
  await h.designer.capture({ asNewFrame: true });
  await h.designer.previewFrame(0);
  assert.equal(h.d().selectedFrame, 0);
  assert.equal(h.calls.at(-1)[0], 'PreviewPose');
});

test('optional frame naming on capture and moving Frame 5 to position 1 keep canonical Pi payload clean', async () => {
  const h = await readyHarness();
  // Capture 4 unnamed frames (default Frame 1..4) and a 5th named frame.
  for (let i = 0; i < 4; i++) await h.designer.capture({ asNewFrame: true });
  h.designer.setNextFrameLabel('raise_hand');
  await h.designer.capture({ asNewFrame: true });
  assert.equal(h.d().nextFrameLabel, '', 'next frame name clears after capture');
  assert.equal(h.d().project.frames[0].label, 'Frame 1');
  assert.equal(h.d().project.frames[3].label, 'Frame 4');
  assert.equal(h.d().project.frames[4].label, 'raise_hand');

  // Move Frame 4 to position 1 (index 0): unnamed Frame 4 keeps its label instead of turning into Frame 1.
  h.designer.moveFrameTo(3, 0);
  assert.deepEqual(h.d().project.frames.map(f => f.label), ['Frame 4', 'Frame 1', 'Frame 2', 'Frame 3', 'raise_hand']);

  // Move "raise_hand" straight to position 1 (index 0).
  h.designer.moveFrameTo(4, 0);
  assert.equal(h.d().selectedFrame, 0);
  assert.equal(h.d().project.frames[0].label, 'raise_hand');

  const html = poseDesignerPanel(h.state);
  assert.match(html, /data-pose-next-label/);
  assert.doesNotMatch(html, /data-pose-frame-pos/, 'position dropdown removed');
  assert.doesNotMatch(html, /pose-selected-banner/, 'editing banner removed');
  assert.doesNotMatch(html, /Drag ⋮⋮ on any row to reorder/, 'drag hint text removed');
  assert.match(html, /data-pose-frame-label="0" value="raise_hand" placeholder="Frame 1"/);
  assert.match(html, /data-pose-frame-label="1" value="Frame 4" placeholder="Frame 2"/);
  assert.doesNotMatch(html, /style="/, 'no inline styles (CSP)');

  // Saving sends only canonical { duration_ms, servos } frames to the gateway validator/Pi.
  h.designer.setName('named_frames_action');
  await h.designer.save();
  const [, saveParams] = h.calls.find(([m]) => m === 'SaveUserAction');
  assert.equal(saveParams[1].length, 5);
  for (const frame of saveParams[1]) assert.deepEqual(Object.keys(frame).sort(), ['duration_ms', 'servos']);
});

test('Reset (newProject with stand) holds all servos, returns robot to startup pose, and clears editor', async () => {
  let resetPoseCalls = 0;
  const h = await readyHarness({ designerOptions: { resetRobotPose: async () => { resetPoseCalls += 1; } } });
  h.designer.selectGroup('left_arm');
  await h.designer.release();
  await h.designer.capture({ asNewFrame: true });
  await h.designer.save();

  await h.designer.newProject({ stand: true });
  assert.equal(resetPoseCalls, 1, 'robot startup pose reset ran');
  assert.deepEqual(h.calls.at(-1), ['HoldBusServoIDs', Array.from({ length: 16 }, (_, i) => i + 1)]);
  assert.equal(h.d().project.frames.length, 0);
  assert.equal(h.d().savedName, null);
  assert.equal(h.d().releaseMode, false);
  assert.deepEqual(h.d().selected, []);
  for (let id = 1; id <= 16; id++) assert.equal(h.d().torque[id], 'held');
  assert.match(h.d().notice.text, /initial startup pose/i);
});

test('Play all holds released joints first and verifies playback started on first click', async () => {
  let verifyCalls = 0;
  let beforeCalls = 0;
  const h = await readyHarness({
    overrides: withConfig(VERIFIED),
    designerOptions: {
      beforeCommand: async () => { beforeCalls += 1; },
      verifyPlayStarted: async ({ retry }) => {
        verifyCalls += 1;
        await retry();
      }
    }
  });
  h.designer.selectGroup('left_arm');
  await h.designer.release();
  await h.designer.capture({ asNewFrame: true });
  await h.designer.save();
  h.calls.length = 0;

  await h.designer.play();
  assert.equal(beforeCalls, 1);
  assert.equal(verifyCalls, 1);
  assert.deepEqual(h.calls[0], ['HoldBusServoIDs', [6, 7, 8]], 'released joints held before PlayUserAction');
  assert.deepEqual(h.calls[1], ['PlayUserAction', ['my_first_action', 1]]);
  assert.deepEqual(h.calls[2], ['PlayUserAction', ['my_first_action', 1]], 'stale stop-flag verification retry');
  assert.equal(h.d().running.kind, 'action');

  // Timeline Clear removes all frames, and Save sits right before Play all in the footer.
  const timelineHtml = poseDesignerPanel(h.state);
  assert.match(timelineHtml, /data-op="pose-frames-clear"[^>]*>Clear<\/button>/);
  assert.match(timelineHtml, /pose-timeline-footer[\s\S]*data-op="pose-save"[\s\S]*data-op="pose-play-all"/);
  h.designer.clearFrames();
  assert.equal(h.d().project.frames.length, 0);
  assert.equal(h.d().selectedFrame, -1);
});

test('1-frame Pose in Pose Designer holds 5 s before returning to stand, and Stop cancels it', async () => {
  let standCalls = 0;
  const timers = new Map();
  let nextId = 1;
  const h = await readyHarness({
    designerOptions: {
      standAfterPose: async () => { standCalls += 1; },
      schedule: (fn, delay) => { const id = nextId++; timers.set(id, { fn, delay }); return id; },
      unschedule: id => { timers.delete(id); }
    }
  });
  await h.designer.capture({ asNewFrame: true });
  await h.designer.save();
  await h.designer.play();
  assert.match(h.d().notice.text, /holding 5 s/);
  const holdTimer = [...timers.values()].find(t => t.delay === 5500);
  assert.ok(holdTimer, 'scheduled 500 ms frame + 5000 ms hold before stand');
  holdTimer.fn();
  assert.equal(standCalls, 1);

  // Stop cancels the pending stand timer so it does not fire later.
  timers.clear();
  await h.designer.play();
  await h.designer.stop({ stand: true });
  assert.equal([...timers.values()].some(t => t.delay === 5500), false);
});

test('editing Action name and saving renames without leaving a duplicate, and warns on duplicate names', async () => {
  const stored = [{ name: 'Test1', frames: 1, modified: null }, { name: 'Test2', frames: 1, modified: null }];
  const h = await readyHarness({
    confirmAnswer: false,
    overrides: {
      ListUserActions: () => ({ actions: stored.map(a => ({ ...a })) }),
      GetUserAction: ([name]) => ({ schema_version: 1, name, frames: [{ duration_ms: 500, servos: fullPulses() }] }),
      SaveUserAction: ([name, frames]) => {
        const rest = stored.filter(a => a.name !== name);
        stored.length = 0;
        stored.push(...rest, { name, frames: frames.length, modified: null });
        return { ok: true };
      },
      RenameUserAction: ([oldName, newName]) => {
        const item = stored.find(a => a.name === oldName);
        if (item) item.name = newName;
        return { ok: true };
      },
      DeleteUserAction: ([name]) => {
        const rest = stored.filter(a => a.name !== name);
        stored.length = 0;
        stored.push(...rest);
        return { ok: true };
      }
    }
  });
  await h.designer.toggleLibrary();
  const listHtml = poseDesignerPanel(h.state);
  assert.doesNotMatch(listHtml, /data-op="pose-rename"/, 'Rename button removed from saved list');

  // Open Test1, try renaming to existing Test2 (case-insensitive check) -> blocked with clear notice.
  await h.designer.open('Test1');
  h.designer.setName('test2');
  assert.match(poseDesignerPanel(h.state), /data-pose-name-dup/, 'inline duplicate warning shown');
  await h.designer.save();
  assert.match(h.d().notice.text, /already exists/);
  assert.equal(h.d().savedName, 'Test1', 'not overwritten when user cancels');

  // Rename Test1 -> Test3 by editing Action name and saving -> deletes old Test1 so no duplicate remains.
  h.designer.setName('Test3');
  await h.designer.save();
  assert.equal(h.d().savedName, 'Test3');
  assert.deepEqual(stored.map(a => a.name).sort(), ['Test2', 'Test3']);
  assert.match(h.d().notice.text, /Renamed Test1 to Test3/);
});

test('Move joints (±10) switch unlocks live − / + click/hold and blocks out-of-limit movement', async () => {
  const h = await readyHarness();
  h.state.positions = [...POSE];
  h.state.positionsAt = Date.now();

  // OFF by default: nudging is refused and sends nothing.
  assert.equal(await h.designer.nudgeServo(6, 10), false);
  assert.ok(!h.methods().includes('SetBusServoPulse'));

  // Turn Move joints ON: unpicked joint stays locked until Pick is ticked, and diagram dots never get green jog-active highlight.
  h.designer.setJogMode(true);
  assert.equal(h.d().jogMode, true);
  assert.equal(h.d().releaseMode, false);
  assert.match(poseDesignerPanel(h.state), /<strong>Move joints<\/strong>/);
  assert.equal(await h.designer.nudgeServo(6, 10), false, 'must tick Pick on ID 6 first');
  assert.match(poseDesignerPanel(h.state), /data-pose-step-inc="6"[^>]*disabled/, 'unpicked row controls stay disabled');
  h.designer.toggleServo(6, true);
  assert.equal(await h.designer.nudgeServo(6, 10), true);
  assert.deepEqual(h.calls.at(-1), ['SetBusServoPulse', [110, 1, 6, 585]]);
  assert.equal(h.d().activeJogId, 6);
  assert.doesNotMatch(poseDesignerPanel(h.state), /jog-active/, 'diagram joint dots do not light up green in Move joints');
  assert.match(poseDesignerPanel(h.state), /value="585" data-joint-move-slider="6"/);
  assert.equal(h.state.positions[5], 585);
  assert.equal(await h.designer.nudgeServo(6, -10, { liveOnly: true }), true);
  assert.deepEqual(h.calls.at(-1), ['SetBusServoPulse', [110, 1, 6, 575]]);

  // Full 0–1000 range: arm servo ID 6 can move past 150/850 (e.g. to 950 or 50) for object pickup.
  assert.equal(await h.designer.setServoPulse(6, 950, { liveOnly: true }), true);
  assert.deepEqual(h.calls.at(-1), ['SetBusServoPulse', [200, 1, 6, 950]]);

  // Near min boundary (4): −10 clamps cleanly to exact min 0, then another −10 is blocked.
  h.state.positions[5] = 4; h.state.positionsAt = Date.now() + 5;
  assert.equal(await h.designer.nudgeServo(6, -10, { liveOnly: true }), true);
  assert.deepEqual(h.calls.at(-1), ['SetBusServoPulse', [110, 1, 6, 0]]);

  // Boundary check: full 0–1000 limits. At min (0), − is blocked; at max (1000), + is blocked.
  const callsBeforeBounds = h.calls.length;
  const minHtml = poseDesignerPanel(h.state);
  assert.match(minHtml, /data-pose-step-dec="6"[^>]*disabled/, 'at min: minus button disabled');
  assert.doesNotMatch(minHtml, /data-pose-step-inc="6"[^>]*disabled/, 'at min: plus button enabled');
  assert.equal(await h.designer.nudgeServo(6, -10), false);
  assert.match(h.d().notice.text, /reached its limit \(0–1000\)/);
  assert.equal(h.calls.length, callsBeforeBounds, 'nothing sent past min');

  h.state.positions[5] = 1000; h.state.positionsAt = Date.now() + 20;
  const maxHtml = poseDesignerPanel(h.state);
  assert.match(maxHtml, /data-pose-step-inc="6"[^>]*disabled/, 'at max: plus button disabled');
  assert.equal(await h.designer.nudgeServo(6, 10), false);
  assert.equal(h.calls.length, callsBeforeBounds, 'nothing sent past max');

  // Out-of-range measured reading (e.g. -5 < 0): both buttons locked and neither direction moves.
  h.state.positions[5] = -5; h.state.positionsAt = Date.now() + 30;
  const outHtml = poseDesignerPanel(h.state);
  assert.match(outHtml, /data-pose-step-dec="6"[^>]*disabled/);
  assert.match(outHtml, /data-pose-step-inc="6"[^>]*disabled/);
  assert.match(outHtml, /Out of limit \(0–1000\)/);
  assert.equal(await h.designer.nudgeServo(6, 10), false);
  assert.equal(await h.designer.nudgeServo(6, -10), false);
  assert.equal(h.calls.length, callsBeforeBounds, 'nothing sent when out of range');
});

test('Set zero point adds a Zero point frame without moving the robot, and runs RunActionFrom(ActionGroups, stand_slow, 1) only when played', async () => {
  const h = await readyHarness({ overrides: withConfig(VERIFIED) });
  h.designer.selectGroup('left_arm');
  await h.designer.release();
  await h.designer.capture({ asNewFrame: true });
  const callsBefore = h.calls.length;

  assert.match(poseDesignerPanel(h.state), /data-op="pose-frame-zero"[^>]*>Set zero point<\/button>/);
  h.designer.addZeroPointFrame();

  assert.equal(h.calls.length, callsBefore, 'clicking Set zero point sends zero robot commands');
  assert.equal(h.d().torque[6], 'released', 'released arm stays released until played');
  assert.equal(h.d().project.frames.length, 2, 'appends new frame without clearing existing frames');
  assert.equal(h.d().selectedFrame, 1);
  assert.equal(h.d().project.frames[1].label, 'Zero point');
  assert.equal(h.d().project.frames[1].zeroPoint, true);

  // Pressing ▶ (previewFrame) on the Zero point frame runs RunActionFrom('ActionGroups', 'stand_slow', 1).
  await h.designer.previewFrame(1);
  assert.deepEqual(h.calls.slice(callsBefore), [['RunActionFrom', ['ActionGroups', 'stand_slow', 1]]]);
  assert.equal(h.d().torque[6], 'held', 'stand_slow energizes servos when played');

  // Capturing after Zero point counts separately: Frame 1 -> Zero point -> Frame 2 (not Frame 3).
  await h.designer.capture({ asNewFrame: true });
  assert.deepEqual(h.d().project.frames.map(f => f.label), ['Frame 1', 'Zero point', 'Frame 2']);
});

test('Release mode allows clicking individual servo IDs on the robot diagram, and Pair move synchronizes L↔R twins', async () => {
  const h = await readyHarness({ overrides: withConfig(VERIFIED) });
  h.state.positions = [...POSE];
  h.state.positionsAt = Date.now();

  // Release mode ON exposes individual servo dot click targets (data-op="pose-joint-dot").
  h.designer.setReleaseMode(true);
  const relHtml = poseDesignerPanel(h.state);
  assert.match(relHtml, /data-pose-dot-id="3" data-op="pose-joint-dot" data-id="3"/);
  h.designer.toggleServo(3, true);
  h.designer.toggleServo(11, true);
  assert.deepEqual(h.d().selected, [3, 11]);
  assert.match(poseDesignerPanel(h.state), /ID 03[\s\S]*ID 11/);

  // Turn Move joints ON + Mirror pair mode: selecting ID 06 automatically selects its twin ID 14 (and untoggling removes both).
  h.designer.clearSelection();
  h.designer.setJogMode(true);
  h.designer.setPairMode('mirror');
  h.designer.toggleServo(6, true);
  assert.deepEqual(h.d().selected, [6, 14], 'toggling ID 06 in Pair mode also ticks partner ID 14');
  h.designer.toggleServo(6, false);
  assert.deepEqual(h.d().selected, [], 'untoggling ID 06 in Pair mode also unticks partner ID 14');
  // Switching from Single to Mirror while ID 03 is already selected adds its twin ID 11 automatically.
  h.designer.setPairMode('off');
  h.designer.toggleServo(3, true);
  assert.deepEqual(h.d().selected, [3]);
  h.designer.setPairMode('mirror');
  assert.deepEqual(h.d().selected, [3, 11]);

  assert.match(poseDesignerPanel(h.state), /↔ ID 11 ±/);
  assert.equal(await h.designer.nudgeServo(3, 10, { liveOnly: true }), true);
  assert.deepEqual(h.calls.at(-1), ['SetBusServoPulse', [110, 2, 3, 510, 11, 490]]);
  assert.equal(h.state.positions[2], 510);
  assert.equal(h.state.positions[10], 490);
  assert.equal(h.d().activeJogId, 3);
  assert.equal(h.d().activeJogPairId, 11);

  // Typing an exact pulse in Same (+/+) pair mode moves both twin servos by the same delta.
  h.designer.setPairMode('same');
  assert.equal(await h.designer.setServoPulse(3, 560, { liveOnly: true }), true);
  assert.deepEqual(h.calls.at(-1), ['SetBusServoPulse', [200, 2, 3, 560, 11, 540]]);
  assert.equal(h.state.positions[2], 560);
  assert.equal(h.state.positions[10], 540);

  // On-demand snapshot refresh reads GetBusServosPulse once and updates displayed values.
  const beforeRefresh = h.calls.length;
  assert.equal(await h.designer.refreshPositions(), true);
  assert.deepEqual(h.calls.slice(beforeRefresh), [['GetBusServosPulse', ['angularReadback']]]);
  assert.equal(h.state.positions[2], 500);
});

test('Stand object button sits next to Set zero point and calls StandLegsOnly(2000) without changing arm torque', async () => {
  const h = await readyHarness({ overrides: withConfig(VERIFIED) });
  h.designer.selectGroup('left_arm');
  await h.designer.release();
  assert.equal(h.d().torque[6], 'released');

  const html = poseDesignerPanel(h.state);
  assert.match(html, /data-op="pose-frame-zero"[^>]*>Set zero point<\/button>\s*<button[^>]*data-op="pose-stand-legs"[^>]*>Stand object<\/button>/);

  const callsBefore = h.calls.length;
  assert.equal(await h.designer.standLegsOnly(2000), true);
  assert.deepEqual(h.calls.slice(callsBefore), [
    ['StandLegsOnly', [2000]],
    ['GetBusServosPulse', ['angularReadback']]
  ]);
  assert.equal(h.d().torque[1], 'held', 'leg servo marked held');
  assert.equal(h.d().torque[11], 'held', 'right leg servo marked held');
  assert.equal(h.d().torque[6], 'released', 'released arm stays released');

  // Torque badge visibility: Released hides when Move joints is ON, and Holding appears ONLY after pressing Hold.
  assert.match(poseDesignerPanel(h.state), /ID 06[\s\S]*?Released/, 'Released badge visible outside Move joints');
  assert.doesNotMatch(poseDesignerPanel(h.state), />Holding</, 'Holding badge does not appear from StandLegsOnly or Move joints');
  h.designer.setJogMode(true);
  assert.doesNotMatch(poseDesignerPanel(h.state), />Released</, 'Released badge hidden when Move joints is ON');
  h.designer.toggleServo(6, true);
  await h.designer.nudgeServo(6, 10, { liveOnly: true });
  assert.doesNotMatch(poseDesignerPanel(h.state), />Holding</, 'nudging in Move joints does not show Holding badge');
  h.designer.selectGroup('left_arm');
  await h.designer.hold();
  assert.match(poseDesignerPanel(h.state), />Holding</, 'Holding badge appears after pressing Hold');

  // Per-group All checkbox next to group headers (Left arm, Right arm, Left leg, Right leg).
  h.designer.clearSelection();
  h.designer.setPairMode('off');
  assert.match(poseDesignerPanel(h.state), /data-pose-group-all="left_arm"/);
  h.designer.setGroupSelected('left_arm', true);
  assert.deepEqual(h.d().selected, [6, 7, 8]);
  assert.match(poseDesignerPanel(h.state), /data-pose-group-all="left_arm" checked/);
  h.designer.setGroupSelected('right_arm', true);
  assert.deepEqual(h.d().selected, [6, 7, 8, 14, 15, 16]);
  h.designer.setGroupSelected('left_arm', false);
  assert.deepEqual(h.d().selected, [14, 15, 16]);
});

test('Timeline Edit loads the frame into the main Pose Designer joints table with frame header and Save/Cancel', async () => {
  const h = await readyHarness({ overrides: withConfig(VERIFIED) });
  await h.designer.capture({ asNewFrame: true });
  await h.designer.capture({ asNewFrame: true });

  const tableHtml = poseDesignerPanel(h.state);
  assert.doesNotMatch(tableHtml, /<th>Check<\/th>/, 'Check column header removed');
  assert.doesNotMatch(tableHtml, />Ready<\/span>/, 'Ready status badge removed from Timeline rows');
  assert.match(tableHtml, /data-op="pose-frame-edit" data-index="0"[^>]*>Edit<\/button>/);
  assert.doesNotMatch(tableHtml, /class="pose-edit-banner"/, 'no edit banner before Edit is clicked');

  // Click Edit on Frame 1 -> shows frame title banner above the main Joints table and Save/Cancel below it.
  h.designer.toggleEditFrame(0);
  const editHtml = poseDesignerPanel(h.state);
  assert.doesNotMatch(editHtml, /class="pose-frame-editor"/, 'no separate duplicate editor under Timeline');
  assert.match(editHtml, /class="pose-edit-banner"[^>]*><strong>Editing: Frame 1<\/strong>/);
  assert.match(editHtml, /data-op="pose-frame-edit-save"[^>]*>Save<\/button>/);
  assert.match(editHtml, /data-op="pose-frame-edit-cancel"[^>]*>Cancel<\/button>/);
  assert.doesNotMatch(editHtml, /style="/, 'strict CSP: no inline styles');

  // Controls stay locked while Move joints is OFF or Pick is not ticked.
  assert.match(editHtml, /data-pose-step-inc="6"[^>]*disabled/, 'locked while Move joints is OFF');
  assert.equal(await h.designer.setServoPulse(6, 620), false, 'refused while Move joints is OFF');
  h.designer.setJogMode(true);
  assert.equal(await h.designer.setServoPulse(6, 620), false, 'refused until Pick is ticked on ID 6');
  h.designer.toggleServo(6, true);

  // Adjust ID 6 pulse in edit draft; original Frame 1 is unchanged until Save is pressed.
  assert.equal(await h.designer.setServoPulse(6, 620), true);
  assert.equal(h.d().editingDraft[6], 620);
  assert.equal(h.d().project.frames[0].servos[6], 575, 'not committed before Save');
  assert.equal(await h.designer.nudgeServo(6, 10), true);
  assert.equal(h.d().editingDraft[6], 630);

  // Cancel discards edits cleanly.
  h.designer.cancelEditFrame();
  assert.equal(h.d().project.frames[0].servos[6], 575, 'Cancel discards draft changes');
  assert.equal(h.d().editingFrame, null);

  // Edit again and press Save -> commits to Frame 1 only (Frame 2 stays untouched).
  h.designer.toggleEditFrame(0);
  await h.designer.setServoPulse(6, 640);
  assert.equal(h.designer.saveEditFrame(), true);
  assert.equal(h.d().project.frames[0].servos[6], 640);
  assert.equal(h.d().project.frames[1].servos[6], 575, 'other frames stay unchanged');
  assert.equal(h.d().editingFrame, null);

  // Pressing ▶ on Frame 1 updates displayed servo positions in state.positions and measured.
  await h.designer.previewFrame(0);
  assert.equal(h.d().measured[6], 640, 'preview updates displayed servo position to frame target');
  assert.equal(h.state.positions[5], 640);

  // Edit Frame 2 using BOTH Release mode (hand-posed readback) AND Move joints, then Save.
  let handPose = [...POSE];
  handPose[5] = 710; // ID 6 moved by hand while released
  handPose[13] = 300; // ID 14 NOT released — must not overwrite Frame 2's ID 14
  const h2 = await readyHarness({
    overrides: {
      ...withConfig(VERIFIED),
      GetBusServosPulse: () => [...handPose]
    }
  });
  await h2.designer.capture({ asNewFrame: true }); // Frame 1 gets handPose
  handPose[5] = 575; handPose[13] = 425;
  await h2.designer.capture({ asNewFrame: true }); // Frame 2 starts with ID 6=575, ID 14=425
  h2.designer.toggleEditFrame(1);
  h2.designer.setReleaseMode(true);
  h2.designer.toggleServo(6, true);
  await h2.designer.release();
  handPose[5] = 720; handPose[13] = 310;
  await h2.designer.refreshPositions({ silent: true, domOnly: true });
  assert.equal(h2.d().editingDraft[6], 720, 'released joint updates editingDraft live from hand posing');
  assert.equal(h2.d().editingDraft[14], 425, 'unreleased joint keeps Frame 2 value untouched');
  // Now also fine-tune ID 14 using Move joints and Save both changes together.
  h2.designer.setJogMode(true);
  h2.designer.toggleServo(14, true);
  await h2.designer.setServoPulse(14, 390);
  assert.equal(h2.designer.saveEditFrame(), true);
  assert.equal(h2.d().project.frames[1].servos[6], 720, 'Release-mode hand edit saved to Frame 2');
  assert.equal(h2.d().project.frames[1].servos[14], 390, 'Move-joints edit saved to Frame 2');
});
