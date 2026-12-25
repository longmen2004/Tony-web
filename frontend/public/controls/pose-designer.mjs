// Actions & dance → Pose Designer V1: state, validation and the controller.
// The page layout is components/pose-designer.mjs; clicks are wired in app.js.
//
// Workflow (all through the gateway's /commands route and its catalog):
//   1. GetActionDesignerConfig()          servo IDs, names, groups and pulse limits from the Pi.
//   2. Release selected joints            UnloadBusServoIDs(...ids)  (legs/all body: confirm support)
//      Capture current pose               GetBusServosPulse('angularReadback'), all-or-nothing
//      Hold selected joints               HoldBusServoIDs(...ids)
//   3. Timeline of frames                 { duration_ms, servos: { id: pulse } }, edited in the browser
//      Preview selected frame             PreviewPose(frame)
//   4. Save to robot / Save as            SaveUserAction(name, frames, overwrite)
//      Load / rename / delete             ListUserActions(), GetUserAction(name),
//                                         RenameUserAction(old, new), DeleteUserAction(name)
//      Play once / Stop / Stop & stand    PlayUserAction(name, 1), StopUserAction(),
//                                         StopUserActionAndStand()
// Nothing here releases torque by itself, and nothing loops: Play is always repeat = 1.
// Only action NAMES are sent; the Pi chooses the file location (UserActions folder).
import { readArray, hasCommand } from '../ui-core.mjs';
import { ready } from '../shared/view-helpers.mjs';
import { classifyError } from './servo-status.mjs';
import { BODY_GROUPS, GROUP_IDS, statusJointName, statusJointGroup, pairPartnerOf } from '../shared/servo-joints.mjs';

export const SCHEMA_VERSION = 1;
export const DURATION = { min: 100, max: 30000, default: 500 };
// Same limit as the gateway (16 KiB request body).
export const MAX_FRAMES = 64;
export const NAME_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
export const PULSE = { min: 0, max: 1000 };
export const PLAY_REPEAT = 1;
export const POSE_HOLD_MS = 5000;
export const JOG_STEP = 10;
// Factory ActionGroups/stand_slow.d6a standing pose pulses (IDs 1..16).
export const STAND_SLOW_PULSES = Object.freeze({
  1: 500, 2: 388, 3: 500, 4: 594, 5: 500,
  6: 575, 7: 800, 8: 725,
  9: 500, 10: 612, 11: 500, 12: 406, 13: 500,
  14: 425, 15: 200, 16: 275
});

export const DESIGNER_METHODS = ['GetActionDesignerConfig', 'PreviewPose', 'SaveUserAction', 'ListUserActions', 'GetUserAction',
  'RenameUserAction', 'DeleteUserAction', 'PlayUserAction', 'StopUserAction', 'StopUserActionAndStand'];
export const POSE_METHODS = ['UnloadBusServoIDs', 'GetBusServosPulse', 'HoldBusServoIDs'];

export const DEMO_TEXT = 'The demo does not simulate Pose Designer. Connect a robot whose software provides GetActionDesignerConfig.';

// ---------- State ----------

export const emptyProject = (name = '') => ({ schema_version: SCHEMA_VERSION, name, frames: [] });

export function freshDesigner() {
  return {
    phase: 'idle', configEpoch: null, config: null, error: '',
    project: emptyProject(), savedName: null, dirty: false, framesDirty: false, rev: 0,
    selectedFrame: -1, editingFrame: null, editingDraft: null, group: null, selected: [], jointTab: 'release', releaseMode: false, jogMode: false, pairMode: 'off', activeJogId: null, activeJogPairId: null, diagramAction: null, viewFilter: 'all', autoApply: true,
    nextFrameLabel: '', draft: {},
    measured: {}, measuredAt: null, torque: {}, heldByButton: {},
    activity: null, running: null, failedIds: [], failures: [], notice: null,
    libraryOpen: false, actions: null, actionsEpoch: null, actionsError: '', actionsLoading: false
  };
}

// Convert normalized robot UserActions into Actions → Library cards:
// 1-frame actions go into the Pose category; multi-frame actions go into Custom.
export function userActionRecords(actions) {
  if (!Array.isArray(actions)) return [];
  return actions.filter(item => item && typeof item.name === 'string' && NAME_PATTERN.test(item.name)).map(item => {
    const frameCount = int(item.frames) ? item.frames : null;
    const isSingleFrame = frameCount === 1;
    return {
      id: `user-action:${item.name}`,
      kind: 'user-action',
      name: item.name,
      library: 'UserActions',
      action: item.name,
      type: isSingleFrame ? 'Pose' : 'Custom',
      icon: 'servo',
      frames: frameCount,
      durationMs: int(item.durationMs) ? item.durationMs : int(item.duration_ms) ? item.duration_ms : null,
      modified: typeof item.modified === 'string' ? item.modified : null,
      description: frameCount
        ? (isSingleFrame
          ? 'Single-frame pose saved on robot.'
          : `Pose Designer action (${frameCount} frames) saved on robot.`)
        : 'Pose Designer action saved on robot.'
    };
  });
}

// ---------- Configuration from the Pi ----------

const int = value => Number.isSafeInteger(value);

// GetActionDesignerConfig -> { ok, config | error }. Lenient about the container shape
// (servos as a list or an object keyed by ID; min/max or limit_min/limit_max) but strict
// about values: a servo without valid limits is left out and listed in invalidIds.
export function normalizeConfig(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: 'The robot returned an invalid Pose Designer configuration.' };
  if (raw.schema_version !== undefined && raw.schema_version !== SCHEMA_VERSION) {
    return { ok: false, error: `The robot uses Pose Designer schema ${raw.schema_version}; this website supports schema ${SCHEMA_VERSION}.` };
  }
  const list = Array.isArray(raw.servos) ? raw.servos
    : raw.servos && typeof raw.servos === 'object' ? Object.entries(raw.servos).map(([id, value]) => ({ ...(value || {}), id: Number(id) })) : [];
  const reportedGroups = raw.groups && typeof raw.groups === 'object' ? raw.groups : {};
  const groupOf = {};
  for (const group of GROUP_IDS) for (const id of Array.isArray(reportedGroups[group]) ? reportedGroups[group] : []) if (int(id)) groupOf[id] = group;
  const servos = [], invalidIds = [], mismatchIds = [];
  for (const item of list) {
    const id = Number(item?.id);
    const min = item?.min ?? item?.limit_min, max = item?.max ?? item?.limit_max;
    if (!int(id) || id < 1 || id > 253 || !int(min) || !int(max) || min < PULSE.min || max > PULSE.max || min > max || servos.some(s => s.id === id)) {
      invalidIds.push(item?.id ?? '?'); continue;
    }
    const statusName = statusJointName(id), statusGroup = statusJointGroup(id);
    const reported = GROUP_IDS.includes(item.group) ? item.group : groupOf[id] || null;
    if (reported && statusGroup && reported !== statusGroup) mismatchIds.push(id);
    const name = typeof item.name === 'string' && item.name.trim() ? item.name.trim().slice(0, 40) : statusName || `Servo ${id}`;
    servos.push({ id, name, group: reported || statusGroup, min, max });
  }
  servos.sort((a, b) => a.id - b.id);
  if (!servos.length) return { ok: false, error: 'The robot configuration lists no servo with valid pulse limits.' };
  const d = raw.duration_ms && typeof raw.duration_ms === 'object' ? raw.duration_ms : {};
  let min = int(d.min) ? Math.max(DURATION.min, d.min) : DURATION.min;
  let max = int(d.max) ? Math.min(DURATION.max, d.max) : DURATION.max;
  if (min > max) { min = DURATION.min; max = DURATION.max; }
  const maxFrames = int(raw.max_frames) && raw.max_frames >= 1 ? Math.min(raw.max_frames, MAX_FRAMES) : MAX_FRAMES;
  // Mapping trust flags: only an explicit `true` counts; anything else (absent, "true", 1) is false.
  const mappingVerified = raw.mapping_verified === true;
  const groupTorqueRelease = raw.group_torque_release_enabled === true;
  const mappingNotice = typeof raw.mapping_notice === 'string' ? raw.mapping_notice.trim().slice(0, 500) : '';
  return { ok: true, config: { schema_version: SCHEMA_VERSION, servos, duration: { min, max }, maxFrames, invalidIds, mismatchIds,
    mappingVerified, mappingNotice, groupTorqueRelease } };
}

// While the robot has not enabled group torque release (its joint mapping is unverified),
// only an exact individual-ID selection may be released. Returns the refusal text, or ''.
export const GROUP_RELEASE_BLOCKED = 'Release is disabled for All body / body-group selections because the robot reports its joint mapping as unverified. Select the exact servo IDs individually (tick each joint in the table) to release them.';
export function releaseBlocker(d) {
  if (!d?.config) return '';
  return d.group !== 'custom' && !d.config.groupTorqueRelease ? GROUP_RELEASE_BLOCKED : '';
}

export const servoById = (config, id) => config?.servos.find(s => s.id === id) || null;
export const configIds = config => (config?.servos || []).map(s => s.id);

// IDs for a selector group: 'all' or one of BODY_GROUPS.
export function idsForGroup(config, group) {
  if (group === 'all') return configIds(config);
  return (config?.servos || []).filter(s => s.group === group).map(s => s.id);
}

// Releasing any leg joint (or a joint without a known group) can drop the robot.
export function releaseNeedsSupport(ids, config) {
  const legs = new Set(BODY_GROUPS.filter(g => g.leg).map(g => g.id));
  return ids.some(id => { const servo = servoById(config, id); return !servo?.group || legs.has(servo.group); });
}

// ---------- Validation ----------

export function nameError(name) {
  if (typeof name !== 'string' || !name.trim()) return 'Enter an action name.';
  if (!NAME_PATTERN.test(name)) return 'Action names use 1–64 letters, numbers, underscores or hyphens (no spaces, dots or slashes).';
  return '';
}
export function durationError(value, config) {
  const { min, max } = config?.duration || DURATION;
  return int(value) && value >= min && value <= max ? '' : `Duration must be a whole number of milliseconds from ${min} to ${max}.`;
}
export function pulseError(servo, value) {
  if (!servo) return 'This servo is not in the robot configuration.';
  return int(value) && value >= PULSE.min && value <= PULSE.max ? '' : `pulse must be a whole number from ${PULSE.min} to ${PULSE.max}`;
}
// "123" -> 123; anything else (empty, 1.5, text) -> NaN so validation reports it.
export function parseWhole(text) {
  const value = typeof text === 'number' ? text : String(text ?? '').trim();
  if (typeof value === 'number') return value;
  return /^-?\d+$/.test(value) ? Number(value) : NaN;
}

// Every configured servo needs a valid pulse; unknown IDs are refused as well.
export function servoProblems(servos, config) {
  const failures = [];
  for (const servo of config?.servos || []) {
    const value = servos?.[servo.id];
    if (value === undefined || value === null) failures.push({ id: servo.id, reason: 'no pulse' });
    else { const error = pulseError(servo, value); if (error) failures.push({ id: servo.id, reason: error }); }
  }
  for (const key of Object.keys(servos || {})) {
    const id = Number(key);
    if (!servoById(config, id)) failures.push({ id, reason: 'not in the robot configuration' });
  }
  return failures;
}
export function frameProblems(frame, config) {
  const errors = [];
  const durationProblem = durationError(frame?.duration_ms, config);
  if (durationProblem) errors.push(durationProblem);
  const failures = servoProblems(frame?.servos, config);
  if (failures.length) errors.push(`Invalid pulse for ${failureText(failures)}.`);
  return { errors, failures, failedIds: failures.map(f => f.id) };
}
export function projectProblems(project, config) {
  const errors = [], failedIds = new Set();
  const named = nameError(project?.name);
  if (named) errors.push(named);
  const frames = project?.frames || [];
  const maxFrames = config?.maxFrames || MAX_FRAMES;
  if (!frames.length) errors.push('Add at least one frame.');
  if (frames.length > maxFrames) errors.push(`An action can have at most ${maxFrames} frames.`);
  frames.forEach((frame, index) => {
    const problem = frameProblems(frame, config);
    problem.errors.forEach(error => errors.push(`Frame ${index + 1}: ${error}`));
    problem.failedIds.forEach(id => failedIds.add(id));
  });
  return { errors, failedIds: [...failedIds].sort((a, b) => a - b) };
}
export function failureText(failures) {
  return failures.map(f => `ID ${f.id} (${f.reason})`).join(', ');
}

// GetBusServosPulse result -> pulses for every configured servo, or the failed IDs.
// The website's position read is ordered by bus ID (index = ID - 1), as on Overview.
export function pulsesFromReadback(result, config) {
  const values = readArray(result);
  const pulses = {}, measured = {}, failures = [];
  for (const servo of config?.servos || []) {
    const value = values[servo.id - 1];
    if (!int(value)) { failures.push({ id: servo.id, reason: 'no valid reading' }); continue; }
    measured[servo.id] = value;
    if (value < PULSE.min || value > PULSE.max) failures.push({ id: servo.id, reason: `reading ${value} is outside ${PULSE.min}–${PULSE.max}` });
    else pulses[servo.id] = value;
  }
  return { pulses, measured, failures, failedIds: failures.map(f => f.id) };
}

// ---------- Frames and the canonical payload ----------

export function cleanFrameLabel(text) {
  return typeof text === 'string' ? text.trim().slice(0, 40) : '';
}
export function nextDefaultFrameLabel(frames = []) {
  let max = frames.filter(f => !/^Zero point\b/i.test(String(f?.label || '').trim())).length;
  for (const frame of frames) {
    const match = /^Frame\s+(\d+)$/i.exec(String(frame?.label || '').trim());
    if (match) max = Math.max(max, Number(match[1]));
  }
  return `Frame ${max + 1}`;
}
export function makeFrame(pulses, durationMs, label = '') {
  const frame = { duration_ms: durationMs, servos: Object.fromEntries(Object.keys(pulses).map(Number).sort((a, b) => a - b).map(id => [id, pulses[id]])) };
  const clean = cleanFrameLabel(label);
  if (clean) frame.label = clean;
  return frame;
}
// The exact frame sent to PreviewPose / SaveUserAction: string servo keys in ID order.
export function canonicalFrame(frame) {
  const ids = Object.keys(frame.servos || {}).map(Number).sort((a, b) => a - b);
  return { duration_ms: frame.duration_ms, servos: Object.fromEntries(ids.map(id => [String(id), frame.servos[id]])) };
}
export function projectPayload(project) {
  return { schema_version: SCHEMA_VERSION, name: project.name, frames: project.frames.map(canonicalFrame) };
}
export const totalDuration = project => (project?.frames || []).reduce((sum, f) => sum + (int(f.duration_ms) ? f.duration_ms : 0), 0);

const withFrames = (project, frames) => ({ ...project, frames });
export function insertFrame(project, frame, at = project.frames.length) {
  const index = Math.max(0, Math.min(at, project.frames.length));
  return { project: withFrames(project, [...project.frames.slice(0, index), frame, ...project.frames.slice(index)]), index };
}
export function duplicateFrame(project, index) {
  const frame = project.frames[index]; if (!frame) return { project, index };
  const copy = { duration_ms: frame.duration_ms, servos: { ...frame.servos } };
  if (frame.label) copy.label = frame.label;
  return insertFrame(project, copy, index + 1);
}
export function deleteFrame(project, index) {
  if (!project.frames[index]) return { project, index };
  const frames = project.frames.filter((_, i) => i !== index);
  return { project: withFrames(project, frames), index: frames.length ? Math.min(index, frames.length - 1) : -1 };
}
export function moveFrame(project, index, delta) {
  const target = index + delta;
  if (!project.frames[index] || target < 0 || target >= project.frames.length) return { project, index };
  const frames = [...project.frames];
  [frames[index], frames[target]] = [frames[target], frames[index]];
  return { project: withFrames(project, frames), index: target };
}
export function reorderFrame(project, from, to) {
  if (from === to || !project.frames[from] || !project.frames[to]) return { project, index: from };
  const frames = [...project.frames];
  const [moved] = frames.splice(from, 1);
  frames.splice(to, 0, moved);
  return { project: withFrames(project, frames), index: to };
}
export function updateFrame(project, index, changes) {
  if (!project.frames[index]) return project;
  return withFrames(project, project.frames.map((frame, i) => i === index ? { ...frame, ...changes } : frame));
}

// ListUserActions -> [{ name, frames, modified }] (names only; anything else is ignored).
export function normalizeActionList(result) {
  const list = Array.isArray(result) ? result : Array.isArray(result?.actions) ? result.actions : [];
  const seen = new Set();
  return list.map(item => typeof item === 'string' ? { name: item } : item)
    .filter(item => item && typeof item.name === 'string' && NAME_PATTERN.test(item.name) && !seen.has(item.name) && seen.add(item.name))
    .map(item => {
      const dur = int(item.duration_ms) ? item.duration_ms : int(item.total_duration_ms) ? item.total_duration_ms : int(item.total_ms) ? item.total_ms : null;
      return {
        name: item.name,
        frames: int(item.frames) ? item.frames : int(item.frame_count) ? item.frame_count : null,
        modified: typeof item.modified === 'string' ? item.modified : null,
        ...(dur ? { durationMs: dur } : {})
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

// GetUserAction -> { ok, project | error }. Values are kept as stored; validation shows problems.
export function normalizeUserAction(result, expectedName) {
  if (!result || typeof result !== 'object' || Array.isArray(result) || !Array.isArray(result.frames)) return { ok: false, error: 'The robot returned an invalid action.' };
  if (result.schema_version !== undefined && result.schema_version !== SCHEMA_VERSION) return { ok: false, error: `This action uses schema ${result.schema_version}; this website supports schema ${SCHEMA_VERSION}.` };
  const frames = [];
  for (const frame of result.frames) {
    if (!frame || typeof frame !== 'object' || !frame.servos || typeof frame.servos !== 'object' || Array.isArray(frame.servos)) return { ok: false, error: 'The robot returned an action frame without servos.' };
    const servos = {};
    for (const [key, value] of Object.entries(frame.servos)) {
      const id = Number(key);
      if (!int(id) || id < 1 || id > 253) return { ok: false, error: `The robot returned an invalid servo ID (${String(key).slice(0, 8)}).` };
      servos[id] = typeof value === 'number' ? value : NaN;
    }
    frames.push({ duration_ms: typeof frame.duration_ms === 'number' ? frame.duration_ms : NaN, servos });
  }
  const name = typeof result.name === 'string' && NAME_PATTERN.test(result.name) ? result.name : expectedName;
  return { ok: true, project: { schema_version: SCHEMA_VERSION, name, frames } };
}

// ---------- Status text ----------

// A failed request -> a sentence for the page. ROBOT_METHOD_MISSING = Pi has no such method yet.
export function describeError(error, method) {
  const reason = error?.details?.reason || error?.message || 'The request failed.';
  if (error?.code === 'ROBOT_METHOD_MISSING') return `The robot software does not provide ${method} yet. Pose Designer needs the matching Pi update.`;
  if (error?.code === 'GATEWAY_UNSUPPORTED') return `This gateway does not provide ${method}.`;
  const check = error?.details?.outcomeUnknown ? ' Check the robot before trying again.' : '';
  // The gateway marks every failed write as outcomeUnknown; a refusal still has the robot's reason.
  if (error?.code === 'ROBOT_REJECTED') return `The robot refused ${method}: ${reason}.${check}`;
  if (check) return `${method} was sent but not confirmed (${reason}).${check}`;
  const kind = classifyError(error);
  if (kind === 'unsupported') return `${method} is not supported here: ${reason}`;
  if (kind === 'disconnected') return 'The robot is offline. Reconnect it, then try again.';
  if (kind === 'no_response') return `No response from the robot for ${method} (${reason}).`;
  if (kind === 'busy') return 'Another request is still running for this robot. Try again in a moment.';
  if (kind === 'rejected') return `The robot refused ${method}: ${reason}`;
  return reason;
}

// Why designer controls cannot be used now ('' = usable).
export function designerBlocker(state) {
  const d = state.poseDesigner;
  if (!ready(state)) return 'Connect a robot first.';
  if (state.demo) return DEMO_TEXT;
  if (!hasCommand(state.catalog, 'GetActionDesignerConfig', state.hardware)) return 'This gateway does not provide GetActionDesignerConfig.';
  if (d?.phase === 'unsupported') return d.error || 'The robot does not support Pose Designer.';
  if (d?.phase !== 'ready') return d?.phase === 'loading' ? 'Reading the Pose Designer configuration…' : d?.error || 'The Pose Designer configuration has not been read.';
  return '';
}

// "3 released · 13 not changed" for the configured servos.
export function torqueSummary(d) {
  const counts = { released: 0, held: 0, unknown: 0, untouched: 0 };
  for (const id of configIds(d.config)) counts[d.torque[id] || 'untouched']++;
  return counts;
}

// ---------- Controller ----------

const gatewayError = method => Object.assign(new Error(`This gateway does not provide ${method}.`), { code: 'GATEWAY_UNSUPPORTED' });

// ctx: { state, command(method, params), runWrite(label, task, options), changed(), toast(text, tone),
//        confirm({ title, body, confirmLabel, checkbox }) -> Promise<bool>,
//        promptName({ title, value, hint }) -> Promise<string|null>, now?, schedule?, unschedule?,
//        listActions?, saveAction? }
// Phase 4 step 6 (optional, supplied by app.js only): the saved actions list and Save /
// Save as may go through API V2.
//   listActions({ v1List }) -> { reply, source }    reply is read by normalizeActionList
//   saveAction({ name, frames, overwrite, v1Save }) -> { source }
// Without them (default, tests, demo) both use V1 directly. Open, rename, delete, play,
// preview, release/hold/capture and both stops are always V1.
const V2_ACTION_ERROR = /^V2_ACTION_/;
export function createPoseDesigner(ctx) {
  const { state, command, runWrite, changed = () => {}, toast = () => {}, confirm = async () => false, promptName = async () => null,
    now = Date.now, schedule = setTimeout, unschedule = clearTimeout, listActions = null, saveAction = null,
    beforeCommand = null, verifyPlayStarted = null, resetRobotPose = null, standAfterPose = null, onLiveNudge = null,
    zeroPointSettleMs = 1200 } = ctx;
  if (!state.poseDesigner) state.poseDesigner = freshDesigner();
  const view = () => state.poseDesigner;
  const set = changes => { state.poseDesigner = { ...view(), ...changes }; };
  const notice = (tone, text, extra = {}) => { set({ notice: { tone, text }, ...extra }); changed(); };
  const has = method => hasCommand(state.catalog, method, state.hardware);
  const need = method => { if (!has(method)) throw gatewayError(method); };
  let runningTimer = null;
  let poseStandTimer = null;
  let jogBusy = false;
  function clearPoseStandTimer() {
    if (poseStandTimer) { unschedule(poseStandTimer); poseStandTimer = null; }
  }

  // Project edits bump rev so a save that finishes later knows whether it saved the latest edit.
  function mutate(project, extra = {}) {
    const prev = view();
    set({ project, dirty: true, framesDirty: prev.framesDirty || project.frames !== prev.project.frames, rev: prev.rev + 1, ...extra });
  }
  // Usable now? Shows the reason otherwise.
  function usable() {
    const reason = designerBlocker(state);
    if (reason) { notice('error', reason); return false; }
    return true;
  }
  function markRunning(kind, ms) {
    if (runningTimer) unschedule(runningTimer);
    const until = now() + Math.max(0, ms) + 500;
    set({ running: { kind, until } });
    runningTimer = schedule(() => { runningTimer = null; if (view().running?.until === until) { set({ running: null }); changed(); } }, Math.max(0, ms) + 500);
  }
  function setTorque(ids, value) { const torque = { ...view().torque }; ids.forEach(id => { torque[id] = value; }); set({ torque }); }
  // Run one write through app.js's runWrite (one request at a time, Stop always allowed).
  async function write(label, method, task, options = {}) {
    let done = false;
    set({ activity: options.activity || null }); changed();
    try {
      await runWrite(label, async guard => {
        try { await task(guard); done = true; }
        catch (error) {
          if (error.code !== 'COMMAND_CANCELLED' && !error.notice) set({ notice: { tone: 'error', text: describeError(error, method) } });
          if (error.notice) set({ notice: { tone: 'error', text: error.message } });
          throw error;
        }
      }, options);
    } finally { set({ activity: null }); changed(); }
    return done;
  }

  async function loadConfig({ force = false } = {}) {
    if (!ready(state)) return;
    const epoch = state.epoch;
    if (!force && view().configEpoch === epoch) return;
    if (state.demo) { set({ phase: 'unsupported', configEpoch: epoch, error: DEMO_TEXT, config: null }); changed(); return; }
    if (!has('GetActionDesignerConfig')) { set({ phase: 'unsupported', configEpoch: epoch, error: 'This gateway does not provide GetActionDesignerConfig.', config: null }); changed(); return; }
    set({ phase: 'loading', configEpoch: epoch, error: '' }); changed();
    try {
      const raw = await command('GetActionDesignerConfig', []);
      if (epoch !== state.epoch) return;
      const result = normalizeConfig(raw);
      if (result.ok) set({ phase: 'ready', config: result.config, error: '' });
      else set({ phase: 'error', config: null, error: result.error });
    } catch (error) {
      if (epoch !== state.epoch) return;
      const kind = classifyError(error);
      set({ phase: kind === 'unsupported' ? 'unsupported' : kind === 'disconnected' ? 'offline' : 'error', config: null, error: describeError(error, 'GetActionDesignerConfig') });
    }
    changed();
  }

  // ---- Selection and the joint editor (browser only) ----
  function selectGroup(group) {
    const d = view(); if (!d.config || (group !== 'all' && !GROUP_IDS.includes(group))) return;
    set({ group, selected: idsForGroup(d.config, group), diagramAction: null }); changed();
  }
  function toggleGroup(group) {
    const d = view(); if (!d.config || !GROUP_IDS.includes(group)) return;
    const ids = idsForGroup(d.config, group);
    if (!ids.length) return;
    const allChosen = ids.every(id => d.selected.includes(id));
    if (d.config.groupTorqueRelease) {
      const next = new Set(d.selected);
      ids.forEach(id => (allChosen ? next.delete(id) : next.add(id)));
      const sorted = [...next].sort((a, b) => a - b);
      set({ group: sorted.length === configIds(d.config).length ? 'all' : sorted.length ? group : null, selected: sorted, diagramAction: null });
    } else {
      set(allChosen ? { group: null, selected: [], diagramAction: null } : { group, selected: ids, diagramAction: null });
    }
    changed();
  }
  function setJointTab(tab) {
    const next = tab === 'move' ? 'move' : 'release';
    if (next === 'move') {
      set({ jointTab: 'move', activeJogId: null, activeJogPairId: null });
    } else {
      set({ jointTab: 'release', jogMode: false, activeJogId: null, activeJogPairId: null });
    }
    changed();
  }
  function setReleaseMode(on) {
    set(on ? { releaseMode: true, jogMode: false, activeJogId: null, activeJogPairId: null, diagramAction: null } : { releaseMode: false, diagramAction: null }); changed();
  }
  function setJogMode(on) {
    set(on ? { jogMode: true, releaseMode: false, activeJogId: null, activeJogPairId: null, diagramAction: null } : { jogMode: false, activeJogId: null, activeJogPairId: null }); changed();
  }
  function setPairMode(mode) {
    const next = mode === 'mirror' || mode === 'same' ? mode : 'off';
    const d = view();
    if (next !== 'off' && d.selected.length && d.config) {
      const selected = new Set(d.selected);
      for (const id of d.selected) {
        const partnerId = pairPartnerOf(id);
        if (partnerId && servoById(d.config, partnerId)) selected.add(partnerId);
      }
      set({ pairMode: next, selected: [...selected].sort((a, b) => a - b) });
    } else {
      set({ pairMode: next });
    }
    changed();
  }
  async function refreshPositions({ silent = false, domOnly = false } = {}) {
    if (!usable()) return false;
    try { need('GetBusServosPulse'); } catch (error) { if (!silent) notice('error', describeError(error, 'GetBusServosPulse')); return false; }
    const epoch = state.epoch;
    try {
      if (typeof beforeCommand === 'function') await beforeCommand();
      const result = await command('GetBusServosPulse', ['angularReadback']);
      if (epoch !== state.epoch) return false;
      const d = view(), read = pulsesFromReadback(result, d.config);
      const ts = now();
      if (Array.isArray(state.positions)) {
        for (const [idStr, val] of Object.entries(read.measured)) {
          if (Number.isFinite(val)) state.positions[Number(idStr) - 1] = val;
        }
        state.positionsAt = ts;
      }
      let nextEditingDraft = d.editingDraft;
      if (d.editingFrame !== null && d.editingDraft) {
        let updated = false;
        const draftCopy = { ...d.editingDraft };
        for (const [idStr, val] of Object.entries(read.measured)) {
          const sid = Number(idStr);
          if (d.torque[sid] === 'released' && Number.isFinite(val)) {
            const clamped = Math.max(PULSE.min, Math.min(PULSE.max, Math.round(val)));
            if (draftCopy[sid] !== clamped) { draftCopy[sid] = clamped; updated = true; }
          }
        }
        if (updated) nextEditingDraft = draftCopy;
      }
      set({
        measured: read.measured,
        measuredAt: ts,
        ...(d.editingFrame !== null && nextEditingDraft !== d.editingDraft ? { editingDraft: nextEditingDraft } : {}),
        ...(silent ? {} : { notice: { tone: 'ok', text: `Read current positions for ${Object.keys(read.measured).length} servos.` } })
      });
      if (domOnly && typeof onLiveNudge === 'function') onLiveNudge();
      else changed();
      return true;
    } catch (error) {
      if (!silent && epoch === state.epoch) notice('error', describeError(error, 'GetBusServosPulse'));
      return false;
    }
  }
  function effectiveLimits() {
    return { min: PULSE.min, max: PULSE.max };
  }
  function currentMeasured(id) {
    const d = view();
    const live = state.positions?.[id - 1];
    const captured = d.measured[id];
    if ((state.positionsAt || 0) >= (d.measuredAt || 0) && Number.isFinite(live)) return live;
    if (Number.isFinite(captured)) return captured;
    return Number.isFinite(live) ? live : null;
  }
  function buildPairMoves(id, base, next, readFn = currentMeasured) {
    const d = view();
    const moves = [{ id, pulse: next }];
    if (d.pairMode !== 'mirror' && d.pairMode !== 'same') return moves;
    const partnerId = pairPartnerOf(id);
    if (!partnerId) return moves;
    const partner = servoById(d.config, partnerId);
    if (!partner) return moves;
    const pCur = readFn(partnerId);
    if (!Number.isFinite(pCur) || !Number.isFinite(base)) return moves;
    const { min: pMin, max: pMax } = effectiveLimits(partner);
    const pBase = Math.round(pCur);
    if (pBase < pMin || pBase > pMax) return moves;
    const actualDelta = next - Math.round(base);
    if (actualDelta === 0) return moves;
    const pDelta = d.pairMode === 'mirror' ? -actualDelta : actualDelta;
    const pNext = Math.max(pMin, Math.min(pMax, pBase + pDelta));
    moves.push({ id: partnerId, pulse: pNext });
    return moves;
  }
  function buildPulseArgs(durationMs, moves) {
    const args = [durationMs, moves.length];
    for (const m of moves) args.push(m.id, m.pulse);
    return args;
  }
  function applyMovedPositions(moves, primaryId) {
    const ts = now();
    const nextMeasured = { ...view().measured };
    const movedIds = [];
    for (const m of moves) {
      if (Array.isArray(state.positions)) state.positions[m.id - 1] = m.pulse;
      nextMeasured[m.id] = m.pulse;
      movedIds.push(m.id);
    }
    if (Array.isArray(state.positions)) state.positionsAt = ts;
    setTorque(movedIds, 'held');
    const pairEntry = moves.find(m => m.id !== primaryId);
    set({
      measured: nextMeasured,
      measuredAt: ts,
      activeJogId: primaryId,
      activeJogPairId: pairEntry ? pairEntry.id : null
    });
  }
  async function nudgeServo(id, delta, { liveOnly = false } = {}) {
    if (!usable()) return false;
    const d = view();
    if (!d.jogMode) { notice('error', 'Turn Move joints ON first to move servos with − / +.'); return false; }
    if (d.jointTab !== 'move' && !d.selected.includes(id)) { notice('error', 'Tick Pick on this joint first to move it.'); return false; }
    if (d.running) { notice('error', 'Wait for playback to finish before moving servos.'); return false; }
    if (!Number.isInteger(delta) || delta === 0 || Math.abs(delta) > JOG_STEP) return false;
    const servo = servoById(d.config, id);
    if (!servo) return false;
    const { min, max } = effectiveLimits(servo);
    if (d.editingFrame !== null && d.editingDraft) {
      const base = Math.round(Number.isFinite(d.editingDraft[id]) ? d.editingDraft[id] : Math.round((min + max) / 2));
      const next = Math.max(min, Math.min(max, base + delta));
      if (next === base) return false;
      const moves = buildPairMoves(id, base, next, sid => d.editingDraft[sid]);
      const nextDraft = { ...d.editingDraft };
      for (const m of moves) nextDraft[m.id] = m.pulse;
      set({ editingDraft: nextDraft });
      if (has('SetBusServoPulse') && !state.busy && !jogBusy) {
        jogBusy = true;
        try { await command('SetBusServoPulse', buildPulseArgs(110, moves)); } catch { /* keep draft edit */ }
        finally { jogBusy = false; }
      }
      changed();
      return true;
    }
    const current = currentMeasured(id);
    if (!Number.isFinite(current)) {
      notice('error', `No current reading for ${servo.name} (ID ${id}) yet. Press Read positions first.`);
      return false;
    }
    const base = Math.round(current);
    if (base < min || base > max) {
      notice('error', `${servo.name} (ID ${id}) is outside allowed limits ${min}–${max} (measured ${base}); cannot move.`);
      return false;
    }
    const next = Math.max(min, Math.min(max, base + delta));
    if (next === base) {
      notice('error', `${servo.name} (ID ${id}) reached its limit (${min}–${max}); cannot move further.`);
      return false;
    }
    try { need('SetBusServoPulse'); } catch (error) { notice('error', describeError(error, 'SetBusServoPulse')); return false; }
    const moves = buildPairMoves(id, base, next);
    const pulseArgs = buildPulseArgs(110, moves);
    const summary = moves.length > 1
      ? `ID ${moves[0].id} → ${moves[0].pulse} & ID ${moves[1].id} → ${moves[1].pulse}`
      : `${servo.name} (ID ${id}) → ${next}`;
    if (liveOnly) {
      if (state.busy || jogBusy) return false;
      jogBusy = true;
      const epoch = state.epoch;
      try {
        if (typeof beforeCommand === 'function') await beforeCommand();
        if (epoch !== state.epoch || !view().jogMode || view().running) return false;
        await command('SetBusServoPulse', pulseArgs);
        if (epoch !== state.epoch) return false;
        applyMovedPositions(moves, id);
        if (typeof onLiveNudge === 'function') onLiveNudge(id, next, moves);
        return true;
      } catch (error) {
        if (epoch === state.epoch) notice('error', describeError(error, 'SetBusServoPulse'));
        return false;
      } finally { jogBusy = false; }
    }
    const ok = await write(`Move ${summary}`, 'SetBusServoPulse', async guard => {
      if (typeof beforeCommand === 'function') await beforeCommand();
      await command('SetBusServoPulse', pulseArgs);
      guard();
      applyMovedPositions(moves, id);
      set({
        notice: { tone: 'ok', text: moves.length > 1 ? `Paired move: ${summary}.` : `${servo.name} (ID ${id}) moved to ${next} (${min}–${max}).` }
      });
    }, { activity: 'preview', message: summary });
    return ok;
  }
  async function setServoPulse(id, target, { liveOnly = false } = {}) {
    if (!usable()) return false;
    const d = view();
    if (!d.jogMode) { notice('error', 'Turn Move joints ON first to move servos.'); return false; }
    if (d.jointTab !== 'move' && !d.selected.includes(id)) { notice('error', 'Tick Pick on this joint first to move it.'); return false; }
    if (d.running) { notice('error', 'Wait for playback to finish before moving servos.'); return false; }
    const servo = servoById(d.config, id);
    if (!servo) return false;
    const { min, max } = effectiveLimits(servo);
    const val = Math.round(Number(target));
    if (!Number.isFinite(val)) return false;
    const next = Math.max(min, Math.min(max, val));
    if (d.editingFrame !== null && d.editingDraft) {
      const base = d.editingDraft[id];
      const moves = buildPairMoves(id, base, next, sid => d.editingDraft[sid]);
      const nextDraft = { ...d.editingDraft };
      for (const m of moves) nextDraft[m.id] = m.pulse;
      set({ editingDraft: nextDraft });
      if (has('SetBusServoPulse') && !state.busy && !jogBusy) {
        jogBusy = true;
        try { await command('SetBusServoPulse', buildPulseArgs(200, moves)); } catch { /* keep draft edit */ }
        finally { jogBusy = false; }
      }
      changed();
      return true;
    }
    try { need('SetBusServoPulse'); } catch (error) { notice('error', describeError(error, 'SetBusServoPulse')); return false; }
    const base = currentMeasured(id);
    const moves = buildPairMoves(id, base, next);
    const pulseArgs = buildPulseArgs(200, moves);
    const summary = moves.length > 1
      ? `ID ${moves[0].id} → ${moves[0].pulse} & ID ${moves[1].id} → ${moves[1].pulse}`
      : `${servo.name} (ID ${id}) → ${next}`;
    if (liveOnly) {
      if (state.busy || jogBusy) return false;
      jogBusy = true;
      const epoch = state.epoch;
      try {
        if (typeof beforeCommand === 'function') await beforeCommand();
        if (epoch !== state.epoch || !view().jogMode || view().running) return false;
        await command('SetBusServoPulse', pulseArgs);
        if (epoch !== state.epoch) return false;
        applyMovedPositions(moves, id);
        if (typeof onLiveNudge === 'function') onLiveNudge(id, next, moves);
        return true;
      } catch (error) {
        if (epoch === state.epoch) notice('error', describeError(error, 'SetBusServoPulse'));
        return false;
      } finally { jogBusy = false; }
    }
    return write(`Move ${summary}`, 'SetBusServoPulse', async guard => {
      if (typeof beforeCommand === 'function') await beforeCommand();
      await command('SetBusServoPulse', pulseArgs);
      guard();
      applyMovedPositions(moves, id);
      set({
        notice: { tone: 'ok', text: moves.length > 1 ? `Paired move: ${summary}.` : `${servo.name} (ID ${id}) moved to ${next} (${min}–${max}).` }
      });
    }, { activity: 'preview', message: summary });
  }
  function clearSelection() {
    set({ group: null, selected: [], diagramAction: null }); changed();
  }
  function setViewFilter(filter) {
    if (filter !== 'all' && !GROUP_IDS.includes(filter)) return;
    set({ viewFilter: filter }); changed();
  }
  function setAutoApply(on) {
    set({ autoApply: !!on }); changed();
  }
  function setGroupSelected(group, on) {
    const d = view(); if (!d.config) return;
    const baseIds = d.config.servos.filter(s => (group === 'other' ? !GROUP_IDS.includes(s.group) : s.group === group)).map(s => s.id);
    if (!baseIds.length) return;
    const selected = new Set(d.selected);
    const ids = [...baseIds];
    if (d.pairMode === 'mirror' || d.pairMode === 'same') {
      for (const id of baseIds) {
        const partnerId = pairPartnerOf(id);
        if (partnerId && servoById(d.config, partnerId)) ids.push(partnerId);
      }
    }
    ids.forEach(item => (on ? selected.add(item) : selected.delete(item)));
    set({ group: 'custom', selected: [...selected].sort((a, b) => a - b), diagramAction: null });
    changed();
  }
  function toggleServo(id, on) {
    const d = view(); if (!servoById(d.config, id)) return;
    const selected = new Set(d.selected);
    const ids = [id];
    if (d.pairMode === 'mirror' || d.pairMode === 'same') {
      const partnerId = pairPartnerOf(id);
      if (partnerId && servoById(d.config, partnerId)) ids.push(partnerId);
    }
    ids.forEach(item => (on ? selected.add(item) : selected.delete(item)));
    set({ group: 'custom', selected: [...selected].sort((a, b) => a - b), diagramAction: null }); changed();
  }
  function setDraft(id, text) {
    if (!servoById(view().config, id)) return;
    set({ draft: { ...view().draft, [id]: parseWhole(text) } });
  }
  // When Auto-apply is on, live UI edits to a valid pulse also update the selected frame.
  function commitDraft(id) {
    const d = view(), servo = servoById(d.config, id), frame = d.project.frames[d.selectedFrame];
    if (!d.autoApply || !servo || !frame) return false;
    const value = d.draft[id];
    if (pulseError(servo, value)) return false;
    if (frame.servos[id] === value) return false;
    mutate(updateFrame(d.project, d.selectedFrame, { servos: { ...frame.servos, [id]: value } }), {
      failedIds: d.failedIds.filter(item => item !== id)
    });
    return true;
  }
  function restore(id) {
    const d = view(), frame = d.project.frames[d.selectedFrame];
    if (!frame || frame.servos[id] === undefined) { notice('error', `Select a frame that has ID ${id} first.`); return; }
    set({ draft: { ...d.draft, [id]: frame.servos[id] } }); changed();
  }
  function setName(text) {
    const name = String(text ?? '').trim();
    if (name !== view().project.name) mutate({ ...view().project, name });
  }
  function setDuration(index, text) {
    const d = view(); if (!d.project.frames[index]) return;
    mutate(updateFrame(d.project, index, { duration_ms: parseWhole(text) }));
  }
  function setNextFrameLabel(text) {
    set({ nextFrameLabel: typeof text === 'string' ? text.slice(0, 40) : '' });
  }
  function setFrameLabel(index, text) {
    const d = view(), frame = d.project.frames[index]; if (!frame) return;
    const clean = cleanFrameLabel(text);
    const next = { ...frame };
    if (clean) next.label = clean; else delete next.label;
    set({ project: { ...d.project, frames: d.project.frames.map((item, i) => i === index ? next : item) } });
  }
  function selectFrame(index) {
    const d = view(), frame = d.project.frames[index]; if (!frame) return;
    set({ selectedFrame: index, draft: { ...frame.servos }, failedIds: [], failures: [] }); changed();
  }
  // The editor's values as a complete frame body, or the failures.
  function draftServos() {
    const d = view();
    const servos = Object.fromEntries(configIds(d.config).filter(id => d.draft[id] !== undefined).map(id => [id, d.draft[id]]));
    return { servos, failures: servoProblems(servos, d.config) };
  }
  function defaultDuration() {
    const d = view(), selected = d.project.frames[d.selectedFrame];
    const { min, max } = d.config?.duration || DURATION;
    return int(selected?.duration_ms) && !durationError(selected.duration_ms, d.config) ? selected.duration_ms : Math.max(min, Math.min(max, DURATION.default));
  }
  function frameRoom() {
    const d = view(), max = d.config?.maxFrames || MAX_FRAMES;
    if (d.project.frames.length >= max) { notice('error', `An action can have at most ${max} frames.`); return false; }
    return true;
  }
  function addFrame() {
    if (!usable() || !frameRoom()) return;
    const { servos, failures } = draftServos();
    if (failures.length) { notice('error', `Not added: ${failureText(failures)}. Capture the current pose or fix the values first.`, { failedIds: failures.map(f => f.id), failures }); return; }
    const d = view(), label = nextDefaultFrameLabel(d.project.frames);
    const { project, index } = insertFrame(d.project, makeFrame(servos, defaultDuration(), label), d.selectedFrame + 1);
    mutate(project, { selectedFrame: index, failedIds: [], failures: [], notice: { tone: 'ok', text: `${label} added.` } }); changed();
  }
  function addZeroPointFrame() {
    if (!usable() || !frameRoom()) return;
    const d = view();
    const pulses = {};
    for (const servo of d.config.servos) {
      const base = STAND_SLOW_PULSES[servo.id] ?? 500;
      pulses[servo.id] = Math.max(servo.min, Math.min(servo.max, base));
    }
    const label = cleanFrameLabel(d.nextFrameLabel) || 'Zero point';
    const frame = { ...makeFrame(pulses, defaultDuration(), label), zeroPoint: true };
    const { project, index } = insertFrame(d.project, frame, d.selectedFrame + 1);
    mutate(project, {
      selectedFrame: index,
      nextFrameLabel: '',
      draft: { ...pulses },
      failedIds: [],
      failures: [],
      notice: { tone: 'ok', text: `Added ${label} (stand_slow) as frame ${index + 1}. Press ▶ to run it.` }
    });
    changed();
  }
  async function standLegsOnly(durationMs = 2000) {
    if (!usable()) return false;
    try { need('StandLegsOnly'); } catch (error) { notice('error', describeError(error, 'StandLegsOnly')); return false; }
    const ms = Math.max(100, Math.min(30000, Math.round(Number(durationMs) || 2000)));
    const d = view();
    const legIds = (d.config?.servos || [])
      .filter(s => s.group === 'left_leg' || s.group === 'right_leg')
      .map(s => s.id);
    return write('Stand object', 'StandLegsOnly', async guard => {
      if (typeof beforeCommand === 'function') await beforeCommand();
      await command('StandLegsOnly', [ms]);
      guard();
      if (legIds.length) setTorque(legIds, 'held');
      if (zeroPointSettleMs > 0) {
        await new Promise(resolve => schedule(resolve, Math.min(ms + 200, 2500)));
        guard();
      }
      if (has('GetBusServosPulse')) {
        try {
          const result = await command('GetBusServosPulse', ['angularReadback']);
          guard();
          const current = view(), read = pulsesFromReadback(result, current.config);
          const ts = now();
          if (Array.isArray(state.positions)) {
            for (const [idStr, val] of Object.entries(read.measured)) {
              if (Number.isFinite(val)) state.positions[Number(idStr) - 1] = val;
            }
            state.positionsAt = ts;
          }
          set({ measured: read.measured, measuredAt: ts });
        } catch { /* ignore readback failure after successful stand */ }
      }
      set({ notice: { tone: 'ok', text: `Stand object complete (StandLegsOnly ${ms} ms) — legs stood up, arms unchanged.` } });
    }, { activity: 'moving', message: `Stand object complete (${ms} ms).` });
  }
  function applyToFrame() {
    if (!usable()) return;
    const d = view(); if (!d.project.frames[d.selectedFrame]) { notice('error', 'Select a frame first.'); return; }
    const { servos, failures } = draftServos();
    if (failures.length) { notice('error', `Not applied: ${failureText(failures)}.`, { failedIds: failures.map(f => f.id), failures }); return; }
    mutate(updateFrame(d.project, d.selectedFrame, { servos }), { failedIds: [], failures: [], notice: { tone: 'ok', text: `Frame ${d.selectedFrame + 1} updated from the editor.` } }); changed();
  }
  function frameOp(kind, targetIndex = null) {
    const d = view();
    const index = Number.isInteger(targetIndex) && targetIndex >= 0 ? targetIndex : d.selectedFrame;
    if (!d.project.frames[index]) { notice('error', 'Select a frame first.'); return; }
    if (kind === 'duplicate' && !frameRoom()) return;
    const result = kind === 'duplicate' ? duplicateFrame(d.project, index) : kind === 'delete' ? deleteFrame(d.project, index)
      : moveFrame(d.project, index, kind === 'up' ? -1 : 1);
    if (result.project === d.project) return;
    const frame = result.project.frames[result.index];
    const editingFrame = d.editingFrame === null ? null : result.project.frames[result.index] ? result.index : null;
    mutate(result.project, { selectedFrame: result.index, editingFrame, draft: frame ? { ...frame.servos } : d.draft, notice: null }); changed();
  }
  function clearFrames() {
    const d = view();
    if (!d.project.frames.length) return;
    mutate({ ...d.project, frames: [] }, { selectedFrame: -1, editingFrame: null, editingDraft: null, failedIds: [], failures: [], notice: { tone: 'info', text: 'Cleared all frames.' } });
    changed();
  }
  function toggleEditFrame(index) {
    const d = view(), frame = d.project.frames[index];
    if (!frame) return;
    if (d.editingFrame === index) { set({ editingFrame: null, editingDraft: null }); changed(); return; }
    set({ selectedFrame: index, editingFrame: index, editingDraft: { ...frame.servos }, draft: { ...frame.servos }, notice: null });
    changed();
  }
  function saveEditFrame() {
    const d = view();
    if (d.editingFrame === null || !d.editingDraft) return false;
    const frame = d.project.frames[d.editingFrame];
    if (!frame) { set({ editingFrame: null, editingDraft: null }); changed(); return false; }
    const frameTitle = frame.label || `Frame ${d.editingFrame + 1}`;
    const patch = frame.zeroPoint ? { servos: { ...d.editingDraft }, zeroPoint: false } : { servos: { ...d.editingDraft } };
    mutate(updateFrame(d.project, d.editingFrame, patch), {
      editingFrame: null,
      editingDraft: null,
      draft: { ...d.editingDraft },
      notice: { tone: 'ok', text: `Saved edits to ${frameTitle}.` }
    });
    changed();
    return true;
  }
  function cancelEditFrame() {
    if (view().editingFrame === null) return;
    set({ editingFrame: null, editingDraft: null, notice: { tone: 'info', text: 'Cancelled frame edit.' } });
    changed();
  }
  function moveFrameTo(from, to) {
    const d = view();
    // Freeze default "Frame N" labels before reordering so unnamed frames keep their original number.
    const labeled = d.project.frames.some(f => !f.label)
      ? { ...d.project, frames: d.project.frames.map((f, i) => f.label ? f : { ...f, label: `Frame ${i + 1}` }) }
      : d.project;
    const result = reorderFrame(labeled, from, to);
    if (result.project === labeled) return;
    const frame = result.project.frames[result.index];
    mutate(result.project, { selectedFrame: result.index, draft: frame ? { ...frame.servos } : d.draft, notice: null }); changed();
  }

  // ---- Manual pose: release / capture / hold ----
  let heldClearTimer = null;
  function clearHeldTimer() {
    if (heldClearTimer !== null) { unschedule(heldClearTimer); heldClearTimer = null; }
  }
  function scheduleHeldClear() {
    clearHeldTimer();
    const epoch = state.epoch;
    heldClearTimer = schedule(() => {
      heldClearTimer = null;
      if (epoch !== state.epoch) return;
      if (view().diagramAction === 'held') { set({ diagramAction: null, selected: [], group: null }); changed(); }
    }, 5000);
  }

  async function release() {
    if (!usable()) return;
    clearHeldTimer();
    const d = view(), ids = [...d.selected];
    if (!ids.length) { notice('error', 'Select the joints to release first.'); return; }
    const blocked = releaseBlocker(d);
    if (blocked) { notice('error', blocked); return; }
    const support = releaseNeedsSupport(ids, d.config);
    const all = ids.length === configIds(d.config).length;
    const names = ids.map(id => `${servoById(d.config, id)?.name || 'Servo'} (ID ${id})`).join(', ');
    const ok = await confirm({
      title: all ? 'Release the whole body?' : support ? 'Release leg joints?' : 'Release the selected joints?',
      body: `${names} will lose holding torque and go limp.${support ? ' The robot can fall: hold it or put it on a stand before releasing.' : ' Support the arms so they do not drop.'}`,
      confirmLabel: 'Release joints',
      checkbox: support ? 'I confirm the robot is physically supported (held or on a stand) and cannot fall.' : null
    });
    if (!ok) return;
    try { need('UnloadBusServoIDs'); } catch (error) { notice('error', describeError(error, 'UnloadBusServoIDs')); return; }
    const reholdIds = configIds(d.config).filter(id => !ids.includes(id) && d.torque[id] === 'released');
    await write(`Release ${ids.length} joint(s)`, 'UnloadBusServoIDs', async guard => {
      if (reholdIds.length && has('HoldBusServoIDs')) {
        await command('HoldBusServoIDs', reholdIds);
        guard(); setTorque(reholdIds, 'held');
      }
      try { await command('UnloadBusServoIDs', ids); }
      catch (error) { if (error.details?.outcomeUnknown) setTorque(ids, 'unknown'); throw error; }
      guard(); setTorque(ids, 'released');
      const heldByButton = { ...view().heldByButton };
      ids.forEach(id => { delete heldByButton[id]; });
      set({ heldByButton, diagramAction: 'released', notice: { tone: 'ok', text: 'Released. Move the joints by hand, then press Capture current pose.' } });
    }, { activity: 'releasing', message: 'Release requested for the selected joints.' });
  }
  async function hold() {
    if (!usable()) return;
    const ids = [...view().selected];
    if (!ids.length) { notice('error', 'Select the joints to hold first.'); return; }
    try { need('HoldBusServoIDs'); } catch (error) { notice('error', describeError(error, 'HoldBusServoIDs')); return; }
    await write(`Hold ${ids.length} joint(s)`, 'HoldBusServoIDs', async guard => {
      try { await command('HoldBusServoIDs', ids); }
      catch (error) { if (error.details?.outcomeUnknown) setTorque(ids, 'unknown'); throw error; }
      guard(); setTorque(ids, 'held');
      const heldByButton = { ...view().heldByButton };
      ids.forEach(id => { heldByButton[id] = true; });
      set({ heldByButton, diagramAction: 'held', notice: { tone: 'ok', text: 'Hold requested. The robot does not report torque back, so check the joints by hand.' } });
      scheduleHeldClear();
    }, { activity: 'holding', message: 'Hold requested for the selected joints.' });
  }
  // One position read for every configured servo. All or nothing: a missing or invalid
  // reading changes neither the editor nor the timeline, and the failed IDs are listed.
  async function capture({ asNewFrame = false } = {}) {
    if (!usable() || (asNewFrame && !frameRoom())) return;
    try { need('GetBusServosPulse'); } catch (error) { notice('error', describeError(error, 'GetBusServosPulse')); return; }
    await write(asNewFrame ? 'Capture as new frame' : 'Capture current pose', 'GetBusServosPulse', async guard => {
      const result = await command('GetBusServosPulse', ['angularReadback']);
      guard();
      const d = view(), read = pulsesFromReadback(result, d.config);
      set({ measured: read.measured, measuredAt: now(), failedIds: read.failedIds, failures: read.failures });
      if (read.failures.length) {
        throw Object.assign(new Error(`Nothing captured: ${failureText(read.failures)}. Check those servos and capture again.`), { code: 'CAPTURE_INCOMPLETE', notice: true });
      }
      if (asNewFrame) {
        const label = cleanFrameLabel(d.nextFrameLabel) || nextDefaultFrameLabel(d.project.frames);
        const { project, index } = insertFrame(d.project, makeFrame(read.pulses, defaultDuration(), label), d.selectedFrame + 1);
        mutate(project, { selectedFrame: index, nextFrameLabel: '', draft: { ...read.pulses }, notice: { tone: 'ok', text: `Captured all ${configIds(d.config).length} joints as ${label}.` } });
      } else set({ draft: { ...read.pulses }, notice: { tone: 'ok', text: `Captured all ${configIds(d.config).length} joints into the editor. Add frame or Apply to selected frame keeps them.` } });
    }, { activity: 'capturing', message: 'Pose captured.' });
  }

  // ---- Robot motion ----
  async function preview() {
    if (!usable()) return;
    const d = view(), frame = d.project.frames[d.selectedFrame];
    if (!frame) { notice('error', 'Select a frame to preview.'); return; }
    const index = d.selectedFrame;
    if (frame.zeroPoint || frame.label === 'Zero point') {
      try { need('RunActionFrom'); } catch (error) { notice('error', describeError(error, 'RunActionFrom')); return; }
      const ids = configIds(d.config);
      await write(`Preview frame ${index + 1} (stand_slow)`, 'RunActionFrom', async guard => {
        if (typeof beforeCommand === 'function') await beforeCommand();
        await command('RunActionFrom', ['ActionGroups', 'stand_slow', 1]);
        guard(); markRunning('preview', frame.duration_ms);
        if (ids.length) setTorque(ids, 'held');
        set({ notice: { tone: 'ok', text: `Preview of frame ${index + 1} (stand_slow) requested.` } });
        schedule(() => {
          if (view().editingFrame === null && !state.busy) refreshPositions({ silent: true, domOnly: true }).catch(() => {});
        }, Math.max(1200, frame.duration_ms + 200));
      }, { activity: 'preview', message: 'Stand slow (Zero point) requested.' });
      return;
    }
    const problem = frameProblems(frame, d.config);
    if (problem.errors.length) { notice('error', `Not previewed. ${problem.errors.join(' ')}`, { failedIds: problem.failedIds, failures: problem.failures }); return; }
    try { need('PreviewPose'); } catch (error) { notice('error', describeError(error, 'PreviewPose')); return; }
    await write(`Preview frame ${index + 1}`, 'PreviewPose', async guard => {
      if (typeof beforeCommand === 'function') await beforeCommand();
      await command('PreviewPose', [canonicalFrame(frame)]);
      guard(); markRunning('preview', frame.duration_ms);
      const ids = Object.keys(frame.servos).map(Number);
      setTorque(ids, 'held');
      const ts = now();
      const nextMeasured = { ...view().measured };
      for (const id of ids) {
        const val = frame.servos[id];
        if (Number.isFinite(val)) {
          nextMeasured[id] = val;
          if (Array.isArray(state.positions)) state.positions[id - 1] = val;
        }
      }
      if (Array.isArray(state.positions)) state.positionsAt = ts;
      set({ measured: nextMeasured, measuredAt: ts, notice: { tone: 'ok', text: `Preview of frame ${index + 1} requested (${frame.duration_ms} ms).` } });
      schedule(() => {
        if (view().editingFrame === null && !state.busy) refreshPositions({ silent: true, domOnly: true }).catch(() => {});
      }, frame.duration_ms + 250);
    }, { activity: 'preview', message: 'Preview requested.' });
  }
  async function previewFrame(index) {
    if (!usable()) return;
    if (!view().project.frames[index]) { notice('error', 'Select a frame to preview.'); return; }
    selectFrame(index);
    return preview();
  }
  async function play() {
    if (!usable()) return;
    const d = view();
    if (!d.savedName) { notice('error', 'Save the action to the robot first. Play all plays the copy saved on the robot.'); return; }
    if (d.dirty) { notice('error', 'You have unsaved changes. Save to robot first: Play all plays the copy saved on the robot.'); return; }
    try { need('PlayUserAction'); } catch (error) { notice('error', describeError(error, 'PlayUserAction')); return; }
    clearPoseStandTimer();
    const name = d.savedName, ms = totalDuration(d.project);
    const isSinglePose = d.project.frames.length === 1;
    const holdStand = isSinglePose && typeof standAfterPose === 'function';
    const releasedIds = configIds(d.config).filter(id => d.torque[id] === 'released');
    await write(`Play ${name}`, 'PlayUserAction', async guard => {
      if (typeof beforeCommand === 'function') await beforeCommand();
      if (releasedIds.length && has('HoldBusServoIDs')) {
        try { await command('HoldBusServoIDs', releasedIds); } catch { /* PlayUserAction below still runs */ }
      }
      await command('PlayUserAction', [name, PLAY_REPEAT]);
      if (typeof verifyPlayStarted === 'function') {
        await verifyPlayStarted({ name, ms, repeat: PLAY_REPEAT, retry: () => command('PlayUserAction', [name, PLAY_REPEAT]) });
      }
      guard();
      const totalMs = holdStand ? ms + POSE_HOLD_MS + 1200 : ms;
      markRunning('action', totalMs); setTorque(configIds(d.config), 'held');
      set({
        group: null, selected: [], releaseMode: false, jogMode: false, activeJogId: null, diagramAction: null,
        notice: {
          tone: 'ok',
          text: holdStand
            ? `Playing pose ${name} (holding 5 s, then returning to stand). Press Stop to return early.`
            : `Playing ${name} (about ${(ms / 1000).toFixed(1)} s). Press Stop to return to stand.`
        }
      });
      if (holdStand) {
        const epoch = state.epoch;
        poseStandTimer = schedule(() => {
          poseStandTimer = null;
          if (epoch !== state.epoch || !ready(state) || state.demo) return;
          Promise.resolve(standAfterPose()).catch(() => {});
        }, Math.max(0, ms) + POSE_HOLD_MS);
      }
    }, { activity: 'playing', message: holdStand ? 'Pose started (holding 5 s, then standing).' : 'Play all requested.' });
  }
  async function stop({ stand = false } = {}) {
    const method = stand ? 'StopUserActionAndStand' : 'StopUserAction';
    if (!ready(state)) { notice('error', 'Connect a robot first.'); return; }
    if (state.demo) { notice('error', DEMO_TEXT); return; }
    try { need(method); } catch (error) { notice('error', describeError(error, method)); return; }
    clearPoseStandTimer();
    if (runningTimer) { unschedule(runningTimer); runningTimer = null; }
    await write(stand ? 'Stop & stand' : 'Stop user action', method, async () => {
      await command(method, []);
      set({ running: null, notice: { tone: 'ok', text: stand ? 'Stop requested; the robot was asked to stand.' : 'Stop requested; the robot keeps its current pose.' } });
      if (stand && view().config) setTorque(configIds(view().config), 'held');
    }, { stop: true, activity: 'stopping', message: stand ? 'Stop & stand requested.' : 'Stop requested.' });
  }

  // ---- Saved actions on the robot ----
  async function refreshList() {
    if (!ready(state) || state.demo) return null;
    if (!has('ListUserActions')) { set({ actionsEpoch: state.epoch, actionsError: describeError(gatewayError('ListUserActions'), 'ListUserActions') }); changed(); return null; }
    const epoch = state.epoch;
    set({ actionsLoading: true, actionsEpoch: epoch }); changed();
    try {
      const v1List = () => command('ListUserActions', []);
      const reply = typeof listActions === 'function' ? (await listActions({ v1List }))?.reply : await v1List();
      const actions = normalizeActionList(reply);
      if (epoch !== state.epoch) return null;
      set({ actions, actionsEpoch: epoch, actionsError: '' });
      return actions;
    } catch (error) {
      if (epoch === state.epoch) set({ actionsEpoch: epoch, actionsError: describeError(error, 'ListUserActions') });
      return null;
    } finally { if (epoch === state.epoch) { set({ actionsLoading: false }); changed(); } }
  }
  async function toggleLibrary() {
    if (!usable()) return;
    const open = !view().libraryOpen;
    set({ libraryOpen: open }); changed();
    if (open) await refreshList();
  }
  async function discardOk(action) {
    if (!view().dirty) return true;
    return confirm({ title: 'Discard unsaved changes?', body: `The current action has changes that are not saved on the robot. ${action} will discard them.`, confirmLabel: 'Discard changes' });
  }
  async function newProject({ stand = false } = {}) {
    if (!await discardOk('Starting a new action')) return;
    const wasRunning = !!view().running;
    clearPoseStandTimer();
    if (runningTimer) { unschedule(runningTimer); runningTimer = null; }
    set({ project: emptyProject(), savedName: null, dirty: false, framesDirty: false, rev: view().rev + 1, selectedFrame: -1, editingFrame: null, editingDraft: null, draft: {},
      group: null, selected: [], releaseMode: false, jogMode: false, activeJogId: null, activeJogPairId: null, heldByButton: {}, diagramAction: null, running: null, failedIds: [], failures: [],
      notice: { tone: 'info', text: 'New action. Capture a pose to add the first frame.' } });
    changed();
    if (!stand || !ready(state) || state.demo) return;
    const d = view(), ids = d.config ? configIds(d.config) : [];
    const fallbackMethod = has('RunActionFrom') ? 'RunActionFrom' : has('StopUserActionAndStand') ? 'StopUserActionAndStand' : null;
    if (!resetRobotPose && !fallbackMethod) return;
    await write('Reset to initial pose', fallbackMethod || 'RunActionFrom', async () => {
      if (typeof beforeCommand === 'function') await beforeCommand();
      if (ids.length && has('HoldBusServoIDs')) {
        try { await command('HoldBusServoIDs', ids); } catch { /* stand below also energizes servos */ }
      }
      if (typeof resetRobotPose === 'function') {
        await resetRobotPose({ wasRunning });
      } else if (has('RunActionFrom')) {
        if (wasRunning && has('StopUserAction')) { try { await command('StopUserAction', []); } catch { /* ignore if idle */ } }
        await command('RunActionFrom', ['ActionGroups', 'stand_slow', 1]);
      } else if (has('StopUserActionAndStand')) {
        await command('StopUserActionAndStand', []);
      }
      if (ids.length) setTorque(ids, 'held');
      set({ running: null, notice: { tone: 'ok', text: 'Reset complete — robot returned to its initial startup pose.' } });
    }, { stop: true, activity: 'stopping', message: 'Reset complete — robot returned to initial startup pose.' });
  }
  async function open(name) {
    if (!usable() || nameError(name)) return;
    if (!await discardOk(`Loading ${name}`)) return;
    try { need('GetUserAction'); } catch (error) { notice('error', describeError(error, 'GetUserAction')); return; }
    const epoch = state.epoch;
    set({ activity: 'loading' }); changed();
    try {
      const result = normalizeUserAction(await command('GetUserAction', [name]), name);
      if (epoch !== state.epoch) return;
      if (!result.ok) { set({ notice: { tone: 'error', text: `${name} was not loaded: ${result.error}` } }); return; }
      const project = { ...result.project, frames: result.project.frames.map((f, i) => f.label ? f : { ...f, label: `Frame ${i + 1}` }) };
      const first = project.frames[0];
      const problems = projectProblems(project, view().config);
      set({ project, savedName: name, dirty: false, framesDirty: false, rev: view().rev + 1, selectedFrame: first ? 0 : -1, editingFrame: null, editingDraft: null, draft: first ? { ...first.servos } : {},
        failedIds: problems.failedIds, failures: [], libraryOpen: false,
        notice: problems.errors.length ? { tone: 'error', text: `Loaded ${name}, but it needs fixing before it can be saved: ${problems.errors.slice(0, 3).join(' ')}` }
          : { tone: 'ok', text: `Loaded ${name} (${project.frames.length} frame${project.frames.length === 1 ? '' : 's'}).` } });
    } catch (error) {
      if (epoch === state.epoch) set({ notice: { tone: 'error', text: describeError(error, 'GetUserAction') } });
    } finally { if (epoch === state.epoch) { set({ activity: null }); changed(); } }
  }
  // Save to robot (saveAs=false) keeps the current name; Save as asks for one.
  async function save({ saveAs = false } = {}) {
    if (!usable()) return;
    let name = view().project.name;
    if (saveAs || !name) {
      name = await promptName({ title: saveAs ? 'Save as' : 'Name this action', value: name || '', hint: 'Letters, numbers, underscores or hyphens, for example my_first_action.' });
      if (name === null || name === undefined) return;
      name = String(name).trim();
    }
    const named = nameError(name);
    if (named) { notice('error', named); return; }
    const d = view(), project = { ...d.project, name };
    const problems = projectProblems(project, d.config);
    if (problems.errors.length) { notice('error', `Not saved. ${problems.errors.slice(0, 3).join(' ')}${problems.errors.length > 3 ? ` (+${problems.errors.length - 3} more)` : ''}`, { failedIds: problems.failedIds }); return; }
    try { need('SaveUserAction'); } catch (error) { notice('error', describeError(error, 'SaveUserAction')); return; }
    // The action this project was loaded from / saved as is replaced without asking.
    const oldSavedName = !saveAs && d.savedName && d.savedName !== name ? d.savedName : null;
    let overwrite = name === d.savedName;
    if (!overwrite) {
      const list = await refreshList();
      const existing = list?.find(action => action.name.toLowerCase() === name.toLowerCase());
      if (existing) {
        if (!await confirm({ title: `Replace ${existing.name}?`, body: `An action named ${existing.name} is already saved on the robot. Saving replaces it.`, confirmLabel: 'Replace it' })) {
          notice('error', `Not saved: an action named "${existing.name}" already exists on the robot. Choose a different name.`);
          return;
        }
        overwrite = true;
      }
    }
    const payload = projectPayload(project), rev = d.rev;
    const renameOnly = !!(oldSavedName && !d.framesDirty && !overwrite && has('RenameUserAction'));
    const saved = renameOnly
      ? await write(`Rename ${oldSavedName}`, 'RenameUserAction', async guard => {
          await command('RenameUserAction', [oldSavedName, name]);
          guard();
        }, { activity: 'saving', message: `Renamed ${oldSavedName} to ${name}.` })
      : await write(`Save ${name}`, 'SaveUserAction', async guard => {
          // The unchanged V1 save (including its confirmed replace after `action_exists`).
          const v1Save = async () => {
            try { await command('SaveUserAction', [name, payload.frames, overwrite]); }
            catch (error) {
              // The robot refused because the name exists (a certain refusal: nothing was written).
              if (!overwrite && error.code === 'ROBOT_REJECTED' && error.details?.robot?.code === 'action_exists') {
                if (!await confirm({ title: `Replace ${name}?`, body: `The robot already has an action named ${name}. Saving replaces it.`, confirmLabel: 'Replace it' })) {
                  throw Object.assign(new Error(`Not saved: ${name} already exists on the robot.`), { notice: true });
                }
                guard(); overwrite = true;
                await command('SaveUserAction', [name, payload.frames, true]);
              } else throw error;
            }
          };
          if (typeof saveAction === 'function') {
            // One save per press: the V2 path never retries and never falls back to V1
            // after its POST may have been sent. Its message is shown as is.
            try { await saveAction({ name, frames: payload.frames, overwrite, v1Save }); }
            catch (error) { if (V2_ACTION_ERROR.test(error?.code || '')) error.notice = true; throw error; }
          } else await v1Save();
          guard();
          if (oldSavedName && has('DeleteUserAction')) {
            try { await command('DeleteUserAction', [oldSavedName]); } catch { /* new copy is already saved */ }
          }
        }, { activity: 'saving', message: oldSavedName ? `Renamed ${oldSavedName} to ${name} and saved.` : `Saved ${name} to the robot.` });
    if (!saved) return;
    const current = view();
    const updatedActions = normalizeActionList([
      ...(current.actions || []).filter(item => item.name !== name && (!oldSavedName || item.name !== oldSavedName)),
      { name, frames: payload.frames.length, modified: null }
    ]);
    const savedMsg = renameOnly
      ? `Renamed ${oldSavedName} to ${name}.`
      : oldSavedName
        ? `Renamed ${oldSavedName} to ${name} and saved (${payload.frames.length} frame${payload.frames.length === 1 ? '' : 's'}).`
        : `Saved ${name} to the robot (${payload.frames.length} frame${payload.frames.length === 1 ? '' : 's'}).`;
    set({ savedName: name, project: { ...current.project, name }, dirty: current.rev !== rev, framesDirty: current.rev !== rev ? current.framesDirty : false, failedIds: [], actions: updatedActions, notice: { tone: 'ok', text: savedMsg } });
    changed();
    if (current.libraryOpen) await refreshList();
  }
  async function rename(oldName) {
    if (!usable() || nameError(oldName)) return;
    const next = await promptName({ title: `Rename ${oldName}`, value: oldName, hint: 'Letters, numbers, underscores or hyphens.' });
    if (next === null || next === undefined) return;
    const name = String(next).trim();
    const named = nameError(name) || (name === oldName ? 'Enter a different name.' : '')
      || (view().actions?.some(action => action.name === name) ? `An action named ${name} already exists. Choose another name.` : '');
    if (named) { notice('error', named); return; }
    try { need('RenameUserAction'); } catch (error) { notice('error', describeError(error, 'RenameUserAction')); return; }
    const done = await write(`Rename ${oldName}`, 'RenameUserAction', async guard => { await command('RenameUserAction', [oldName, name]); guard(); },
      { activity: 'saving', message: `Renamed ${oldName} to ${name}.` });
    if (!done) return;
    const d = view();
    if (d.savedName === oldName) set({ savedName: name, project: d.project.name === oldName ? { ...d.project, name } : d.project });
    set({ notice: { tone: 'ok', text: `Renamed ${oldName} to ${name}.` } }); changed();
    await refreshList();
  }
  async function remove(name) {
    if (!usable() || nameError(name)) return;
    if (!await confirm({ title: `Delete ${name}?`, body: `${name} will be deleted from the robot. This cannot be undone from the website.`, confirmLabel: 'Delete action' })) return;
    try { need('DeleteUserAction'); } catch (error) { notice('error', describeError(error, 'DeleteUserAction')); return; }
    const done = await write(`Delete ${name}`, 'DeleteUserAction', async guard => { await command('DeleteUserAction', [name]); guard(); },
      { activity: 'saving', message: `Deleted ${name} from the robot.` });
    if (!done) return;
    const d = view();
    // The frames stay in this browser; they are no longer saved anywhere.
    if (d.savedName === name) set({ savedName: null, dirty: d.project.frames.length > 0 });
    set({ notice: { tone: 'ok', text: `Deleted ${name} from the robot.` } }); changed();
    await refreshList();
  }

  // A different robot or demo on/off: the configuration, torque and readings belong to the
  // old robot. The frames stay in the browser but are no longer "saved" anywhere known.
  function reset() {
    clearPoseStandTimer();
    if (runningTimer) { unschedule(runningTimer); runningTimer = null; }
    const d = view();
    state.poseDesigner = { ...freshDesigner(), project: d.project, dirty: d.project.frames.length > 0 || d.dirty, rev: d.rev + 1,
      selectedFrame: d.project.frames.length ? Math.max(0, d.selectedFrame) : -1, draft: d.draft };
  }

  return { loadConfig, selectGroup, toggleGroup, setGroupSelected, setJointTab, setReleaseMode, setJogMode, setPairMode, refreshPositions, nudgeServo, setServoPulse, clearSelection, setViewFilter, setAutoApply, toggleServo, setDraft, commitDraft, restore, setName, setDuration, setNextFrameLabel, setFrameLabel, selectFrame, addFrame, addZeroPointFrame, standLegsOnly, applyToFrame, frameOp, clearFrames, moveFrameTo, toggleEditFrame, saveEditFrame, cancelEditFrame, closeEditFrame: cancelEditFrame,
    release, hold, capture, preview, previewFrame, play, stop, refreshList, toggleLibrary, newProject, open, save, rename, remove, reset };
}
