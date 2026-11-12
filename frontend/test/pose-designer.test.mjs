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
  moveFrame, normalizeActionList, normalizeUserAction, describeError, designerBlocker, DESIGNER_METHODS, POSE_METHODS, MAX_FRAMES, DEMO_TEXT,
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
  assert.equal(pulseError(servo, 150), ''); assert.equal(pulseError(servo, 850), '');
  for (const bad of [149, 851, 500.5, NaN]) assert.notEqual(pulseError(servo, bad), '');
  assert.equal(parseWhole('500'), 500); assert.ok(Number.isNaN(parseWhole('5.5'))); assert.ok(Number.isNaN(parseWhole('')));
});

test('a frame needs a valid pulse for every configured servo; failed IDs are named', () => {
  const c = config();
  assert.deepEqual(frameProblems(makeFrame(fullPulses(), 500), c).errors, []);
  const pulses = fullPulses(); delete pulses[3]; pulses[6] = 900; pulses[20] = 500;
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
  const values = [...POSE]; values[3] = null; values[14] = 900; // ID 4 missing, ID 15 outside 150–850
  const bad = pulsesFromReadback(values, c);
  assert.deepEqual(bad.failedIds, [4, 15]);
  assert.equal(bad.measured[15], 900, 'the reading is still shown');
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
function harness({ reply = () => [], confirmAnswer = true, name = 'my_first_action', extra = {} } = {}) {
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
    schedule: () => 1, unschedule: () => {} });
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
  assert.deepEqual(h.d().project.frames, [{ duration_ms: 500, servos: fullPulses() }]);
  assert.equal(h.d().dirty, true);
  h.designer.setDraft(1, '650'); h.designer.setDraft(6, '900');
  h.designer.applyToFrame();
  assert.deepEqual(h.d().failedIds, [6], '900 is outside 150–850');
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

test('ready page: toolbar, joint selector, joint table and timeline; names are escaped', async () => {
  const h = await readyHarness({ overrides: { GetActionDesignerConfig: () => ({ ...structuredClone(CONFIG), servos: CONFIG.servos.map(s => s.id === 1 ? { ...s, name: '<b>x</b>' } : s) }) } });
  await h.designer.capture({ asNewFrame: true });
  const html = poseDesignerPanel(h.state);
  for (const op of ['pose-new', 'pose-load', 'pose-save', 'pose-save-as', 'pose-play', 'pose-stop', 'pose-stop-stand',
    'pose-release', 'pose-capture', 'pose-hold', 'pose-add-frame', 'pose-capture-frame', 'pose-frame-duplicate', 'pose-frame-delete',
    'pose-frame-up', 'pose-frame-down', 'pose-preview', 'pose-play-all', 'pose-apply-frame', 'pose-restore']) assert.match(html, new RegExp(`data-op="${op}"`), op);
  for (const group of ['all', 'left_leg', 'right_leg', 'left_arm', 'right_arm']) assert.match(html, new RegExp(`data-group="${group}"`), group);
  assert.match(html, /data-pose-pulse="6" min="150" max="850" step="1" value="575"/);
  assert.match(html, /data-pose-slider="6" min="150" max="850"/);
  assert.match(html, /data-pose-duration="0" min="100" max="30000"/);
  assert.match(html, /&lt;b&gt;x&lt;\/b&gt;/); assert.doesNotMatch(html, /<b>x<\/b>/);
  assert.match(text(html), /Unsaved changes/);
  assert.match(html, /data-op="pose-play"[^>]*disabled/, 'unsaved: Play once disabled');
  assert.doesNotMatch(html, /data-op="pose-stop"[^>]*disabled/, 'Stop available');
  assert.doesNotMatch(html, /style="/, 'no inline styles (CSP)');
  assert.match(html, /duration_ms is the transition time into each frame/);
});

test('timeline strip: one block per frame, width class from duration, selection marked', async () => {
  const h = await readyHarness();
  h.state.poseDesigner.project.frames = [{ duration_ms: 500, servos: { 1: 500 } }, { duration_ms: 3000, servos: { 1: 600 } }, { duration_ms: 100, servos: { 1: 400 } }];
  h.state.poseDesigner.selectedFrame = 1;
  const html = poseDesignerPanel(h.state);
  assert.match(html, /class="pose-strip-frame span-2" data-op="pose-frame-select" data-index="0"/);
  assert.match(html, /class="pose-strip-frame span-12 selected" data-op="pose-frame-select" data-index="1" aria-pressed="true"/);
  assert.match(html, /class="pose-strip-frame span-1" data-op="pose-frame-select" data-index="2"/);
  assert.match(html, /3 frame\(s\) · 3\.6 s/);
});
