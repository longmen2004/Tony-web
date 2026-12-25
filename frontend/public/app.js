// START HERE: index.html loads this file. It connects the page layouts to behavior.
// Layouts are in pages/. Shared HTML is in components/ and shared/.
// This first refactor keeps robot commands and event handlers together below.
import { pages, navHtml, icon, esc, format, routeFromPath, pathFor, settingsTabs, statusTabs, actionsTabs, requestApi, readArray, moveParams, servoTargets, validRecord, actionPresets, safeCameraUrl, imuAxes, hasCommand } from './ui-core.mjs';
import { createDemo } from './demo.mjs';
import { sixPoseCheck, canSaveCalibration } from './components/imu-validation.mjs';
import { liveCheck, dotPercent, calibrationAccel, recordCalibrationStillness, capturedPoses, isSampling, nextStep, currentStep, jobState, jobError, ACTIVE_STATES } from './components/imu-calibration.mjs';
import { freshJointCalibration, parseJointCalibrationStart, jointNameFor, LEG_JOINT_IDS } from './components/joint-calibration.mjs';
import { freshStandPitchCalibration, parseStandPitchMeasure } from './components/stand-pitch-calibration.mjs';
import { renderers, activityList } from './views.mjs';
import { createHeldMovement, movementDirection } from './controls/held-movement.mjs';
import { createMotionQuiet } from './controls/motion-quiet.mjs';
import { createHeadControl, headDirection } from './controls/head-control.mjs';
import { createModeController, modeOperations } from './controls/mode-controller.mjs';
import { manualPC } from './controls/modes.mjs';
import { createRecoveryMonitor, recoveryOwned } from './controls/recovery-monitor.mjs';
import { recoveryPopup, approvalDialogText } from './components/recovery-status.mjs';
import { createServoStatusPoller, freshServoStatus } from './controls/servo-status.mjs';
import { createServoSetup, freshSetup, idFromInput } from './controls/servo-setup.mjs';
import { createServoWorkspace, freshWorkspace, setField as setWorkspaceField, setPerIdPulse, pruneSelection } from './controls/servo-workspace.mjs';
import { checkDuration, joystickRows, keyboardTimingFor, keyboardSupported, seconds } from './controls/action-timing.mjs';
import { walkingSpeedPanel } from './components/action-timing.mjs';
import { createBallSelection, freshBallSelection, clearBallSelection, applyBlocker, clickToPoint, contentBox } from './controls/ball-selection.mjs';
import { createLineSelection, freshLineSelection, lineApplyBlocker } from './controls/line-selection.mjs';
import { freshCamera, updateDraft, formValues, checkValues, settingsToSend, saveBlocker, readCamera, saveCamera, closePreview, describeCamera, previewIsStale, cameraFromReply } from './controls/camera-settings.mjs';
import { freshVisionStudio, rgbToOpenCvLab, labRangeFromSample, currentLabRange } from './controls/vision-studio.mjs';
import { createPoseDesigner, freshDesigner, userActionRecords } from './controls/pose-designer.mjs';
import { pairPartnerOf } from './shared/servo-joints.mjs';
import { loadBoardChoice, boardCatalog, boardDraft, boardProfile, boardTransport } from './controls/board-choice.mjs';
import { SEQUENCE_KEY, MAX_STEPS, isAction, validStep, cleanSequence, addStep, insertStep, removeStep, moveStep, reorderStep, setTimes, adjustTimes, resolveSteps } from './controls/sequence.mjs';
import { loadCustomFolders, saveCustomFolders, createFolder, renameFolder, deleteFolder, moveActionToFolder, renameActionFolderRef, removeActionFolderRef, folderOfAction, folderPathText } from './controls/custom-folders.mjs';
import { loadKeybinds, saveKeybinds, addKeybind, removeKeybind, findKeybindByCode } from './controls/control-keybinds.mjs';
import { loadGamepadBinds, saveGamepadBinds, addGamepadBind, removeGamepadBind, availableGamepadCombos, comboInfo, mergePiGamepadBindings } from './controls/gamepad-binds.mjs';
// API V2 (contracts/phase2-frontend.md, phase3-browser-sessions.md): off by default.
// Only the robot list, the selected robot's presence/capabilities (read-only, Phase 4
// step 1), the Status → Positions servo read (read-only, Phase 4 step 2) and the
// global Stop (V2 hold) can use it, and only after the
// user signs in from Settings (browser session) or a host supplies a credential provider.
import { v2Host } from './v2/host.mjs';
import { createV2Bridge, selectedRobotUpdate } from './v2/bridge.mjs';
import { createSessionController } from './v2/session-controller.mjs';
import { createSessionPreference } from './v2/session-preference.mjs';
import { createGlobalStop } from './controls/global-stop.mjs';
import { apiStatusView } from './components/v2-status.mjs';

const $ = (selector, parent = document) => parent.querySelector(selector);
const root = $('#page-content');
function savedRecords() { try { return JSON.parse(localStorage.getItem('rcsa.studio.records') || '[]').filter(validRecord).map(r => ({ ...r, id: String(r.id || crypto.randomUUID()) })); } catch { return []; } }
function savedSequence() {
  try {
    const raw = JSON.parse(localStorage.getItem(SEQUENCE_KEY) || '[]');
    if (!Array.isArray(raw)) return [];
    return raw.filter(step => validStep(step) && step.id.startsWith('user-action:')).slice(0, MAX_STEPS);
  } catch { return []; }
}
function storeSequence(list) { state.sequence = list; try { localStorage.setItem(SEQUENCE_KEY, JSON.stringify(list)); } catch { /* storage unavailable */ } render(); }
function storeCustomFolders(next) { state.customFolders = next; saveCustomFolders(next); render(); }
// Play the sequence back-to-back in order without inserting stand_slow between steps.
// A newer request or STOP changes state.revision, so guard() ends the remaining steps.
function allLibraryRecords() { return userActionRecords(state.poseDesigner?.actions); }
async function playSequenceStep(method, params, guard) {
  if (!state.demo) await waitForTelemetryIdle();
  guard();
  await commandWhenIdle(method, params, guard);
  if (state.demo) return;
  // Brief probe: handles Hiwonder's idle cooperative-stop flag and ensures the
  // action player is running before the next step polls for idle.
  await sleepGuarded(150, guard);
  try { await command(method, params); }
  catch (error) { if (!isPlayBusyError(error)) { /* already started or finished */ } }
}
function runSequence() {
  const steps = resolveSteps(state.sequence, allLibraryRecords()); if (!steps.length) return;
  return runWrite(`Sequence · ${steps.length} step(s)`, async guard => {
    for (const [index, step] of steps.entries()) {
      guard();
      state.lastAction = `Sequence ${index + 1}/${steps.length} · ${step.name}`;
      const label = $('#last-action-label'); if (label) label.textContent = state.lastAction;
      if (step.userAction) {
        for (let rep = 0; rep < step.times; rep++) {
          guard();
          state.lastAction = `Sequence ${index + 1}/${steps.length} · ${step.name}${step.times > 1 ? ` (${rep + 1}/${step.times})` : ''}`;
          const repLabel = $('#last-action-label'); if (repLabel) repLabel.textContent = state.lastAction;
          await playSequenceStep('PlayUserAction', [step.action, 1], guard);
        }
      } else {
        await playSequenceStep('RunActionFrom', [step.library, step.action, step.times], guard);
      }
    }
    state.lastAction = `Sequence finished requesting ${steps.length} step(s)`;
  }, { message: 'Sequence requested continuously step by step.' });
}
// Shared memory for this browser tab. Page functions receive this object to render HTML.
const state = {
  // Which page (and Settings tab) the address bar points to, e.g. /settings/imu-calibration.
  page: routeFromPath(location.pathname).page, settingsTab: routeFromPath(location.pathname).page === 'settings' ? routeFromPath(location.pathname).tab : 'general',
  statusTab: routeFromPath(location.pathname).page === 'status' ? routeFromPath(location.pathname).tab : 'positions',
  actionsTab: routeFromPath(location.pathname).tab === 'pose-designer' ? 'pose-designer' : 'library', catalog: [], robots: [], robot: null, hardware: null,
  positions: [], imu: null, recovery: null, carryMode: null, demo: false, demoClient: null, gateway: false,
  busy: false, polling: false, epoch: 0, revision: 0, latency: null, latencyHistory: [], syncedAt: null,
  imuAngles: null, imuAnglesHistory: { roll: [], pitch: [], yaw: [] }, imuYaw: 0, imuYawAt: null,
  selectedServo: 1, servoDraft: null, stepSize: 'small', modelView: 'front',
  jointTest: { viewFilter: 'all', jogMode: false },
  jointCalibration: freshJointCalibration(),
  standPitch: freshStandPitchCalibration(),
  // Actions → Sequence (controls/sequence.mjs): action shortcuts played in a row; this browser only.
  // Settings → Board connection: controller board chosen in this browser (no Pi API yet).
  boardChoice: loadBoardChoice(),
  customFolders: loadCustomFolders(), currentFolderId: 'root', libraryView: 'grid', librarySort: 'name', openActionMenu: null,
  actionDurations: {}, actionDurationsEpoch: 0, actionDurationsLoading: false,
  controlKeybinds: loadKeybinds(),
  gamepadBinds: loadGamepadBinds(), gamepadBindsEpoch: 0, gamepadBindsLoading: false,
  sequence: savedSequence(), records: savedRecords(), actionSearch: '', actionFilter: 'All', repeats: 1, catalogSearch: '',
  logs: [], lastAction: null, preview: false, streamUrl: null, behaviorMode: 5,
  modeOwned: false, robotMode:1, controlMethod:'pc', controlRunning:false,
  // true while the robot reports Mode 1 running but not its input method (Phase 5 step 4).
  modeInputUnknown: false,
  // Head targets start at the robot's calibrated centers (GetHardwareConfig.head_centers).
  headPan:null, headTilt:null, programStatus:null,
  // Keyboard timing of the current key press (from the gateway's start reply; see
  // controls/action-timing.mjs): { token, factor, keyboardSeconds, limited, kept }.
  keyTiming:null, ikSpeed: 0.5, ikSpeeds: null, ikSpeedDrafts: {}, ikSpeedOpen: false, labValues:{}, labColor:'red',
  visionDraft:{x:.5,y:.5,threshold:.3}, pickedColor:null,
  cameraError: false, cameraAttempted: false,
  calibrationJob: null, calibrationJobId: null, history: [[], [], []],
  // Guided IMU calibration (components/imu-calibration.mjs). Kind/draft = which flow is open,
  // step = pose shown, capturing / justCaptured = the pose being / just captured.
  calibrationKind: null, calibrationDraft: null, calibrationStep: null, calibrationCapturing: null,
  calibrationJustCaptured: null, calibrationSaved: false, calibrationSamples: 200,
  calibrationStillSince: null, calibrationAccelLog: [], calibrationSettings: null, calibrationSettingsEpoch: null,
  calibrationPoseBefore: 'null', calibrationDemoTilt: false,
  // Status page (controls/servo-status.mjs, controls/servo-setup.mjs) and the
  // configured servo count read with GetServoCount.
  servoStatus: freshServoStatus(), servoSetup: freshSetup(), servoCount: null, servoCountEpoch: null,
  // Settings → Board connection (GetBoardCommunication) and Gamepad durations.
  // source ('v1'|'v2'), etag and robotId describe the read behind `data` (the V1 panel shape).
  board: { data: null, source: null, etag: null, robotId: null, error: '', draft: null, epoch: null }, joystickTiming: { data: null, error: '', drafts: {}, epoch: null, open: true },
  // Settings → Camera (controls/camera-settings.mjs): saved config, live status, unsaved draft.
  camera: freshCamera(),
  // Vision Studio (pages/vision.mjs, controls/vision-studio.mjs): overlays, LAB mask, captures.
  visionStudio: freshVisionStudio(),
  // Control → Mode 2: Manual / Automatic ball selection draft (controls/ball-selection.mjs).
  ballSelection: freshBallSelection(),
  // Control → Mode 4: line point draft and the colour the robot confirmed (controls/line-selection.mjs).
  lineSelection: freshLineSelection(),
  // Actions & dance → Pose Designer (controls/pose-designer.mjs): config, frames, torque requests.
  poseDesigner: freshDesigner(),
  // API V2 capabilities of the selected robot (bridge selectedRobot(), frozen, read-only).
  // Kept apart from `hardware`: V1 GetHardwareConfig stays the source for every page.
  v2Capabilities: null
};
let heldCode = null;     // keyboard code of the held W/A/S/D key
let heldPadButton = null; // on-screen body pad button currently held down
let heldHeadKey = null;  // keyboard key of the held head arrow
let activeActionToken = null;

// The gateway waits for the action player to accept stand_slow after playback.
async function playThenStand(library, actionName, times = 1) {
  if (state.demo) {
    await command('RunActionFrom', [library, actionName, times]);
    if (actionName !== 'stand_slow') await command('RunActionFrom', ['ActionGroups', 'stand_slow', 1]);
    return;
  }
  const token = crypto.randomUUID();
  activeActionToken = token;
  try {
    return await requestApi(`/api/robots/${encodeURIComponent(state.robot.id)}/manual-movement`, {
      method: 'POST', timeout: 140000,
      body: JSON.stringify({ action: 'play', token, library, actionName, times })
    });
  } finally { if (activeActionToken === token) activeActionToken = null; }
}
const POSE_HOLD_MS = 5000;
async function sleepGuarded(ms, guard) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    guard();
    await new Promise(resolve => setTimeout(resolve, Math.min(150, end - Date.now())));
  }
  guard();
}
async function commandWhenIdle(method, params, guard = () => {}) {
  const deadline = Date.now() + 120000;
  while (Date.now() < deadline) {
    guard();
    try { return await command(method, params); }
    catch (error) {
      if (!isPlayBusyError(error)) throw error;
      await sleepGuarded(150, guard);
    }
  }
  throw new Error(`Another action is still running; ${method} timed out.`);
}
async function standSlowNow(guard = null) {
  if (hasCommand(state.catalog, 'RunActionFrom', state.hardware)) {
    if (guard) await commandWhenIdle('RunActionFrom', ['ActionGroups', 'stand_slow', 1], guard);
    else await command('RunActionFrom', ['ActionGroups', 'stand_slow', 1]);
    if (state.demo) return;
    if (guard) await sleepGuarded(120, guard);
    else await new Promise(resolve => setTimeout(resolve, 120));
    if (!active() || state.demo) return;
    try { await command('RunActionFrom', ['ActionGroups', 'stand_slow', 1]); }
    catch (error) { if (!isPlayBusyError(error)) return; }
    return;
  }
  if (hasCommand(state.catalog, 'StopUserActionAndStand', state.hardware)) {
    await command('StopUserActionAndStand', []);
  }
}
async function playPoseHoldThenStand(actionName, guard) {
  if (!state.demo) await waitForTelemetryIdle();
  guard();
  await commandWhenIdle('PlayUserAction', [actionName, 1], guard);
  if (!state.demo) {
    await sleepGuarded(120, guard);
    try { await command('PlayUserAction', [actionName, 1]); }
    catch (error) { if (!isPlayBusyError(error)) { /* already started */ } }
  }
}
async function playUserThenStand(actionName) {
  if (state.demo) {
    await command('PlayUserAction', [actionName, 1]);
    return;
  }
  const token = crypto.randomUUID();
  activeActionToken = token;
  try {
    return await requestApi(`/api/robots/${encodeURIComponent(state.robot.id)}/manual-movement`, {
      method: 'POST', timeout: 140000,
      body: JSON.stringify({ action: 'play-user', token, actionName })
    });
  } finally { if (activeActionToken === token) activeActionToken = null; }
}
const IK_SPEED_KEY = 'rcsa.studio.ikSpeeds';
const IK_SPEED_MAX = 1.0;
const IK_SPEED_DIRS = ['forward', 'backward', 'rotate_left', 'rotate_right', 'shift_left', 'shift_right'];
function clampIkSpeed(value, fallback = 0.5) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.round(Math.max(0, Math.min(IK_SPEED_MAX, n)) * 10) / 10;
}
function loadIkSpeeds() {
  const defaults = Object.fromEntries(IK_SPEED_DIRS.map(dir => [dir, 0.5]));
  try {
    const parsed = JSON.parse(localStorage.getItem(IK_SPEED_KEY) || '{}');
    if (parsed && typeof parsed === 'object') {
      for (const dir of IK_SPEED_DIRS) {
        if (parsed[dir] !== undefined) defaults[dir] = clampIkSpeed(parsed[dir], 0.5);
      }
    }
  } catch { /* ignore storage errors */ }
  return defaults;
}
function saveIkSpeeds() {
  try { localStorage.setItem(IK_SPEED_KEY, JSON.stringify(state.ikSpeeds)); } catch { /* ignore */ }
}
state.ikSpeeds = loadIkSpeeds();
state.ikSpeed = state.ikSpeeds.forward;
function ikSpeedFor(direction) {
  if (direction && state.ikSpeeds && Number.isFinite(state.ikSpeeds[direction])) return clampIkSpeed(state.ikSpeeds[direction]);
  return clampIkSpeed(state.ikSpeed);
}
function syncIkSpeedDom() {
  const drafts = state.ikSpeedDrafts || {};
  for (const dir of IK_SPEED_DIRS) {
    const saved = ikSpeedFor(dir);
    const draft = drafts[dir];
    const shown = draft !== undefined && Number.isFinite(draft) ? draft : saved;
    const range = root.querySelector(`[data-ik-speed-range="${dir}"]`);
    if (range) range.value = shown.toFixed(1);
    const val = root.querySelector(`[data-ik-speed-val="${dir}"]`);
    if (val) val.textContent = shown.toFixed(1);
  }
  updateHeldStatus();
}
const useContinuousIK = () => !state.demo && hasCommand(state.catalog, 'KeepMoving', state.hardware);
// Held W/A/S/D and on-screen pad buttons -> Continuous IK gait (KeepMoving every 250 ms,
// falling back to legacy StartPCMovement/RenewPCMovement if KeepMoving is not exposed).
const heldMovement = createHeldMovement({
  renewMs: 250,
  leaseMs: 5000,
  request: async (action, token, direction) => {
    const speed = ikSpeedFor(direction);
    if (state.demo) { // Demo: simulated in the browser, no robot request.
      if (action === 'start') {
        log('Demo Continuous IK', `${direction} · speed ${speed.toFixed(1)}`);
      } else if (action === 'stop') log('Demo Continuous IK stop', 'Pi closes step and returns to stand_slow');
      return { active: action !== 'stop', engine: 'ik_gait' };
    }
    if (useContinuousIK()) {
      const ikAction = action === 'stop' ? 'ik-stop' : 'ik-keep';
      return requestApi(`/api/robots/${encodeURIComponent(state.robot.id)}/manual-movement`, {
        method: 'POST', timeout: action === 'start' ? 15000 : action === 'renew' ? 1500 : 10000,
        body: JSON.stringify(ikAction === 'ik-keep'
          ? { action: 'ik-keep', token, direction, speed }
          : { action: 'ik-stop', token })
      });
    }
    const reply = await requestApi(`/api/robots/${encodeURIComponent(state.robot.id)}/manual-movement`, {
      // Start can wait for the previous press to finish standing. A renewal answer
      // after the 1.8 s lease is useless, so it gives up after 1 s and the next tick
      // sends a fresh one (held-movement.mjs decides when the press has lapsed).
      method: 'POST', timeout: action === 'start' ? 30000 : action === 'renew' ? 1000 : 10000,
      body: JSON.stringify({ action, token, ...(action === 'start' ? { direction } : {}) })
    });
    if (action === 'start' && reply?.timing) state.keyTiming = { ...reply.timing, token };
    return reply;
  },
  changed: () => { syncButtons(); updateHeldStatus(); },
  failed: error => { heldCode = null; heldPadButton = null; failure(error); }
});
// Background robot reads wait while the body moves (controls/motion-quiet.mjs).
const motionQuiet = createMotionQuiet();
const bodyMoving = () => motionQuiet.quiet(heldMovement.active || !!activeActionToken || !!state.poseDesigner?.running);
// Gamepad control: joystick.service walks the robot by itself, so the page cannot see
// when the body moves. Joint reads use the same servo bus as its gait frames, so they
// wait for the whole time Gamepad control runs (also when another tab started it).
// A running Mode 1 whose input method is unknown may be the gamepad, so it counts too.
const gamepadRunning = () => ((state.robotMode || 1) === 1 && (state.controlMethod === 'gamepad' || state.modeInputUnknown) && !!state.controlRunning)
  || state.programStatus?.gamepadService === 'active';
const busQuiet = () => bodyMoving() || gamepadRunning();
const directionLabels = { forward: 'forward', backward: 'backward', rotate_left: 'rotate left', rotate_right: 'rotate right', shift_left: 'shift left', shift_right: 'shift right' };
// The timing of the key press being held, e.g. " · 1 s per action (×2.00)".
function keyTimingText() {
  const timing = state.keyTiming;
  if (!timing || timing.token !== heldMovement.token || !Number.isFinite(timing.factor)) return '';
  if (timing.kept) return ` · ×${timing.factor.toFixed(2)} (kept from the start of this press)`;
  return ` · ${seconds(timing.keyboardSeconds)} per action (×${timing.factor.toFixed(2)})${timing.limited ? ' — keyboard limit' : ''}`;
}
// " · last hold: 12 renewals, longest gap 420 ms" (gaps near 1800 ms = the robot stopped).
function lastHoldText() {
  const hold = heldMovement.lastHold;
  if (!hold) return '';
  return ` · last hold: ${hold.renewals} renewal${hold.renewals === 1 ? '' : 's'}, longest gap ${Math.round(hold.maxGapMs)} ms${hold.missed ? `, ${hold.missed} unanswered` : ''}`;
}
function updateHeldStatus() {
  const status = $('#held-movement-status');
  const ik = useContinuousIK() || state.demo;
  if (status) status.textContent = heldMovement.active
    ? (ik
      ? `IK gait: ${directionLabels[heldMovement.direction] || 'stopping…'}${heldMovement.direction ? ` · speed ${ikSpeedFor(heldMovement.direction).toFixed(1)}` : ''}`
      : `Movement: ${directionLabels[heldMovement.direction] || 'stopping…'}${heldMovement.direction ? keyTimingText() : ''}`)
    : manualPC(state) ? (ik ? `Hold W / A / S / D or pad buttons · IK speed ${state.ikSpeed.toFixed(1)}${lastHoldText()}` : `Hold W / A / S / D to move${lastHoldText()}`)
    : state.recoveryLock ? 'Paused for fall recovery: keys are ignored' : 'Press Start to enable PC controls';
}
// Release everything held (body keys, pad buttons and head arrows). Used on key up, blur,
// hidden page, navigation, mode change and disconnect.
function releasePadWalk() {
  if (!heldPadButton) return;
  heldPadButton = null;
  if (!heldCode) { heldMovement.stop(); syncButtons(); updateHeldStatus(); }
}
function releaseMovement() { heldCode = null; heldPadButton = null; heldHeadKey = null; const done = heldMovement.stop(); headControl.stop(); syncButtons(); updateHeldStatus(); return done; }
const headControl = createHeadControl({
  enabled: () => manualPC(state) && active() && !state.busy && !document.hidden && Number.isInteger(state.headPan) && Number.isInteger(state.headTilt),
  read: () => ({ pan:state.headPan, tilt:state.headTilt }),
  // Raw set_pwm_servo: servo 1 = tilt, servo 2 = pan. (SetPWMServo would add a pan offset.)
  // ROBOT_BUSY means the gateway sent nothing (a walk request was in flight): skip this step.
  write: (axis, target) => command('set_pwm_servo', [150,1,axis==='pan'?2:1,target]).catch(error => { if (error.code === 'ROBOT_BUSY') return false; throw error; }),
  updated: (axis,target) => { state[axis==='pan'?'headPan':'headTilt'] = target; updateHeadTarget(); },
  failed: failure
});
function updateHeadTarget() {
  const label = $('#head-target');
  if (label) label.textContent = `Pan ${state.headPan ?? '—'} · Tilt ${state.headTilt ?? '—'} µs targets`;
}
// Center the head with the robot's own CenterHead command (saved calibrated center,
// 500 ms). The website never changes the saved centers.
async function centerHead() {
  await headControl.stop();
  const result = await command('CenterHead', [500]);
  const targets = result?.targets;
  if (!Number.isInteger(targets?.servo1) || !Number.isInteger(targets?.servo2)) throw new Error('The robot did not report its head center.');
  state.headTilt = targets.servo1; state.headPan = targets.servo2; updateHeadTarget();
}
// Mode 2 ball selection: Select ball (click) and Find ball (one read-only snapshot search).
const ballSelection = createBallSelection({ state, render, toast });
// Mode 4 line selection: Select line (one click), Apply = SetThreshold(4) once, then SetPoint(4) once + colour readback.
const lineSelection = createLineSelection({ state, render, toast, command, runWrite });
// Camera picture changed or closed: a picked point no longer matches what is shown.
function cameraChanged() { if (state.ballSelection) state.ballSelection = clearBallSelection(state.ballSelection); lineSelection.cameraChanged(); }
// Select / Start / Stop / Reset / Restart for the 18 robot modes (controls/mode-controller.mjs).
const modeController = createModeController({
  state, command, runWrite, render, toast, openEditor, centerHead,
  invalidateSelection: () => ballSelection.invalidate(), selectionApplied: point => ballSelection.applied(point),
  invalidateLine: () => lineSelection.invalidate(),
  releaseBody: () => { heldCode = null; heldPadButton = null; return heldMovement.stop(); },
  stopHead: () => { heldHeadKey = null; return headControl.stop(); }, stopHeartbeat, startHeartbeat,
  invalidateRecovery: () => recoveryMonitor.invalidate(),
  // Phase 5 step 3: Start and the stop before a mode switch may use API V2
  // (PUT / DELETE /mode-session). The bridge `v2` is created below; these run on
  // user actions, after it exists. The controller itself keeps demo on V1.
  startSession: ({ mode, method, v1Start }) => v2.startModeSession({ robotId: state.robot?.id, mode, method, v1Start }),
  stopSession: ({ v1Stop }) => v2.stopModeSession({ robotId: state.robot?.id, v1Stop }),
  // Phase 5 step 4: read-only sync with the robot's own mode lifecycle
  // (GET /mode-session). With V1 (default) it reads nothing and returns no session.
  readSession: () => v2.readModeSession({ robotId: state.robot?.id }),
  restarted: () => {
    if (state.demo) state.demoClient.restartProgram();
    state.board = { ...state.board, data: null, source: null, etag: null, robotId: null, epoch: null, error: 'The robot program is restarting. Press Refresh when it is ready.' };
    state.joystickTiming = { ...state.joystickTiming, data: null, epoch: null };
    servoSetup.invalidate('The robot program restarted. Press Get Status again.');
  }
});
// Fall recovery (Modes 1, 2, 3 and 4, as reported by the robot): pauses inputs while the robot
// recovers and asks "Continue?" only when the robot and gateway support approval.
const recoveryCommand = (method, params = []) => {
  if (state.demo) return command(method, params);
  if (method === 'GetAutoStandUpStatus') return v2.readRecovery({ robotId: state.robot?.id, v1Read: () => command(method, params) });
  if (method === 'ApproveRecovery' || method === 'DeclineRecovery') {
    return v2.decideRecovery({ robotId: state.robot?.id, recoveryId: params[0],
      decision: method === 'ApproveRecovery' ? 'approve' : 'decline', v1Decide: () => command(method, params) });
  }
  return command(method, params);
};
const recoveryMonitor = createRecoveryMonitor({
  state, command: recoveryCommand, render, toast,
  releaseInputs: () => { releaseMovement(); },        // clears held keys/pointer, stops renewals
  approved: mode => { if (mode === 2) ballSelection.invalidate(); if (mode === 4) lineSelection.recoveryContinued(); },
  // "Stay stopped" confirmed: the robot marked Control stopped, so the page does the same.
  // Nothing is sent; a later Start begins a new session.
  markStopped: () => { releaseMovement(); stopHeartbeat(); state.controlRunning = false; state.modeOwned = false; lineSelection.invalidate(); },
  openDialog: () => {
    const dialog = $('#recovery-dialog'); if (!dialog || dialog.open) return;
    const text = approvalDialogText(state); // Mode 1 / 2 / 3 / 4 wording
    $('#recovery-dialog-eyebrow').textContent = text.eyebrow; $('#recovery-dialog-body').innerHTML = text.body;
    dialog.showModal();
  },
  closeDialog: () => { const dialog = $('#recovery-dialog'); if (dialog?.open) dialog.close(); }
});
// Compact recovery popup: update the persistent live region only when its text changes,
// so screen readers announce each phase once. Never moves focus.
let recoveryPopupHtml = '';
function syncRecoveryPopup() {
  const live = $('#recovery-popup-live'), html = recoveryPopup(state);
  if (!live || html === recoveryPopupHtml) return;
  recoveryPopupHtml = html; live.innerHTML = html;
}
// Closing the question (×, Esc) is never approval: remember it and do not reopen it.
$('#recovery-dialog').addEventListener('close', () => recoveryMonitor.dismiss());

// ---- Status page: measured servo positions (controls/servo-status.mjs) ----
// Read-only. One request at a time; stops while hidden, away from Status → Positions,
// disconnected or busy with a write.
const robotPath = suffix => `/api/robots/${encodeURIComponent(state.robot.id)}/${suffix}`;
// Phase 4 step 2: the read goes through the V2 bridge, which uses V2 only in mode
// 'v2' and otherwise sends the same V1 request as before (at most one V1 fallback
// read after a failed V2 read, and only while a read is still wanted).
const servoReadWanted = () => state.page === 'status' && ['positions', 'joint-test'].includes(state.statusTab) && active() && !document.hidden && !state.busy && !busQuiet();
const servoPoller = createServoStatusPoller({
  state,
  wanted: servoReadWanted,
  read: async ids => {
    if (state.demo) { await new Promise(resolve => setTimeout(resolve, 200)); return state.demoClient.servoStatus(ids); }
    if (!hasCommand(state.catalog, 'GetBusServosStatus', state.hardware)) throw Object.assign(new Error('This gateway does not provide GetBusServosStatus.'), { code: 'GATEWAY_UNSUPPORTED' });
    const path = robotPath('servo-status');
    return v2.readServoStatus({
      robotId: state.robot.id, ids, canFallback: servoReadWanted,
      v1Read: ids => requestApi(path, { method: 'POST', timeout: 30000, body: JSON.stringify({ ids }) })
    });
  },
  changed: () => { if (state.page === 'status' && ['positions', 'joint-test'].includes(state.statusTab) && !root.contains(document.activeElement?.closest?.('input,select,textarea'))) render(); }
});
servoPoller.setLive(false);

// ---- Status → Set ID: isolated single-servo ID change (controls/servo-setup.mjs) ----
// Asked every time Get Status is pressed. Closing the dialog is "not confirmed".
function confirmIsolation() {
  return new Promise(resolve => {
    let answered = false;
    const dialog = $('#editor-dialog');
    openEditor('Exactly one servo connected?', `<p>The single-servo diagnostic is not addressed to an ID. With several servos connected their replies can collide, and the ID change would affect the wrong servo.</p><p class="muted">The board cannot count connected servos, so only you can confirm this.</p><label class="check-field"><input type="checkbox" name="single" required> I confirm that <strong>exactly one</strong> bus servo is physically connected to the controller.</label><div class="dialog-footer"><button class="button" type="button" data-close-dialog>Cancel</button><button class="button primary" type="submit">Read the servo</button></div>`,
      form => { answered = true; dialog.close(); resolve(form.elements.single.checked === true); });
    dialog.addEventListener('close', () => { if (!answered) resolve(false); }, { once: true });
  });
}
// Get Status (board check, confirmation, diagnose) is always V1: V2 has no
// equivalent of the unaddressed single-servo diagnostic. Phase 4 step 4: only
// the ID write itself may go through V2 (bridge changeServoId), and only after
// that V1 Get Status reached `ready`. It is never followed by a V1 write once
// the V2 POST may have been sent.
const servoSetupRequest = (action, body) => state.demo ? Promise.resolve().then(() => state.demoClient.servoSetup(action, body))
  : requestApi(robotPath('servo-setup'), { method: 'POST', timeout: 30000, body: JSON.stringify({ action, ...body }) });
const servoSetup = createServoSetup({
  state, confirmIsolation,
  readBoard: () => command('GetBoardCommunication'),
  setupRequest: servoSetupRequest,
  writeId: async (oldId, newId) => {
    const v1Write = () => servoSetupRequest('set-id', { oldId, newId, confirmSingleServo: true });
    if (state.demo) return { result: await v1Write(), source: 'v1' };
    const written = await v2.changeServoId({ robotId: state.robot?.id, currentId: oldId, newId, v1Write });
    return { result: written.data, source: written.source };
  },
  changed: () => { if (state.page === 'status') render(); }
});
// ---- Status → Positions: Servo Workspace (controls/servo-workspace.mjs) ----
// Each write is ONE API V2 command (bridge servoWorkspace, created below; these run
// on user actions, after it exists). Never sent through V1, never retried. The
// measured positions stay refresh-on-demand through the poller above.
state.servoWorkspace = freshWorkspace();
const servoWorkspace = createServoWorkspace({
  state,
  send: request => v2.servoWorkspace({ robotId: state.robot?.id, ...request }),
  confirm: request => poseConfirm(request),
  changed: () => { if (state.page === 'status' && ['positions', 'joint-test'].includes(state.statusTab) && !root.contains(document.activeElement?.closest?.('input:not([type=radio]),select,textarea'))) render(); }
});
const SERVO_WORKSPACE_LABELS = { 'servo-ws-apply': 'Move selected servos', 'servo-ws-release': 'Release servo torque', 'servo-ws-reset': 'Reset initial pose', 'servo-ws-assembly': 'Assembly pose' };
const SERVO_WORKSPACE_TASKS = { 'servo-ws-apply': 'applyPulses', 'servo-ws-release': 'releaseTorque', 'servo-ws-reset': 'resetPose', 'servo-ws-assembly': 'assemblyPose' };
// Same busy rules as runWrite (the page is busy, so the position readback pauses),
// but a cancelled confirmation is logged as nothing sent.
async function moveJointTestServo(id, target) {
  if (!active() || state.busy || !state.jointTest?.jogMode) return;
  const min = 0;
  const max = 1000;
  const val = Math.max(min, Math.min(max, Math.round(Number(target))));
  if (!Number.isFinite(val)) return;
  const readPos = sid => Number.isFinite(state.positions?.[sid - 1])
    ? state.positions[sid - 1]
    : state.servoStatus?.byId?.[sid]?.state === 'ok' ? state.servoStatus.byId[sid].position : null;
  const base = readPos(id);
  const moves = [{ id, pulse: val }];
  const pairMode = state.jointTest?.pairMode || 'off';
  if ((pairMode === 'mirror' || pairMode === 'same') && Number.isFinite(base)) {
    const partnerId = pairPartnerOf(id);
    const pBase = partnerId ? readPos(partnerId) : null;
    if (partnerId && Number.isFinite(pBase)) {
      const pMin = 0;
      const pMax = 1000;
      const delta = val - Math.round(base);
      if (delta !== 0) {
        const pNext = Math.max(pMin, Math.min(pMax, Math.round(pBase) + (pairMode === 'mirror' ? -delta : delta)));
        moves.push({ id: partnerId, pulse: pNext });
      }
    }
  }
  const args = [200, moves.length];
  for (const m of moves) args.push(m.id, m.pulse);
  try {
    await command('SetBusServoPulse', args);
    const ts = Date.now();
    for (const m of moves) {
      if (Array.isArray(state.positions)) { state.positions[m.id - 1] = m.pulse; state.positionsAt = ts; }
      if (state.servoStatus?.byId?.[m.id]) state.servoStatus.byId[m.id] = { ...state.servoStatus.byId[m.id], state: 'ok', position: m.pulse };
      const out = root.querySelector(`[data-pose-measured="${m.id}"]`);
      if (out) { if (out.tagName === 'INPUT') out.value = String(m.pulse); else out.textContent = String(m.pulse); }
      const slider = root.querySelector(`[data-joint-move-slider="${m.id}"]`);
      if (slider) slider.value = String(m.pulse);
    }
  } catch (error) { failure(error); }
}
function stepJointTestServo(id, delta) {
  if (!active() || state.busy || !state.jointTest?.jogMode || !Number.isFinite(delta)) return;
  const cur = Number.isFinite(state.positions?.[id - 1])
    ? state.positions[id - 1]
    : state.servoStatus?.byId?.[id]?.state === 'ok' ? state.servoStatus.byId[id].position : null;
  if (!Number.isFinite(cur)) return;
  return moveJointTestServo(id, cur + delta);
}
async function previewJointCalPulse(target) {
  const jc = state.jointCalibration || freshJointCalibration();
  if (!active() || state.busy || !jc.active) return;
  const id = Number(jc.selectedId) || 1;
  const name = jointNameFor(jc, id);
  const pulse = Math.max(0, Math.min(1000, Math.round(Number(target) ?? 500)));
  state.jointCalibration = { ...jc, pulse };
  const r = $('#jc-pulse-range'), n = $('#jc-pulse-input');
  if (r) r.value = String(pulse);
  if (n) n.value = String(pulse);
  try {
    await command('PreviewJointPulse', [name, pulse]);
    if (Array.isArray(state.positions)) { state.positions[id - 1] = pulse; state.positionsAt = Date.now(); }
  } catch (error) { failure(error); }
}
async function servoWorkspaceWrite(op) {
  const label = SERVO_WORKSPACE_LABELS[op];
  if (state.demo) { toast('The Servo Workspace is not available in demo mode.'); return; }
  if (!active()) { toast('Connect a robot first.'); return; }
  if (heldMovement.active) { toast('Release the movement key before another command.'); return; }
  if (state.busy) { toast('Another request is in progress.'); return; }
  const revision = ++state.revision; state.busy = true; syncButtons();
  try {
    const executed = await servoWorkspace[SERVO_WORKSPACE_TASKS[op]]();
    if (executed) { log(label, 'Executed'); toast(state.servoWorkspace.message || 'Servo command sent.'); }
  } catch (error) {
    log(label, error.code || 'Request failed', true); failure(error);
  } finally { if (revision === state.revision) { state.busy = false; render(); } }
}
// ---- Actions & dance → Pose Designer (controls/pose-designer.mjs) ----
// Dialogs resolve false when closed without confirming (×, Esc, Cancel). A close event left
// over from the previous dialog is ignored while the next one is already open.
function editorQuestion(title, html, answer) {
  return new Promise(resolve => {
    let answered = false;
    const dialog = $('#editor-dialog');
    const onClose = () => { if (dialog.open) return; dialog.removeEventListener('close', onClose); if (!answered) resolve(answer.cancelled); };
    openEditor(title, html, form => { const value = answer.submit(form); answered = true; dialog.removeEventListener('close', onClose); dialog.close(); resolve(value); });
    dialog.addEventListener('close', onClose);
  });
}
const poseConfirm = ({ title, body, confirmLabel = 'Confirm', checkbox = null }) => editorQuestion(title,
  `<p>${esc(body)}</p>${checkbox ? `<label class="check-field"><input type="checkbox" name="confirmed" required> <strong>${esc(checkbox)}</strong></label>` : ''}<div class="dialog-footer"><button class="button" type="button" data-close-dialog>Cancel</button><button class="button primary" type="submit">${esc(confirmLabel)}</button></div>`,
  { cancelled: false, submit: form => { if (checkbox && form.elements.confirmed?.checked !== true) throw new Error('Tick the confirmation first.'); return true; } });
const posePromptName = ({ title, value = '', hint = '' }) => editorQuestion(title,
  `<label class="field">Action name<input name="name" required maxlength="64" pattern="[A-Za-z0-9_\\-]+" value="${esc(value)}" autocomplete="off" autofocus></label>${hint ? `<p class="muted">${esc(hint)}</p>` : ''}<div class="dialog-footer"><button class="button" type="button" data-close-dialog>Cancel</button><button class="button primary" type="submit">Continue</button></div>`,
  { cancelled: null, submit: form => form.elements.name.value.trim() });
// Phase 4 step 6: only the saved actions list and Save / Save as may use API V2 (the
// bridge `v2` is created below; these run on user actions, after it exists). Demo
// always uses V1. Open, rename, delete, play, preview, torque and stops stay V1.
// Browser-only frame labels per Pose Designer action name (Pi stores duration_ms + servos only).
const POSE_LABELS_KEY = 'rcsa.studio.poseFrameLabels';
function readAllPoseLabels() { try { const raw = JSON.parse(localStorage.getItem(POSE_LABELS_KEY) || '{}'); return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}; } catch { return {}; } }
function savePoseLabels(name, frames) {
  if (!name || !Array.isArray(frames)) return;
  const all = readAllPoseLabels();
  const labels = frames.map(f => (typeof f?.label === 'string' ? f.label.trim().slice(0, 40) : ''));
  if (labels.some(Boolean)) all[name] = labels; else delete all[name];
  try { localStorage.setItem(POSE_LABELS_KEY, JSON.stringify(all)); } catch { /* storage unavailable */ }
}
function applyStoredPoseLabels(name) {
  const labels = readAllPoseLabels()[name];
  if (!Array.isArray(labels) || !state.poseDesigner?.project?.frames) return;
  labels.forEach((label, i) => { if (label && state.poseDesigner.project.frames[i]) poseDesigner.setFrameLabel(i, label); });
}
let telemetryInFlight = null;
async function waitForTelemetryIdle() {
  if (!telemetryInFlight) return;
  await Promise.race([telemetryInFlight.catch(() => {}), new Promise(resolve => setTimeout(resolve, 2500))]);
}
function isPlayBusyError(error) {
  if (error?.code !== 'ROBOT_REJECTED') return false;
  const reason = String(error.details?.reason || error.message || '').trim().toLowerCase();
  return reason.includes('still running') || reason.includes('already running');
}
const poseDesigner = createPoseDesigner({
  state, command, runWrite, toast, confirm: poseConfirm, promptName: posePromptName,
  listActions: ({ v1List }) => state.demo ? v1List().then(reply => ({ reply, source: 'v1' }))
    : v2.listUserActions({ robotId: state.robot?.id, v1List }),
  saveAction: ({ name, frames, overwrite, v1Save }) => state.demo ? v1Save().then(() => ({ source: 'v1' }))
    : v2.saveUserAction({ robotId: state.robot?.id, name, frames, overwrite, v1Save }),
  beforeCommand: () => state.demo ? Promise.resolve() : waitForTelemetryIdle(),
  verifyPlayStarted: async ({ ms, retry }) => {
    // Hiwonder's ActionGroupControl keeps a cooperative stop flag if Stop was called
    // while idle, causing the first PlayUserAction to exit immediately without moving.
    // Probing once after 120 ms (strictly shorter than ms) is rejected with "running"
    // when attempt #1 is already playing, and starts playback if attempt #1 was eaten.
    if (state.demo || ms < 250) return;
    await new Promise(resolve => setTimeout(resolve, 120));
    if (!active() || state.demo) return;
    try { await retry(); }
    catch (error) { if (!isPlayBusyError(error)) return; }
  },
  resetRobotPose: async ({ wasRunning = false } = {}) => {
    if (wasRunning && hasCommand(state.catalog, 'StopUserAction', state.hardware)) {
      await command('StopUserAction', []).catch(() => {});
    }
    await standSlowNow();
  },
  onLiveNudge: () => updateSensorDom(),
  changed: () => { if (state.page === 'actions' && !root.contains(document.activeElement?.closest?.('input:not([type=checkbox]),select,textarea'))) render(); }
});
const poseDesignerOpen = () => state.page === 'actions' && state.actionsTab === 'pose-designer';

async function loadActionDurations() {
  if (state.demo || state.actionDurationsLoading || !active()) return;
  if (!hasCommand(state.catalog, 'GetUserAction', state.hardware)) return;
  const epoch = state.epoch;
  if (state.actionDurationsEpoch !== epoch) {
    state.actionDurations = {};
    state.actionDurationsEpoch = epoch;
  }
  const missing = (state.poseDesigner?.actions || []).filter(a => !Number.isSafeInteger(a.durationMs) && state.actionDurations[a.name] === undefined);
  if (!missing.length) return;
  state.actionDurationsLoading = true;
  try {
    for (const item of missing) {
      if (epoch !== state.epoch || !active() || state.page !== 'actions' || state.actionsTab !== 'library' || state.libraryView !== 'list') break;
      try {
        const res = await command('GetUserAction', [item.name]);
        if (epoch !== state.epoch) break;
        const frames = Array.isArray(res?.frames) ? res.frames : [];
        const total = frames.reduce((sum, f) => sum + (Number.isSafeInteger(f?.duration_ms) ? f.duration_ms : 0), 0);
        state.actionDurations[item.name] = total > 0 ? total : null;
      } catch {
        state.actionDurations[item.name] = null;
      }
      if (state.page === 'actions' && state.actionsTab === 'library' && state.libraryView === 'list' && !state.busy) render();
    }
  } finally {
    state.actionDurationsLoading = false;
    if (epoch === state.epoch && state.page === 'actions' && state.actionsTab === 'library' && state.libraryView === 'list' && !state.busy) render();
  }
}

let heldDiagramTimer = null;
function scheduleHeldDiagramClear() {
  if (heldDiagramTimer !== null) { clearTimeout(heldDiagramTimer); heldDiagramTimer = null; }
  const epoch = state.epoch;
  heldDiagramTimer = setTimeout(() => {
    heldDiagramTimer = null;
    if (epoch !== state.epoch || state.poseDesigner?.diagramAction !== 'held') return;
    state.poseDesigner = { ...state.poseDesigner, diagramAction: null, selected: [], group: null };
    if (poseDesignerOpen() && !state.busy) render();
  }, 5000);
}

// Demo errors are certain refusals (the simulated robot said no).
const demoRefusal = error => Object.assign(error, { code: error.code || 'ROBOT_REJECTED', details: { reason: error.message } });

// While this tab owns a recovery-capable mode, read status often (read-only request).
let recoveryTimer = null, recoveryPolling = false, lastRecoveryAt = 0;
function syncRecoveryTimer() {
  const wanted = recoveryOwned(state) && active();
  if (wanted && !recoveryTimer) recoveryTimer = setInterval(() => {
    if (document.hidden) return;
    if (heldMovement.active && Date.now() - lastRecoveryAt < 1800) return;
    recoveryTick().catch(() => {});
  }, 600);
  if (!wanted && recoveryTimer) { clearInterval(recoveryTimer); recoveryTimer = null; }
}
async function recoveryTick() {
  if (recoveryPolling || !recoveryOwned(state)) return;
  recoveryPolling = true; lastRecoveryAt = Date.now(); const epoch = state.epoch;
  try {
    const status = await recoveryCommand('GetAutoStandUpStatus');
    if (epoch !== state.epoch) return;                  // robot or workspace changed meanwhile
    state.recovery = status;
    if (recoveryMonitor.apply(status)) render(); else updateSensorDom();
  } finally { recoveryPolling = false; }
}
let heartbeatTimer, editorSubmit, telemetryTimer, registryTimer;
function active() { return state.demo || (state.robot?.status === 'online' && !!state.hardware); }
function toast(message, kind = '') {
  const item = document.createElement('div'); item.className = `toast ${kind}`;
  item.append(document.createTextNode(message)); $('#toasts').append(item);
  setTimeout(() => item.remove(), kind === 'error' ? 8500 : 4500);
}
function log(label, detail = 'Command accepted', error = false) {
  state.logs.unshift({ label, detail: state.demo ? `Demo · ${detail}` : detail, error, time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) });
  state.logs = state.logs.slice(0, 30);
  const list = $('#activity-list'); if (list) list.innerHTML = activityList(state);
}
function failure(error) {
  // A robot refusal is a confirmed reply and often contains the only useful fix
  // (for example, a running joystick service). Show that reason even though the
  // conservative gateway also marks failed writes as outcomeUnknown.
  const text = error.details?.reason || (error.details?.outcomeUnknown ? 'No execution confirmation. Check the robot before retrying this command.' : error.name === 'TimeoutError' ? 'The gateway timed out. Check the connection before retrying.' : error.message || 'The request could not be completed.');
  toast(text, 'error'); return text;
}
// All robot requests go through this function. Demo requests stay inside the browser.
async function command(method, params = []) {
  if (state.demo) return state.demoClient.command(method, params);
  if (!state.robot || state.robot.status !== 'online') throw new Error('Discover and select an online robot first.');
  if (!state.catalog.some(c => c.method === method)) throw new Error(`${method} is not exposed by this gateway.`);
  const { result } = await requestApi(`/api/robots/${encodeURIComponent(state.robot.id)}/commands`, { method: 'POST', body: JSON.stringify({ method, params }) });
  return result;
}
// Stop-type buttons stay clickable while another request is running.
// head-center stays available while walking (it checks `busy` itself).
// Recovery decisions must work even while another request (e.g. a step) is waiting.
const alwaysAvailable = ['stop', 'mode-stop', 'movement-stop', 'head-center',
  'recovery-continue', 'recovery-stay', 'recovery-refresh', 'recovery-notice-close',
  'recovery-popup-dismiss', 'demo-fall', // demo-fall only talks to the in-browser demo robot
  'pose-stop', 'pose-stop-stand'];       // Pose Designer stops (a preview may still be running)
function syncButtons() {
  root.querySelectorAll('button[data-op], button[type="submit"]').forEach(button => {
    const jobState = state.calibrationJob?.state || state.calibrationJob?.status;
    // Save needs state "ready" AND a valid result from the robot (not just six captures).
    if (button.dataset.op === 'save-calibration') button.disabled ||= !canSaveCalibration(state.calibrationJob) || !hasCommand(state.catalog, 'SaveIMUCalibration', state.hardware);
    if (button.dataset.op === 'capture-pose') button.disabled ||= !['ready', 'awaiting_pose', 'collecting', 'started'].includes(jobState);
    if (button.dataset.initialDisabled === undefined) button.dataset.initialDisabled = String(button.disabled);
    const keepDuringHold = button.dataset.op === 'walk';
    button.disabled = button.dataset.initialDisabled === 'true'
      || ((state.busy || (heldMovement.active && !keepDuringHold)) && !alwaysAvailable.includes(button.dataset.op));
    if (keepDuringHold) button.classList.toggle('pressed', !!heldMovement.direction && heldMovement.direction === button.dataset.direction);
  });
  $('#stop-button').disabled = !active();
  const headSupported = hasCommand(state.catalog, 'set_pwm_servo', state.hardware) || state.demo;
  root.querySelectorAll('[data-head]').forEach(button => { button.disabled = !manualPC(state) || !active() || state.busy || !headSupported; });
}
function updateChrome() {
  const page = pages.find(p => p.id === state.page);
  // Settings → IMU Calibration has its own heading and browser-tab title.
  const tab = state.page === 'settings' && state.settingsTab !== 'general' ? settingsTabs.find(t => t.id === state.settingsTab)
    : state.page === 'status' && state.statusTab !== 'positions' ? statusTabs.find(t => t.id === state.statusTab)
    : poseDesignerOpen() ? actionsTabs.find(t => t.id === 'pose-designer') : null;
  const section = state.page === 'status' ? 'Diagnostics' : state.page === 'actions' ? 'Actions' : 'Settings';
  document.title = tab ? `${tab.title} · ${section} · RCSA Bot Studio` : `${page.title} · RCSA Bot Studio`;
  $('#page-title').textContent = tab ? tab.title : page.title;
  $('#page-eyebrow').textContent = state.page === 'settings' && tab ? 'MAINTAIN · SETTINGS' : state.page === 'status' && tab ? 'MAINTAIN · DIAGNOSTICS' : page.eyebrow;
  $('#navigation').innerHTML = navHtml(state);
  $('#connection-label').textContent = state.demo ? 'RCSA Bot · Demo' : state.robot ? `${state.robot.model} · ${state.robot.status === 'online' ? 'Online' : 'Offline'}` : 'Connect robot';
  $('#connection-dot').className = `status-dot ${state.demo ? 'demo' : active() ? 'online' : ''}`;
  if ($('#mode-badge')) {
    $('#mode-badge').textContent = state.demo ? 'DEMO' : active() ? 'LIVE' : 'OFFLINE';
    $('#mode-badge').className = `mode-badge ${state.demo ? 'demo' : active() ? 'live' : ''}`;
  }
  if ($('#demo-button')) $('#demo-button').textContent = state.demo ? 'Leave demo' : 'Explore demo';
  if ($('#backend-dot')) $('#backend-dot').className = `status-dot ${active() ? 'online' : ''}`;
  if ($('#backend-label')) $('#backend-label').textContent = state.gateway ? 'Gateway connected' : 'Gateway unavailable';
  if ($('#footer-robot')) {
    $('#footer-robot').textContent = state.demo
      ? 'Connected · Demo'
      : active()
        ? `Connected · ${state.robot?.ip || state.robot?.id || 'Online'}`
        : 'Disconnected';
  }
  if ($('#footer-signal')) {
    const ms = state.latency;
    $('#footer-signal').textContent = !active()
      ? 'Signal: —'
      : Number.isFinite(ms)
        ? `Signal: ${ms <= 80 ? 'Strong' : ms <= 180 ? 'Good' : 'Weak'} (${ms} ms)`
        : 'Signal: Connected';
  }
  updateApiStatus();
  if ($('#sync-label')) $('#sync-label').textContent = state.syncedAt ? `${state.demo ? 'Demo updated' : 'Last received'} ${new Date(state.syncedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}` : 'Awaiting telemetry';
  $('#stop-button').disabled = !active();
  $('#stop-button').hidden = state.page === 'control';
}
// Mode 2 / Mode 4: size the marker layer to the visible picture (object-fit: contain letterbox).
// The page's CSP (default-src 'self') ignores style="…" attributes in rendered HTML, so the
// marker positions and colour swatches are copied into the CSSOM, which the CSP allows.
function applyMarkupStyles() {
  root.querySelectorAll('[data-ball-overlay] [style], [data-line-overlay] [style], .ball-swatch[style], .line-swatch[style]').forEach(el => { el.style.cssText = el.getAttribute('style'); });
}
function placeBallOverlay() {
  applyMarkupStyles();
  const layer = $('[data-ball-overlay], [data-line-overlay]'), view = layer?.closest('[data-camera-target]'); if (!layer || !view) return;
  const image = $('#camera-feed');
  const width = image?.naturalWidth || Number(layer.dataset.frameWidth) || 0, height = image?.naturalHeight || Number(layer.dataset.frameHeight) || 0;
  const box = contentBox(view.getBoundingClientRect(), width, height);
  Object.assign(layer.style, { left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px` });
}
window.addEventListener('resize', placeBallOverlay);
// Mode 2 typed coordinates: update Apply without a re-render (keeps focus in the field).
function syncBallApply() {
  const button = root.querySelector('[data-op="mode-target"]'); if (!button || state.robotMode !== 2) return;
  const blocker = applyBlocker(state);
  button.dataset.initialDisabled = String(!!blocker); button.disabled = !!blocker || state.busy;
  const hint = $('#ball-apply-hint'); if (hint) hint.textContent = blocker;
  const status = $('#ball-status'), point = state.ballSelection?.manual;
  if (status && state.ballSelection?.method === 'manual') status.textContent = point ? `Selected point: X ${point.x.toFixed(2)} · Y ${point.y.toFixed(2)} (typed). Nothing is sent until Apply.` : 'No ball selected yet.';
}
// Mode 4 threshold typed: update Apply line without a re-render.
function syncLineApply() {
  const button = root.querySelector('[data-op="line-apply"]'); if (!button || state.robotMode !== 4) return;
  const blocker = lineApplyBlocker(state);
  button.dataset.initialDisabled = String(!!blocker); button.disabled = !!blocker || state.busy;
  const hint = $('#line-apply-hint'); if (hint) hint.textContent = blocker;
}
// Replace only the page container. The header/footer remain in index.html.
function render() {
  recoveryMonitor.apply(state.recovery); // duplicate statuses are ignored inside
  // Status → Positions Servo Workspace writes go through API V2 only.
  if (state.page === 'status') { try { state.servoWorkspaceV2 = v2.status().mode === 'v2'; } catch { state.servoWorkspaceV2 = false; } }
  updateChrome(); root.innerHTML = renderers[state.page](state); syncButtons(); syncRecoveryPopup();
  syncRecoveryTimer();
  const feed = $('#camera-feed'); if (feed) feed.addEventListener('error', () => { state.cameraError = true; cameraChanged(); feed.remove(); toast('The camera stream is unavailable. Check that the robot camera opened successfully.', 'error'); if (state.page === 'control' || state.page === 'vision') render(); }, { once: true });
  placeBallOverlay(); feed?.addEventListener('load', placeBallOverlay, { once: true });
  updateHeldStatus();
  updateSensorDom();
  updateCalibrationLive();
  syncCalibrationTimer();
  servoPoller.sync();      // Status → Positions polling starts/stops with the page
  syncJoystickTimer();     // Gamepad tab: saved vs applied durations
  syncPoseReleasePoller(); // Pose Designer: live servo position readback while posing by hand in Release mode
  syncVisionLoops();       // Vision Studio: dry-run detection loop
  paintVisionCaptures();   // Vision Studio: paint captured thumbnails onto canvases (CSP-safe)
  loadPageData();          // board connection / servo count / joystick timing, once per connection
  // Try once per connection when Control is opened. A failed camera can be retried
  // with Start camera; it must never block the rest of the controls indefinitely.
  if (state.page === 'control' && active() && !state.preview && !state.busy && !state.cameraAttempted) {
    state.cameraAttempted = true;
    queueMicrotask(() => { if (state.page === 'control' && active()) perform('start-preview').catch(failure); });
  }
}
// The open tab of a page with tabs (Settings, Status, Actions & dance).
function currentTab(page) { return page === 'status' ? state.statusTab : page === 'actions' ? state.actionsTab : state.settingsTab; }
// Pick a page from views.mjs and update the browser URL.
// Show a page. For Settings, `tab` is 'general' or 'imu' (IMU Calibration);
// for Status it is 'positions', 'set-id' or 'servo-count'.
function navigate(id, push = true, tab = null) {
  const page = pages.find(p => p.id === id); if (!page) return;
  const entering = id !== state.page;
  if (entering) {
    releaseMovement();
    if (state.page==='control' && state.controlRunning) modeController.stop().catch(failure);
  }
  state.page = id;
  if (id === 'settings') state.settingsTab = settingsTabs.some(t => t.id === tab) ? tab : 'general';
  if (id === 'status') {
    state.statusTab = statusTabs.some(t => t.id === tab) ? tab : 'positions';
    if (['positions', 'joint-test'].includes(state.statusTab) && active() && !state.servoStatus.readAt) {
      servoPoller.refresh();
    }
  }
  if (id === 'actions') state.actionsTab = actionsTabs.some(t => t.id === tab) ? tab : 'library';
  const path = pathFor(id, currentTab(id));
  if (push && location.pathname !== path) history.pushState({}, '', path);
  render(); window.scrollTo({ top: 0, behavior: 'instant' });
  if (id === 'control' && entering && active()) { syncModeSession(); refreshCarryMode(); }
}
async function refreshCarryMode() {
  if (!active()) return;
  if (!state.demo && !hasCommand(state.catalog, 'GetCarryModeStatus', state.hardware)) return;
  const epoch = state.epoch;
  try {
    const res = await command('GetCarryModeStatus');
    if (epoch !== state.epoch) return;
    if (res && typeof res.enabled === 'boolean') {
      state.carryMode = res;
      if (state.page === 'control') updateSensorDom();
    }
  } catch { /* older firmware may not expose GetCarryModeStatus */ }
}
// Control page: read the robot's own mode lifecycle once (controls/mode-controller.mjs
// sync()). Read-only, at most one GET /mode-session per call; nothing with V1 or demo.
// Called when a robot is selected, when Control is opened and on Refresh controller status.
function syncModeSession() {
  modeController.sync().then(changed => { if (changed && state.page === 'control' && !state.busy) render(); }).catch(() => {});
}
function updateSensorDom() {
  const axes = imuAxes(state.imu);
  $$('[data-accel]').forEach(el => { el.textContent = format(axes.accel[Number(el.dataset.accel)], 3); });
  $$('[data-gyro]').forEach(el => { el.textContent = format(axes.gyro[Number(el.dataset.gyro)], 3); });
  $$('[data-spark]').forEach(el => {
    const values = state.history[Number(el.dataset.spark)];
    if (values.length < 2) return;
    const min = Math.min(...values) - .005, max = Math.max(...values) + .005;
    const points = values.map((n, i) => `${i * 180 / Math.max(1, values.length - 1)},${27 - (n - min) / (max - min) * 24}`);
    el.innerHTML = `<path d="M${points.join(' L')}"/>`;
  });
  if ($('#actual-position')) $('#actual-position').innerHTML = `${format(state.positions[state.selectedServo - 1], 0)}<small>ticks</small>`;
  const pd = state.poseDesigner;
  const isJointTest = state.page === 'status' && state.statusTab === 'joint-test';
  const jogAllowed = isJointTest
    ? !!state.jointTest?.jogMode && !state.busy && active() && (state.demo || hasCommand(state.catalog, 'SetBusServoPulse', state.hardware))
    : !!pd?.jogMode && !state.busy && !pd?.activity && !pd?.running && !state.demo && active() && hasCommand(state.catalog, 'SetBusServoPulse', state.hardware);
  const isEditingPoseFrame = poseDesignerOpen() && pd?.editingFrame !== null && !!pd?.editingDraft;
  $$('[data-pose-measured]').forEach(el => {
    const id = Number(el.dataset.poseMeasured);
    const live = isEditingPoseFrame ? pd.editingDraft[id] : state.positions[id - 1];
    if (!Number.isFinite(live)) return;
    const rowJogAllowed = jogAllowed && (isJointTest || pd?.jointTab === 'move' || (pd?.selected || []).includes(id));
    const rounded = Math.round(live);
    if (el.tagName === 'INPUT') {
      if (document.activeElement !== el) el.value = String(rounded);
      el.disabled = !rowJogAllowed;
    } else {
      el.textContent = String(rounded);
    }
    const min = Number(el.dataset.min), max = Number(el.dataset.max);
    const hasBounds = Number.isFinite(min) && Number.isFinite(max);
    const out = hasBounds && (live < min || live > max);
    const pct = hasBounds ? Math.max(0, Math.min(1, (live - min) / Math.max(1, max - min))) : 0.5;
    const near = hasBounds && !out && (pct <= 0.1 || pct >= 0.9);
    el.classList.toggle('out-of-range', out);
    el.classList.toggle('near-limit', near);
    const bar = root.querySelector(`[data-pose-bar="${id}"]`);
    if (bar) {
      bar.classList.remove('empty');
      bar.classList.toggle('out-of-range', out);
      bar.classList.toggle('near-limit', near);
      const fill = bar.querySelector(`[data-pose-bar-fill="${id}"]`);
      const dot = bar.querySelector(`[data-pose-bar-dot="${id}"]`);
      if (fill) fill.setAttribute('width', (pct * 112).toFixed(1));
      if (dot) dot.setAttribute('cx', (4 + pct * 112).toFixed(1));
    }
    const row = el.closest('[data-pose-joint-row]');
    if (row) row.classList.toggle('invalid', out);
    const dec = root.querySelector(`[data-pose-step-dec="${id}"]`);
    const inc = root.querySelector(`[data-pose-step-inc="${id}"]`);
    if (dec) { const off = !rowJogAllowed || out || rounded <= min; dec.dataset.initialDisabled = String(off); dec.disabled = off; }
    if (inc) { const off = !rowJogAllowed || out || rounded >= max; inc.dataset.initialDisabled = String(off); inc.disabled = off; }
    const slider = root.querySelector(`[data-joint-move-slider="${id}"]`);
    if (slider) {
      slider.disabled = !rowJogAllowed || out;
      if (document.activeElement !== slider) slider.value = String(Math.max(min, Math.min(max, rounded)));
    }
  });
  $$('[data-pose-dot-id]').forEach(dot => {
    dot.classList.remove('jog-active');
  });
  const recovery = $('#control-recovery-status');
  if (recovery) recovery.textContent = state.recovery ? state.recovery.enabled ? 'Enabled' : 'Off' : 'Unavailable';
  const autoStand = $('#auto-standup');
  if (autoStand && !state.busy && document.activeElement !== autoStand) autoStand.checked = !!state.recovery?.enabled;
  const modeAuto = $('[data-op="confirm-auto"]');
  if (modeAuto) { modeAuto.setAttribute('aria-checked', String(!!state.recovery?.enabled)); modeAuto.disabled = !active() || state.busy || !state.recovery; }
  if ($('#mode-auto-state')) $('#mode-auto-state').textContent = state.recovery ? state.recovery.enabled?'On':'Off' : 'Unavailable';
  const modeCarry = $('[data-op="toggle-carry-mode"]');
  const carrySupported = state.demo || hasCommand(state.catalog, 'SetCarryMode', state.hardware);
  const carryOn = !!state.carryMode?.enabled;
  if (modeCarry) { modeCarry.setAttribute('aria-checked', String(carryOn)); modeCarry.disabled = !active() || state.busy || !carrySupported; }
  if ($('#mode-carry-state')) $('#mode-carry-state').textContent = !carrySupported ? 'Unavailable' : carryOn ? 'On' : 'Off';
  const carryPill = $('#m1-carry-pill');
  if (carryPill) { carryPill.textContent = carryOn ? 'Carry ON' : 'Carry OFF'; carryPill.classList.toggle('on', carryOn); }
  // Overview circular Balance & Orientation gauge live update
  const angles = state.imuAngles;
  if (angles && $('#ov-gauge-reticle')) {
    const roll = Number.isFinite(angles.roll) ? angles.roll : 0;
    const pitch = Number.isFinite(angles.pitch) ? angles.pitch : 0;
    const yaw = Number.isFinite(angles.yaw) ? angles.yaw : 0;
    const clamp = (v, lim) => Math.max(-lim, Math.min(lim, v));
    const cx = (80 + clamp((roll / 30) * 42, 42)).toFixed(1);
    const cy = (80 + clamp((pitch / 30) * 42, 42)).toFixed(1);
    const reticle = $('#ov-gauge-reticle');
    reticle.setAttribute('transform', `translate(${cx} ${cy})`);
    reticle.classList.toggle('tilted', Math.abs(roll) > 10 || Math.abs(pitch) > 10);
    if ($('#ov-roll')) $('#ov-roll').textContent = `${roll.toFixed(1)}°`;
    if ($('#ov-pitch')) $('#ov-pitch').textContent = `${pitch.toFixed(1)}°`;
    if ($('#ov-yaw')) $('#ov-yaw').textContent = `${yaw.toFixed(1)}°`;
  }
}
function $$(selector) { return [...document.querySelectorAll(selector)]; }

async function telemetry({ rerender = false, includeServos = false } = {}) {
  // While the body moves (held key, button action or Gamepad control), joint reads would
  // share the servo bus with the gait; the fall-recovery status has its own poll (recoveryTick).
  if (!active() || state.polling) return;
  if (busQuiet()) {
    if (state.page === 'control' && gamepadRunning()) refreshCarryMode();
    return;
  }
  state.polling = true; const epoch = state.epoch; const started = performance.now();
  const methods = ['GetBusServosPulse', 'GetIMUData', 'GetAutoStandUpStatus', 'GetCarryModeStatus'];
  const work = (async () => {
  try {
    // Never poll servo positions continuously on the background timer — only read them when
    // explicitly requested, on connect/stop, or once on Overview if no snapshot has loaded yet.
    const needOverviewServos = state.page === 'overview' && (!Array.isArray(state.positions) || state.positions.filter(Number.isFinite).length === 0);
    const shouldReadServos = includeServos || needOverviewServos;
    const skip = m => (m === 'GetBusServosPulse' && (!shouldReadServos || (poseDesignerOpen() && (state.busy || !!state.poseDesigner?.activity))))
      || (m === 'GetCarryModeStatus' && state.page !== 'control');
    const results = await Promise.allSettled(methods.map(m => skip(m) ? Promise.resolve(null) : hasCommand(state.catalog, m, state.hardware)
      ? (m === 'GetAutoStandUpStatus' ? recoveryCommand(m) : command(m, m === 'GetBusServosPulse' ? ['angularReadback'] : []))
      : Promise.reject(new Error('Unsupported'))));
    if (epoch !== state.epoch) return;
    const hadPositions = state.positions.length > 0, hadImu = !!state.imu;
    if (skip('GetBusServosPulse')) { /* keep the last overview positions */ }
    else if (results[0].status === 'fulfilled') { state.positions = readArray(results[0].value).map(v => typeof v === 'number' && Number.isFinite(v) ? v : null); state.positionsAt = Date.now(); state.syncedAt = state.positionsAt; }
    else state.positions = [];
    if (results[1].status === 'fulfilled') {
      state.imu = results[1].value;
      const axes = imuAxes(state.imu);
      axes.accel.forEach((value, i) => { if (Number.isFinite(value) && state.history[i]) { state.history[i].push(value); state.history[i] = state.history[i].slice(-36); } });
      const [ax, ay, az] = axes.accel;
      const gz = axes.gyro[2];
      if ([ax, ay, az].every(Number.isFinite)) {
        const roll = Math.atan2(ay, az) * 180 / Math.PI;
        const pitch = Math.atan2(-ax, Math.hypot(ay, az)) * 180 / Math.PI;
        const nowMs = Date.now();
        if (Number.isFinite(gz)) {
          if (state.imuYawAt !== null) {
            const dt = Math.min(5, Math.max(0, (nowMs - state.imuYawAt) / 1000));
            if (Math.abs(gz) > 0.05) state.imuYaw = ((state.imuYaw + gz * dt + 180) % 360 + 360) % 360 - 180;
          }
          state.imuYawAt = nowMs;
        }
        const yaw = Number.isFinite(gz) ? state.imuYaw : 0;
        state.imuAngles = { roll, pitch, yaw };
        state.imuAnglesHistory = {
          roll: [...state.imuAnglesHistory.roll, roll].slice(-30),
          pitch: [...state.imuAnglesHistory.pitch, pitch].slice(-30),
          yaw: [...state.imuAnglesHistory.yaw, yaw].slice(-30)
        };
      }
      state.syncedAt = Date.now();
    } else { state.imu = null; state.imuAngles = null; }
    state.recovery = results[2].status === 'fulfilled' ? results[2].value : null;
    if (!skip('GetCarryModeStatus') && results[3]?.status === 'fulfilled' && results[3].value && typeof results[3].value.enabled === 'boolean') {
      state.carryMode = results[3].value;
    }
    if (recoveryMonitor.apply(state.recovery)) rerender = true;
    state.latency = results.some(r => r.status === 'fulfilled') ? state.demo ? 18 : Math.round(performance.now() - started) : null;
    if (Number.isFinite(state.latency)) state.latencyHistory = [...state.latencyHistory, state.latency].slice(-30);
    const poseLiveOnly = poseDesignerOpen();
    if (rerender || (!poseLiveOnly && (hadPositions !== (state.positions.length > 0) || hadImu !== !!state.imu)) || (state.page === 'overview' && !root.contains(document.activeElement))) render();
    else { updateChrome(); updateSensorDom(); }
  } finally { state.polling = false; if (telemetryInFlight === work) telemetryInFlight = null; }
  })();
  telemetryInFlight = work;
  return work;
}
async function runWrite(label, task, { stop = false, message = 'Command accepted.' } = {}) {
  if (!active()) { toast('Connect a robot or explore demo mode first.'); return; }
  if (heldMovement.active && !stop) { toast('Release the movement key before another command.'); return; }
  if (state.busy && !stop) { toast('Another request is in progress.'); return; }
  const revision = ++state.revision, epoch = state.epoch; state.busy = true; syncButtons();
  const guard = () => { if (revision !== state.revision || epoch !== state.epoch) throw new Error('The pending operation was cancelled.'); };
  try {
    await task(guard); guard(); log(label); toast(`${state.demo ? 'Demo · ' : ''}${typeof message === 'function' ? message() : message}`);
  } catch (error) {
    // A newer Stop / mode switch replaced this request. That is what the user asked
    // for, so record it quietly instead of showing an error.
    const replaced = revision !== state.revision || epoch !== state.epoch || error.code === 'COMMAND_CANCELLED';
    if (replaced) log(label, 'Cancelled by a newer request');
    else { log(label, error.code || 'Request failed', true); failure(error); }
  }
  finally { if (revision === state.revision) { state.busy = false; render(); } }
}
// Settings → API V2 session (contracts/phase3-browser-sessions.md). Dark by default:
// nothing is sent until the user opens the controls (a non-secret preference
// remembers that choice). Signing in switches the V2 host to session mode;
// signing out or closing the controls returns it to V1.
const apiSession = createSessionController({
  host: v2Host,
  preference: createSessionPreference(),
  onChange: view => {
    const was = state.apiSession?.phase;
    state.apiSession = view;
    // Status → Positions shows the same session panel while the Servo Workspace needs
    // API V2; render() there re-reads v2.status() so signing in enables its writes.
    if ((state.page === 'settings' && state.settingsTab === 'general') || (state.page === 'status' && ['positions', 'joint-test'].includes(state.statusTab))) render();
    if (view.phase === 'signed_in' && was !== 'signed_in') registry().catch(() => {}); // robot list over V2
  }
});
state.apiSession = apiSession.view();
// Robot list (registry), the selected robot's presence (selector/Overview), the
// Status → Positions servo read, Settings → Board connection, the Status → Set ID
// write, Settings → Camera config (not the preview or live status), the Pose Designer
// saved actions list and Save / Save as, Control mode Start and the stop before a
// mode switch (plus the read-only Control mode-session sync), and the global Stop may use API V2; nothing
// else does (the Set ID Get Status/diagnostic, servo count, camera preview, Pose
// Designer open/rename/delete/play/preview/torque/stops and every other write stay V1).
const v2 = createV2Bridge({
  host: v2Host,
  v1ListRobots: async () => (await requestApi('/api/robots')).robots || [],
  onChange: status => { updateApiStatus(); apiSession.noteBridgeStatus(status); queueV2Presence(); }
});
// Phase 4 step 1: V2 snapshot / WebSocket presence of the selected robot updates the
// robot, its row in the robot list and the Overview at once (not only on the 10 s
// registry read). Bursts of bridge changes are coalesced into one microtask, and the
// page re-renders only when presence really changed. Mode, ownership and hardware are
// never taken from V2. With V1 (default) or a fallback selectedRobot() is null and
// nothing changes here.
let v2PresenceQueued = false;
function queueV2Presence() {
  if (v2PresenceQueued) return;
  v2PresenceQueued = true;
  queueMicrotask(() => { v2PresenceQueued = false; applyV2Presence(); });
}
function applyV2Presence() {
  const update = selectedRobotUpdate(state, v2.selectedRobot());
  if (!update) return;
  state.v2Capabilities = update.capabilities;
  if (!update.presenceChanged) return;
  const previous = state.robot.status;
  state.robot = update.robot; state.robots = update.robots;
  if ($('#connection-dialog').open) renderRobotList();
  if (previous === 'online' && state.robot.status !== 'online') robotWentAway();
  if (update.statusChanged || (state.page === 'overview' && !root.contains(document.activeElement))) render();
  else updateChrome();
}
function updateApiStatus() {
  const element = $('#api-status'); if (!element) return;
  const view = apiStatusView(v2.status());
  element.hidden = view.hidden; element.textContent = view.text; element.dataset.tone = view.tone;
}
// One user action = one Stop: V2 hold when eligible (controls/global-stop.mjs), else the V1 requests below.
const globalStop = createGlobalStop({ v2, v1Stop: v1StopAction, afterV2Stop: () => { stopHeartbeat(); state.modeOwned = false; } });
async function stopAction() {
  if (state.page==='control') return modeController.stop();
  const manualToken = activeActionToken || heldMovement.token;
  releaseMovement();
  let stopped = null;
  await runWrite('Stop action', async () => { stopped = await globalStop({ state, v1Args: manualToken }); }, {
    stop: true,
    message: () => stopped?.route === 'v2' ? 'Stop accepted by API V2 (hold). Its confirmation is shown in the sidebar.' : 'Stop requests accepted. The latest servo target may still be finishing.'
  });
  telemetry({ rerender: true, includeServos: true }).catch(() => {});
}
// The unchanged V1 global Stop (default, and whenever V2 is not used for this press).
async function v1StopAction(manualToken) {
  if (manualToken && !state.demo) {
    await requestApi(`/api/robots/${encodeURIComponent(state.robot.id)}/manual-movement`, {
      method: 'POST', timeout: 140000, body: JSON.stringify({ action: 'stop', token: manualToken })
    });
    return;
  }
  const methods = [['StopActionGroup', ['stopActionGroup']], ['StopBusServo', ['stopAction']]];
  if (state.modeOwned) methods.push(['StopFunc', []]);
  // A Pose Designer preview / Play once requested from this tab.
  if (state.poseDesigner?.running && !state.demo && hasCommand(state.catalog, 'StopUserAction', state.hardware)) methods.push(['StopUserAction', []]);
  const results = await Promise.allSettled(methods.map(([method, params]) => command(method, params)));
  stopHeartbeat(); state.modeOwned = false;
  const failed = results.filter(r => r.status === 'rejected');
  if (failed.length) throw new Error(`${failed.length} stop request(s) could not be confirmed. Check the robot.`);
}
// ---- Movement buttons: one action at the Walking speed of that direction ----
// The gateway calls RunActionWithSpeed with the same factor a held key would use and
// waits until GetPCMovementStatus reports active:false. The robot stands by itself afterwards.
async function stepAction(direction) {
  if (!manualPC(state) || !directionLabels[direction]) return;
  return runWrite(`${directionLabels[direction]} (one action)`, async () => {
    const token = crypto.randomUUID();
    activeActionToken = token; // lets the pad's ■ stop this action
    try {
      if (state.demo) { // simulated, no robot request
        const timing = keyboardTimingFor(await state.demoClient.command('GetJoystickMovementTiming'), direction);
        if (!timing) throw new Error('Walking speed is not available for this direction. Nothing was started.');
        await new Promise(resolve => setTimeout(resolve, 600));
        state.lastAction = `${directionLabels[direction]} ×${timing.factor.toFixed(2)} (demo)`;
        return;
      }
      const result = await requestApi(`/api/robots/${encodeURIComponent(state.robot.id)}/manual-movement`, {
        method: 'POST', timeout: 140000, body: JSON.stringify({ action: 'step', token, direction })
      });
      state.lastAction = `${result.action} ×${result.multiplier}${result.stopped ? ' (stopped)' : ''}`;
    } finally { if (activeActionToken === token) activeActionToken = null; }
  }, { message: 'Action finished; the robot stood up.' });
}

// ---- Settings → Board connection: board + transport are one robot setting ----
function saveBoard() {
  const selected = boardDraft(state), profile = boardProfile(state), transport = boardTransport(state);
  if (!profile || !transport) { toast('Choose a controller board and connection.'); return; }
  if (profile.driver_available === false) { toast('This board driver is not available yet.'); return; }
  const label = `${profile.name} · ${transport.label}`;
  openEditor('Save board connection?', `<p>Save <strong>${esc(label)}</strong> for the next robot-program start.</p><p>Port, baud rate and protocol are supplied by this board driver. The running program keeps its current connection until Restart program.</p><div class="dialog-footer"><button class="button" type="button" data-close-dialog>Cancel</button><button class="button primary" type="submit">Save board &amp; connection</button></div>`,
    async () => {
      $('#editor-dialog').close();
      await runWrite('Save board connection', async () => {
        // Phase 4 step 3: one write per confirmation. V2 PUT (If-Match = the ETag of
        // the read on screen) only when that read came from V2; otherwise the
        // unchanged V1 SetBoardCommunication. No V1 write after a V2 PUT was sent.
        const board = state.board, robotId = state.robot?.id;
        let saved;
        try {
          if (state.demo) {
            const active = board.data?.active || { board: selected.board, transport: selected.transport };
            saved = { data: { ...board.data, active, configured: { board: selected.board, transport: selected.transport, ...transport }, restart_required: active.board !== selected.board || (active.transport || active.channel) !== selected.transport }, source: 'demo', etag: null };
          } else if (hasCommand(state.catalog, 'SetServoBoardConfig', state.hardware)) {
            saved = { data: await command('SetServoBoardConfig', [{ board: selected.board, transport: selected.transport }]), source: 'board-config', etag: null };
          } else {
            if (selected.board !== 'hiwonder-bus-servo-controller') throw new Error('The connected Pi only supports the legacy Hiwonder controller API. Update the Pi service before selecting another board.');
            saved = await v2.saveBoard({ robotId, channel: selected.transport, source: board.source,
              etag: board.robotId === robotId ? board.etag : null, v1Write: value => command('SetBoardCommunication', [value]) });
          }
        } catch (error) {
          // Stale (412, certainly not saved) or unconfirmed: what is shown may no longer
          // be the saved choice, so drop it; Refresh reads it again.
          if (['V2_BOARD_STALE', 'V2_BOARD_OUTCOME_UNKNOWN', 'V2_BOARD_REFRESH'].includes(error.code)) {
            state.board = { ...state.board, data: null, source: null, etag: null, robotId: null, draft: null, error: error.details.reason };
          }
          throw error;
        }
        const data = saved.data;
        if (!data?.active || !data?.configured) throw new Error('The robot did not confirm the saved connection. Press Refresh.');
        state.board = { ...state.board, data, source: saved.source, etag: saved.etag, robotId, error: '', draft: null, test: null };
        servoSetup.invalidate('The board connection setting changed. Press Get Status again.');
      }, { message: 'Board connection saved. Restart the robot program to use it.' });
    });
}

async function testBoard() {
  const selected = boardDraft(state), profile = boardProfile(state), transport = boardTransport(state);
  if (!profile || !transport || profile.driver_available === false) return;
  state.board = { ...state.board, testing: true, test: null }; render();
  try {
    let result;
    if (state.demo) result = { ok: true, board: selected.board, transport: selected.transport, device_present: true, driver_available: true, connection_verified: true, message: 'Demo connection verified.' };
    else if (hasCommand(state.catalog, 'TestServoBoardConnection', state.hardware)) result = await command('TestServoBoardConnection', [selected.board, selected.transport]);
    else {
      const current = state.board.data?.active;
      const same = selected.board === 'hiwonder-bus-servo-controller' && (current?.transport || current?.channel) === selected.transport;
      result = { ok: same && current?.device_present !== false, board: selected.board, transport: selected.transport, device_present: current?.device_present ?? null, driver_available: same, connection_verified: current?.connection_verified === true, message: same ? 'Legacy API can only report the active device; it cannot safely probe another board.' : 'Update the Pi service to test this board and connection.' };
    }
    state.board = { ...state.board, test: result };
  } catch (error) { state.board = { ...state.board, test: { ok: false, message: error.details?.reason || error.message } }; }
  finally { state.board.testing = false; render(); }
}

// ---- Shared walking speed: save one action's duration for gamepad and keyboard ----
// Saved with SetJoystickActionDuration (applies to the NEXT held movement). The keyboard
// reads the same saved value at its next key press (the gateway converts it to the
// robot's keyboard timing factor), so there is nothing extra to save for it.
async function saveActionDuration(action) {
  const input = document.querySelector(`[data-action-duration="${CSS.escape(action || '')}"]`);
  const value = input?.value.trim() === '' ? NaN : Number(input?.value);
  const row = joystickRows(state.joystickTiming.data).find(item => item.action === action);
  if (!row) { toast('Read the durations from the robot first.'); return; }
  const error = checkDuration(value, { min: row.min, max: row.max });
  if (error) { state.joystickTiming.error = error; render(); return; }
  state.joystickTiming.saving = true;
  try {
    const keyboard = keyboardSupported(state);
    await runWrite(`Walking speed: ${row.label}`, async () => {
      const data = state.demo
        ? await state.demoClient.command('SetJoystickActionDuration', [action, value]).catch(failed => { throw demoRefusal(failed); })
        : await command('SetJoystickActionDuration', [action, value]);
      if (!data?.actions?.[action]) throw new Error('The robot did not return the saved durations. Press Refresh from robot.');
      const drafts = { ...state.joystickTiming.drafts }; delete drafts[action];
      state.joystickTiming = { ...state.joystickTiming, data, drafts, error: '' };
    }, { message: `${row.label}: ${value} s saved for the ${keyboard ? 'keyboard and gamepad' : 'gamepad'}. It applies when the next held movement starts.` });
  } finally { state.joystickTiming.saving = false; }
}


// Center head (button or Home key). Allowed while walking: the Pi keeps head
// servos available during PC movement. Not routed through runWrite for that reason.
async function centerHeadNow() {
  if (!manualPC(state) || !active() || state.busy) return;
  try { await centerHead(); log('Center head'); } catch (error) { failure(error); }
}
// Movement-pad ■: stops only the body movement (held key or one-click action) and
// lets the gateway request stand_slow. The selected mode keeps running.
async function stopMovement() {
  const clickToken = activeActionToken;
  const hadHeld = !!heldMovement.token;
  releaseMovement(); // a held-key session sends its own stop request
  const message = 'Movement stopped; stand_slow requested.';
  if (state.demo) { toast(`Demo · ${message}`); return; }
  if (clickToken) {
    return runWrite('Stop movement', () => requestApi(`/api/robots/${encodeURIComponent(state.robot.id)}/manual-movement`, {
      method: 'POST', timeout: 140000, body: JSON.stringify({ action: 'stop', token: clickToken })
    }), { stop: true, message });
  }
  if (!hadHeld && useContinuousIK()) {
    return runWrite('Stop movement', () => requestApi(`/api/robots/${encodeURIComponent(state.robot.id)}/manual-movement`, {
      method: 'POST', timeout: 20000, body: JSON.stringify({ action: 'ik-stop', token: crypto.randomUUID() })
    }), { stop: true, message });
  }
}
// ---- Data a page needs once per connection (read-only requests) ----
// Settings → Board connection, Status → Servo count and the Gamepad duration table.
async function loadBoard() {
  const epoch = state.epoch;
  state.board = { ...state.board, epoch, loading: true };
  try {
    // Phase 4 step 3: V2 GET in mode 'v2' (one V1 fallback read), else V1. The
    // source and ETag are kept beside the displayed data for the next save.
    const robotId = state.robot?.id;
    let read;
    if (!state.demo && hasCommand(state.catalog, 'GetServoBoardConfig', state.hardware)) read = { data: await command('GetServoBoardConfig'), source: 'board-config', etag: null };
    else {
      read = state.demo ? { data: await command('GetBoardCommunication'), source: 'legacy', etag: null }
        : await v2.readBoard({ robotId, v1Read: () => command('GetBoardCommunication') });
      const legacy = read.data;
      read = { ...read, source: 'legacy', data: { ...legacy,
        active: { ...legacy.active, board: 'hiwonder-bus-servo-controller', transport: legacy.active?.channel },
        configured: { ...legacy.configured, board: 'hiwonder-bus-servo-controller', transport: legacy.configured?.channel },
        capabilities: { boards: boardCatalog(null) } } };
    }
    if (epoch !== state.epoch) return;
    const data = read.data;
    if (!data?.active || !data?.configured) throw new Error('The robot returned an invalid board connection status.');
    state.board = { ...state.board, data, source: read.source, etag: read.etag, robotId, error: '', draft: null, test: null };
  } catch (error) {
    if (epoch === state.epoch) state.board = { ...state.board, data: null, source: null, etag: null, robotId: null, error: `Board connection could not be read: ${error.details?.reason || error.message}` };
  } finally { if (epoch === state.epoch) state.board.loading = false; }
}
async function loadServoCount() {
  const epoch = state.epoch;
  state.servoCountEpoch = epoch;
  const result = await command('GetServoCount');
  if (epoch !== state.epoch) return;
  const count = result?.servo_count;
  if (!Number.isInteger(count) || count < 1 || count > 253) throw new Error('The robot returned an invalid servo count.');
  state.servoCount = count;
}
async function loadGamepadCustomActions({ force = false } = {}) {
  if (!active()) return;
  if (!state.demo && !hasCommand(state.catalog, 'GetJoystickCustomActions', state.hardware)) return;
  if (state.gamepadBindsLoading) return;
  const epoch = state.epoch;
  if (!force && state.gamepadBindsEpoch === epoch) return;
  state.gamepadBindsLoading = true;
  state.gamepadBindsEpoch = epoch;
  try {
    const res = await command('GetJoystickCustomActions', []);
    if (epoch !== state.epoch) return;
    if (res && typeof res.bindings === 'object') {
      state.gamepadBinds = mergePiGamepadBindings(state.gamepadBinds, res);
      saveGamepadBinds(state.gamepadBinds);
      if (state.page === 'control' && state.controlMethod === 'gamepad' && !state.busy) render();
    }
  } catch {
    // Older robots without GetJoystickCustomActions keep local bindings silently.
  } finally {
    state.gamepadBindsLoading = false;
  }
}

async function loadJoystickTiming() {
  const epoch = state.epoch, view = state.joystickTiming;
  if (view.loading) return;
  view.loading = true; view.epoch = epoch;
  try {
    const data = await command('GetJoystickMovementTiming');
    if (epoch !== state.epoch) return;
    if (!data || typeof data.actions !== 'object') throw new Error('The robot returned invalid joystick timing.');
    state.joystickTiming = { ...state.joystickTiming, data, error: '' };
  } catch (error) {
    if (epoch === state.epoch) state.joystickTiming = { ...state.joystickTiming, error: `Durations could not be read: ${error.details?.reason || error.message}` };
  } finally { state.joystickTiming.loading = false; }
}
// ---- Settings → Camera: read saved config + live status (read-only) ----
const cameraReadable = () => state.demo || (hasCommand(state.catalog, 'GetCameraConfig', state.hardware) && hasCommand(state.catalog, 'GetCameraStatus', state.hardware));
async function loadCamera() {
  const epoch = state.epoch;
  state.camera.loading = true; state.camera.epoch = epoch;
  try {
    // Phase 4 step 5: the saved config may come from V2 GET /camera/config (one V1
    // fallback read); its source and ETag are kept for the next save. The live
    // status (preview, open camera, running function) is always the V1 read.
    const robotId = state.robot?.id;
    const read = await readCamera(command, state.demo ? {} : {
      readConfig: () => v2.readCameraConfig({ robotId, v1Read: async () => cameraFromReply(await command('GetCameraConfig')) })
    });
    if (epoch !== state.epoch) return;
    const where = read.config ? { source: read.source, etag: read.etag, robotId } : {};
    state.camera = { ...state.camera, ...where, config: read.config ?? state.camera.config, status: read.status ?? state.camera.status,
      error: read.error ? `The camera could not be read: ${read.error}` : '' };
    // This tab's preview flag is stale when the robot reports no preview at all.
    if (previewIsStale(state.preview, read.status)) { state.preview = false; state.streamUrl = null; }
  } finally { state.camera.loading = false; }
}
// Save the camera form. Blocked (with the reason shown) while a preview or mode holds
// the camera; Settings never stops a mode itself. A lost answer is checked by reading
// the saved config back; the save is never sent twice.
function saveCameraSettings() {
  for (const input of root.querySelectorAll('#camera-config-form [data-camera-field]')) state.camera = updateDraft(state.camera, input.dataset.cameraField, input.value);
  const values = formValues(state);
  const problem = saveBlocker(state) || checkValues(values);
  if (problem) { state.camera = { ...state.camera, note: { text: problem, tone: 'error' } }; render(); toast(problem); return; }
  const settings = settingsToSend(values);
  return runWrite('Camera settings', async guard => {
    // Phase 4 step 5: one write per submit. V2 PUT (If-Match = the ETag of the read
    // on screen) only when that read came from V2; otherwise the unchanged V1 save
    // + readback. No V1 write ever follows a V2 PUT that may have been sent.
    const camera = state.camera, robotId = state.robot?.id;
    let result;
    try {
      result = state.demo ? await saveCamera(command, settings)
        : await v2.saveCameraConfig({
          robotId, settings, source: camera.source,
          etag: camera.robotId === robotId ? camera.etag : null,
          v1Save: () => saveCamera(command, settings)
        });
    }
    catch (error) {
      if (error.config) state.camera = { ...state.camera, config: error.config };
      // Stale (412) or unconfirmed: the ETag no longer describes what is saved. Keep
      // the V2 source (so a V1 write never follows) and read again on the next render.
      if (['V2_CAMERA_STALE', 'V2_CAMERA_OUTCOME_UNKNOWN', 'V2_CAMERA_REFRESH'].includes(error.code)) {
        state.camera = { ...state.camera, etag: null, epoch: null };
      }
      state.camera = { ...state.camera, note: { text: error.message, tone: 'error' } };
      throw error;
    }
    guard();
    const config = result.config || { ...(state.camera.config || {}), ...settings };
    if (result.source === 'v2') state.camera = { ...state.camera, source: 'v2', etag: result.etag, robotId };
    state.camera = { ...state.camera, config, draft: null, note: { tone: 'ok', text: result.recovered
      ? `The answer was lost, but the robot's saved settings match (${describeCamera(config)}). Nothing was resent.`
      : result.unverified ? `The robot accepted ${describeCamera(settings)}, but the saved settings could not be read back. Press Refresh to confirm.`
      : `Saved ${describeCamera(config)}. It is used the next time the camera opens.` } };
    if (state.hardware?.hardware) state.hardware = { ...state.hardware, hardware: { ...state.hardware.hardware, camera: config } };
    // The Control page may open the camera once more, now with the new source.
    state.cameraAttempted = false; state.cameraError = false;
    // Status is informational; failures are ignored. Only the status is re-read here.
    try { const status = await command('GetCameraStatus'); if (status && typeof status === 'object') state.camera.status = status; } catch {}
  }, { message: 'Camera settings saved.' });
}
// Close the camera preview from Settings (this tab's, or one the robot still reports).
function closeCameraPreview() {
  return runWrite('Close camera preview', async guard => {
    const { keptOpen, status } = await closePreview(command); guard();
    state.preview = false; state.streamUrl = null;
    state.camera = { ...state.camera, status: status ?? null, note: keptOpen
      ? { tone: 'error', text: 'This page closed its preview, but the robot keeps the camera open for another owner (for example a running vision mode). Stop that first, then press Refresh.' }
      : { tone: 'ok', text: status ? 'Camera preview closed. You can save the camera settings now.' : 'Close request accepted, but the camera status could not be read. Press Refresh before saving.' } };
  }, { message: 'Close camera preview request accepted.' });
}

// ---- Vision Studio: LAB calibration, eyedropper, countdown snapshot, preview, head & camera config ----
let visionDetectTimer = null, visionDetectBusy = false;

function drawDemoVisionCanvas(canvas) {
  const ctx = canvas.getContext('2d');
  const w = canvas.width, h = canvas.height;
  ctx.fillStyle = '#0f172a'; ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = 'rgba(148,163,184,0.16)'; ctx.lineWidth = 1;
  for (let x = 0; x < w; x += 40) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke(); }
  for (let y = 0; y < h; y += 40) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke(); }
  const circles = [
    { x: w * 0.28, y: h * 0.52, r: 54, fill: '#ef4444' },
    { x: w * 0.52, y: h * 0.44, r: 48, fill: '#22c55e' },
    { x: w * 0.74, y: h * 0.56, r: 52, fill: '#3b82f6' }
  ];
  for (const c of circles) { ctx.beginPath(); ctx.arc(c.x, c.y, c.r, 0, Math.PI * 2); ctx.fillStyle = c.fill; ctx.fill(); }
}

async function fetchVisionFrame() {
  if (state.demo) {
    const off = document.createElement('canvas'); off.width = 640; off.height = 480;
    drawDemoVisionCanvas(off);
    const blob = await new Promise(resolve => off.toBlob(resolve, 'image/jpeg', 0.9));
    return { source: off, width: 640, height: 480, blob, close: () => {} };
  }
  const res = await fetch(`/api/robots/${encodeURIComponent(state.robot.id)}/snapshot`, { cache: 'no-store', signal: AbortSignal.timeout(4000) });
  if (!res.ok) throw new Error(`Snapshot failed (${res.status}). Is the camera preview open?`);
  const blob = await res.blob();
  const bitmap = await createImageBitmap(blob);
  return { source: bitmap, width: bitmap.width, height: bitmap.height, blob, close: () => bitmap.close?.() };
}

async function loadVisionLab() {
  const v = state.visionStudio, epoch = state.epoch;
  if (v.labLoading) return;
  v.labLoading = true; v.labEpoch = epoch;
  try {
    const raw = await command('GetLABValue');
    if (epoch !== state.epoch) return;
    const data = raw?.color_range || raw;
    state.labValues = Object.fromEntries(Object.entries(data || {}).filter(([, value]) =>
      Array.isArray(value?.min) && value.min.length === 3 && Array.isArray(value?.max) && value.max.length === 3));
    if (!state.labValues[state.labColor]) state.labColor = Object.keys(state.labValues)[0] || 'red';
  } finally { v.labLoading = false; }
}

async function visionDetectStep() {
  const v = state.visionStudio;
  if (visionDetectBusy || document.hidden || state.page !== 'vision' || !state.preview || !v.detectOverlay) return;
  visionDetectBusy = true;
  try {
    if (state.demo) {
      const centers = { red: { x: 0.28, y: 0.52 }, green: { x: 0.52, y: 0.44 }, blue: { x: 0.74, y: 0.56 } };
      const c = centers[v.detectColor] || centers.red;
      v.detection = { found: true, color: v.detectColor, center: c, bounds: { x: c.x - 0.08, y: c.y - 0.1, w: 0.16, h: 0.2 } };
    } else {
      v.detection = await requestApi(`/api/robots/${encodeURIComponent(state.robot.id)}/ball-candidate`, {
        method: 'POST', timeout: 5000, body: JSON.stringify({ color: v.detectColor })
      });
    }
    if (state.page === 'vision' && v.detectOverlay) {
      const read = $('#vision-detect-read');
      if (read) read.textContent = v.detection?.found ? `(${v.detection.center.x.toFixed(2)}, ${v.detection.center.y.toFixed(2)})` : 'No match';
      const stage = $('#vision-stage');
      if (stage) {
        const old = stage.querySelector('.vs-overlay-svg');
        if (old) old.remove();
        const fresh = document.createElement('div');
        fresh.innerHTML = renderers.vision(state);
        const svg = fresh.querySelector('.vs-overlay-svg');
        if (svg) stage.appendChild(svg);
      }
    }
  } catch { /* dry-run detection error ignored until next tick */ }
  finally { visionDetectBusy = false; }
}

function stopVisionLoops() {
  if (visionDetectTimer) { clearInterval(visionDetectTimer); visionDetectTimer = null; }
  if (visionLabTimer) { clearTimeout(visionLabTimer); visionLabTimer = null; }
  visionLabPending = false;
  state.visionStudio.countdown = null;
}

function syncVisionLoops() {}

async function captureVisionSnapshot() {
  const v = state.visionStudio;
  if (!active() || !state.preview || Number.isInteger(v.countdown)) return;
  const epoch = state.epoch;
  try {
    for (const n of [1, 2, 3]) {
      if (state.page !== 'vision' || !state.preview || epoch !== state.epoch) { v.countdown = null; return; }
      v.countdown = n;
      render();
      await new Promise(resolve => setTimeout(resolve, 750));
    }
    v.countdown = null;
    if (state.page !== 'vision' || !state.preview || epoch !== state.epoch) { render(); return; }
    let frame = null;
    try {
      frame = await fetchVisionFrame();
      const snapCanvas = document.createElement('canvas');
      snapCanvas.width = frame.width; snapCanvas.height = frame.height;
      snapCanvas.getContext('2d').drawImage(frame.source, 0, 0, frame.width, frame.height);
      const url = URL.createObjectURL(frame.blob);
      const stamp = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
      const name = `snapshot-${Date.now()}.jpg`;
      v.captures = [
        { id: crypto.randomUUID(), kind: 'image', url, name, at: stamp, width: frame.width, height: frame.height, canvas: snapCanvas },
        ...v.captures
      ].slice(0, 12);
      v.tab = 'captures';
      toast('Snapshot saved to Captures.');
      render();
    } finally { frame?.close?.(); }
  } catch (error) {
    v.countdown = null;
    failure(error);
    render();
  }
}

function paintVisionCaptures() {
  if (state.page !== 'vision') return;
  for (const item of state.visionStudio?.captures || []) {
    if (!item.canvas) continue;
    const target = root.querySelector(`[data-capture-canvas="${CSS.escape(item.id)}"]`);
    if (!target) continue;
    target.width = item.width || item.canvas.width || 320;
    target.height = item.height || item.canvas.height || 240;
    target.getContext('2d')?.drawImage(item.canvas, 0, 0, target.width, target.height);
  }
}

function previewVisionCapture(id) {
  const item = state.visionStudio.captures.find(c => c.id === id);
  if (!item) return;
  const w = item.width || 640, h = item.height || 480;
  openEditor('Snapshot preview',
    `<div class="vs-preview-wrap">
      <canvas class="vs-preview-img" id="vs-preview-canvas" width="${w}" height="${h}" aria-label="${esc(item.name)}"></canvas>
      <div class="vs-preview-info mono">${esc(item.name)} · ${w} × ${h} · ${esc(item.at)}</div>
      <div class="dialog-footer">
        <button class="button" type="button" data-close-dialog>Close</button>
        <a class="button primary" href="${esc(item.url)}" download="${esc(item.name)}">${icon('download')} Download</a>
      </div>
    </div>`,
    () => { $('#editor-dialog').close(); });
  const canvas = $('#vs-preview-canvas');
  if (canvas && item.canvas) canvas.getContext('2d')?.drawImage(item.canvas, 0, 0, w, h);
}

let visionLabTimer = null, visionLabInFlight = false, visionLabPending = false;

function scheduleVisionLabSync() {
  if (!active() || state.page !== 'vision') return;
  if (!(state.visionStudio?.labMask && state.robotMode === 9 && state.controlRunning)) return;
  if (visionLabTimer) clearTimeout(visionLabTimer);
  visionLabTimer = setTimeout(() => {
    visionLabTimer = null;
    flushVisionLabSync();
  }, 220);
}

async function flushVisionLabSync() {
  if (!active() || state.busy || state.page !== 'vision' || !(state.visionStudio?.labMask && state.robotMode === 9 && state.controlRunning)) return;
  if (visionLabInFlight) { visionLabPending = true; return; }
  visionLabInFlight = true;
  visionLabPending = false;
  const epoch = state.epoch;
  const { color, min, max } = currentLabRange(state);
  try {
    await command('SetLABValue', [{ color, min, max }]);
  } catch { /* silent during slider scrub; explicit Apply/Save reports errors */ }
  finally {
    visionLabInFlight = false;
    if (visionLabPending && epoch === state.epoch) {
      visionLabPending = false;
      flushVisionLabSync();
    }
  }
}

async function ensureVisionLabMode(guard) {
  if (state.robotMode === 9 && state.controlRunning) return;
  if (state.demo) {
    state.robotMode = 9;
    state.behaviorMode = 9;
    state.controlRunning = true;
    return;
  }
  await requestApi(`/api/robots/${encodeURIComponent(state.robot.id)}/control`, {
    method: 'POST', timeout: 15000, body: JSON.stringify({ action: 'start', mode: 9 })
  });
  guard?.();
  state.robotMode = 9;
  state.behaviorMode = 9;
  state.controlRunning = true;
  state.modeOwned = true;
  startHeartbeat();
  if (!state.streamUrl) {
    const links = await command('GetCameraStreamUrl').catch(() => null);
    guard?.();
    const url = safeCameraUrl(links?.stream_url, state.robot.ip);
    if (url) { state.streamUrl = url; state.preview = true; state.cameraError = false; }
  }
}

async function stopVisionLabModeAndReopen(guard) {
  if (visionLabTimer) { clearTimeout(visionLabTimer); visionLabTimer = null; }
  visionLabPending = false;
  stopHeartbeat();
  if (!state.demo) {
    await requestApi(`/api/robots/${encodeURIComponent(state.robot.id)}/control`, {
      method: 'POST', timeout: 15000, body: JSON.stringify({ action: 'stop' })
    });
    guard?.();
  }
  state.controlRunning = false;
  state.modeOwned = false;
  state.visionStudio.labMask = false;
  const result = await command('StartCameraPreview'); guard?.();
  if (!state.demo) {
    const links = result?.stream_url ? result : await command('GetCameraStreamUrl'); guard?.();
    const url = safeCameraUrl(links?.stream_url, state.robot.ip);
    if (url) state.streamUrl = url;
  }
  state.cameraError = false;
  state.preview = true;
}

function exitVisionLabMask() {
  return runWrite('Exit LAB Mask', async guard => {
    await stopVisionLabModeAndReopen(guard);
  }, { stop: true, message: 'Returned to normal color camera view.' });
}

async function sampleVisionEyedropper(event) {
  const stage = event.target.closest('[data-vision-stage]');
  if (!stage || !state.preview) return;
  const v = state.visionStudio;
  const media = stage.querySelector('#vision-mask-canvas:not(.vs-hidden), #camera-feed:not(.vs-hidden)') || stage;
  const naturalW = media.naturalWidth || media.width || 640;
  const naturalH = media.naturalHeight || media.height || 480;
  const rect = stage.getBoundingClientRect();
  const pt = clickToPoint(rect, naturalW, naturalH, event.clientX, event.clientY);
  if (!pt) return;
  const viewX = rect.width ? Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)) : pt.x;
  const viewY = rect.height ? Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height)) : pt.y;
  const nx = v.flipH ? 1 - pt.x : pt.x;
  const ny = v.flipV ? 1 - pt.y : pt.y;
  let frame = null;
  try {
    frame = await fetchVisionFrame();
    const off = document.createElement('canvas'); off.width = frame.width; off.height = frame.height;
    const ctx = off.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(frame.source, 0, 0);
    const px = Math.max(0, Math.min(frame.width - 1, Math.round(nx * (frame.width - 1))));
    const py = Math.max(0, Math.min(frame.height - 1, Math.round(ny * (frame.height - 1))));
    // Average a 3x3 neighborhood around the clicked pixel to avoid single-pixel JPEG noise.
    const x0 = Math.max(0, px - 1), y0 = Math.max(0, py - 1);
    const sw = Math.min(frame.width - x0, px + 2 - x0), sh = Math.min(frame.height - y0, py + 2 - y0);
    const data = ctx.getImageData(x0, y0, sw, sh).data;
    let rSum = 0, gSum = 0, bSum = 0;
    const count = Math.max(1, sw * sh);
    for (let i = 0; i < data.length; i += 4) { rSum += data[i]; gSum += data[i + 1]; bSum += data[i + 2]; }
    const rgb = [Math.round(rSum / count), Math.round(gSum / count), Math.round(bSum / count)];
    const lab = rgbToOpenCvLab(rgb[0], rgb[1], rgb[2]);
    const range = labRangeFromSample(lab);
    const color = state.labColor || 'red';
    state.labValues = { ...state.labValues, [color]: range };
    v.sampled = { rgb, lab, x: nx, y: ny, viewX, viewY };
    v.eyedropper = false;
    v.tab = 'lab';
    toast(`Sampled RGB(${rgb.join(', ')}) → LAB(${lab.join(', ')}) for ${color}.`);
    render();
  } catch (error) { failure(error); }
  finally { frame?.close?.(); }
}

async function applyVisionCameraSettings() {
  const backend = $('#vision-cam-source')?.value || 'usb';
  const [width, height] = ($('#vision-cam-res')?.value || '640x480').split('x').map(Number);
  const fps = Number($('#vision-cam-fps')?.value || 30);
  const values = { backend, width, height, fps };
  const problem = checkValues(values);
  if (problem) { toast(problem, 'error'); return; }
  const settings = settingsToSend(values);
  const wasOpen = state.preview;
  return runWrite('Camera settings', async guard => {
    if (wasOpen) {
      await command('StopCameraPreview'); guard();
      state.preview = false; state.streamUrl = null;
    }
    const saved = await saveCamera(command, settings); guard();
    const config = saved.config || settings;
    state.camera = { ...state.camera, config, draft: null };
    if (state.hardware?.hardware) state.hardware = { ...state.hardware, hardware: { ...state.hardware.hardware, camera: config } };
    if (wasOpen) {
      const result = await command('StartCameraPreview'); guard();
      if (!state.demo) {
        const links = result?.stream_url ? result : await command('GetCameraStreamUrl'); guard();
        state.streamUrl = safeCameraUrl(links?.stream_url, state.robot.ip);
      }
      state.cameraError = false; state.preview = true;
    }
  }, { message: wasOpen ? 'Camera settings saved and preview reopened.' : 'Camera settings saved.' });
}

async function moveVisionHead(axis, target) {
  if (!active() || state.busy) return;
  const val = Math.max(500, Math.min(2500, Math.round(Number(target) || 1500)));
  const slider = $(`#vision-head-${axis}`);
  const out = $(`#vision-head-${axis}-val`);
  if (slider) slider.value = String(val);
  if (out) out.textContent = String(val);
  try {
    await command('set_pwm_servo', [150, 1, axis === 'pan' ? 2 : 1, val]);
    state[axis === 'pan' ? 'headPan' : 'headTilt'] = val;
    updateHeadTarget();
  } catch (error) { failure(error); }
}

function stepVisionHead(axis, delta) {
  if ((axis !== 'pan' && axis !== 'tilt') || !Number.isFinite(delta)) return;
  const fallback = state.hardware?.head_centers?.[axis === 'pan' ? 'servo2' : 'servo1'] ?? 1500;
  const current = Number.isInteger(state[axis === 'pan' ? 'headPan' : 'headTilt']) ? state[axis === 'pan' ? 'headPan' : 'headTilt'] : fallback;
  return moveVisionHead(axis, current + delta);
}

function setVisionHeadCenter() {
  const clamp = v => Math.max(500, Math.min(2500, Math.round(v)));
  const tilt = clamp(Number.isInteger(state.headTilt) ? state.headTilt : (state.hardware?.head_centers?.servo1 ?? 1500));
  const pan = clamp(Number.isInteger(state.headPan) ? state.headPan : (state.hardware?.head_centers?.servo2 ?? 1500));
  let savedTilt = tilt, savedPan = pan;
  return runWrite('Set head center', async () => {
    const result = await command('SetHeadCalibration', [tilt, pan]);
    savedTilt = Number.isInteger(result?.centers?.servo1) ? result.centers.servo1 : tilt;
    savedPan = Number.isInteger(result?.centers?.servo2) ? result.centers.servo2 : pan;
    if (state.hardware) {
      state.hardware = { ...state.hardware, head_centers: { ...(state.hardware.head_centers || {}), servo1: savedTilt, servo2: savedPan } };
    }
    state.headTilt = savedTilt;
    state.headPan = savedPan;
    updateHeadTarget();
  }, { message: () => `Head center saved (Pan ${savedPan}, Tilt ${savedTilt} µs).` });
}
// Mode 1 (Manual PC and Gamepad) now uses the Walking speed popover instead of the
// legacy inline duration table, so no background joystick duration polling is needed.
const speedPanelOpen = () => false;
function loadPageData() {
  if (!active()) return;
  const boardOpen = state.page === 'settings' && state.settingsTab === 'board';
  const cameraOpen = state.page === 'settings' && state.settingsTab === 'camera';
  if (boardOpen && state.board.epoch !== state.epoch && (state.demo || hasCommand(state.catalog, 'GetServoBoardConfig', state.hardware) || hasCommand(state.catalog, 'GetBoardCommunication', state.hardware))) {
    loadBoard().finally(() => { if (state.page === 'settings' && !state.busy && !root.contains(document.activeElement)) render(); });
  }
  if (cameraOpen && state.camera.epoch !== state.epoch && !state.camera.loading && cameraReadable()) {
    loadCamera().finally(() => { if (state.page === 'settings' && !state.busy && !root.contains(document.activeElement)) render(); });
  }
  if (state.page === 'vision') {
    if (state.camera.epoch !== state.epoch && !state.camera.loading && cameraReadable()) {
      loadCamera().finally(() => { if (state.page === 'vision' && !state.busy && !root.contains(document.activeElement)) render(); });
    }
    if (state.visionStudio.labEpoch !== state.epoch && !state.visionStudio.labLoading && (state.demo || hasCommand(state.catalog, 'GetLABValue', state.hardware))) {
      loadVisionLab().finally(() => { if (state.page === 'vision' && !state.busy && !root.contains(document.activeElement)) render(); });
    }
  }
  // Pose Designer: read GetActionDesignerConfig once per connection (read-only),
  // then capture one initial snapshot of current servo positions (no continuous polling).
  if (poseDesignerOpen() && state.poseDesigner.configEpoch !== state.epoch && state.poseDesigner.phase !== 'loading') {
    queueMicrotask(() => poseDesigner.loadConfig().then(() => {
      if (poseDesignerOpen() && state.poseDesigner.phase === 'ready' && !state.poseDesigner.measuredAt) {
        return poseDesigner.refreshPositions({ silent: true });
      }
    }).catch(() => {}));
  }
  // Actions → Library: load saved Pose Designer UserActions once per connection so Custom shows them.
  if (state.page === 'actions' && state.actionsTab === 'library' && !state.demo
    && hasCommand(state.catalog, 'ListUserActions', state.hardware)
    && state.poseDesigner.actionsEpoch !== state.epoch && !state.poseDesigner.actionsLoading) {
    queueMicrotask(() => poseDesigner.refreshList().then(() => {
      if (state.page === 'actions' && state.actionsTab === 'library' && state.libraryView === 'list') loadActionDurations();
    }).catch(() => {}));
  }
  if (state.page === 'actions' && state.actionsTab === 'library' && state.libraryView === 'list'
    && !state.demo && hasCommand(state.catalog, 'GetUserAction', state.hardware)
    && !state.actionDurationsLoading && (state.poseDesigner.actions || []).some(a => !Number.isSafeInteger(a.durationMs) && state.actionDurations[a.name] === undefined)) {
    queueMicrotask(() => loadActionDurations().catch(() => {}));
  }
  if (boardOpen && state.servoCountEpoch !== state.epoch && (state.demo || hasCommand(state.catalog, 'GetServoCount', state.hardware))) {
    loadServoCount().catch(() => {}).finally(() => { if (state.page === 'settings' && state.settingsTab === 'board' && !state.busy) render(); });
  }
  if (state.page === 'control' && state.robotMode === 1 && state.controlMethod === 'gamepad'
    && active() && state.gamepadBindsEpoch !== state.epoch && !state.gamepadBindsLoading
    && (state.demo || hasCommand(state.catalog, 'GetJoystickCustomActions', state.hardware))) {
    queueMicrotask(() => loadGamepadCustomActions().catch(() => {}));
  }
  // The walking speed panel reads this getter.
  if (speedPanelOpen() && !bodyMoving() && state.joystickTiming.epoch !== state.epoch && !state.joystickTiming.loading
    && (state.demo || hasCommand(state.catalog, 'GetJoystickMovementTiming', state.hardware))) {
    loadJoystickTiming().finally(() => { if (state.page === 'control' && !state.busy) updateJoystickDom(); });
  }
}
// While the walking speed panel is shown, re-read saved vs applied durations every 2 s
// so the "applied" column follows the joystick program. Read-only; never while typing.
let joystickTimer = null;
let poseReleaseTimer = null, poseReleaseReading = false;
function syncPoseReleasePoller() {
  const pd = state.poseDesigner;
  const hasReleased = Object.values(pd?.torque || {}).includes('released');
  const wanted = poseDesignerOpen() && active() && !state.demo && pd?.phase === 'ready'
    && !pd.jogMode && (pd.releaseMode || hasReleased) && !pd.running && !pd.activity && !document.hidden;
  if (wanted && !poseReleaseTimer) {
    poseReleaseTimer = setInterval(() => {
      const cur = state.poseDesigner;
      const stillReleased = Object.values(cur?.torque || {}).includes('released');
      if (!poseDesignerOpen() || !active() || state.demo || state.busy || poseReleaseReading
        || cur?.jogMode || !(cur?.releaseMode || stillReleased) || cur?.running || cur?.activity || document.hidden) return;
      poseReleaseReading = true;
      poseDesigner.refreshPositions({ silent: true, domOnly: true }).catch(() => {}).finally(() => { poseReleaseReading = false; });
    }, 800);
  } else if (!wanted && poseReleaseTimer) {
    clearInterval(poseReleaseTimer);
    poseReleaseTimer = null;
  }
}

function syncJoystickTimer() {
  const wanted = speedPanelOpen();
  if (wanted && !joystickTimer) joystickTimer = setInterval(() => {
    if (document.hidden || state.busy || state.joystickTiming.saving || bodyMoving()) return;
    loadJoystickTiming().then(updateJoystickDom).catch(() => {});
  }, 2000);
  if (!wanted && joystickTimer) { clearInterval(joystickTimer); joystickTimer = null; }
}
// Replace only the duration table on the Gamepad tab (never overwrite Manual PC's IK speed table).
function updateJoystickDom() {
  if (state.controlMethod !== 'gamepad') return;
  const panel = $('#walking-speed-panel');
  if (panel && !panel.classList.contains('ik-speed-panel')) {
    if (panel.contains(document.activeElement?.closest?.('input'))) return; // never under the user's typing
    panel.outerHTML = walkingSpeedPanel(state); syncButtons();
  }
}
function stopHeartbeat() { clearInterval(heartbeatTimer); heartbeatTimer = undefined; }
function startHeartbeat() {
  stopHeartbeat(); const epoch = state.epoch;
  heartbeatTimer = setInterval(async () => {
    if (!state.modeOwned || epoch !== state.epoch || document.hidden) return;
    try { await command('Heartbeat'); }
    catch {
      // The robot ends a function without heartbeats, but a gamepad service or
      // movement session could keep going, so ask the gateway to stop everything too.
      stopHeartbeat(); toast('Mode heartbeat was lost. Stopping the mode; check the robot before starting again.', 'error');
      modeController.stop().catch(() => {});
    }
  }, 2000);
}
async function registry() {
  try {
    // V1 GET /api/robots by default; V2 GET /robots when enabled (a failed V2 read falls back to V1).
    const { robots } = await v2.listRobots(); state.robots = robots; state.gateway = true;
    if (!state.demo && state.robot) {
      const previous = state.robot.status;
      state.robot = state.robots.find(r => r.id === state.robot.id) || { ...state.robot, status: 'stale', online: false };
      if (!active()) robotWentAway();
      if (previous !== state.robot.status) render();
    }
    updateChrome();
  } catch { state.gateway = false; updateChrome(); }
}
// The selected robot is no longer online: release inputs and forget live readings.
function robotWentAway() { cameraChanged(); lineSelection.invalidate(); releaseMovement(); state.controlRunning = false; state.positions = []; state.imu = null; state.recovery = null; state.carryMode = null; stopHeartbeat(); state.modeOwned = false; recoveryMonitor.reset(); servoSetup.invalidate('The robot disconnected. Press Get Status again after reconnecting.'); servoPoller.reset(); }
function renderRobotList() {
  $('#robot-list').innerHTML = state.robots.length ? state.robots.map(robot => `<button class="discovered-robot" data-select-robot="${esc(robot.id)}" ${robot.status !== 'online' ? 'disabled' : ''}><span class="robot-mini">${icon('servo')}</span><span><strong>${esc(robot.model)}</strong><small>${esc(robot.ip || robot.ips?.join(', ') || 'No current address')} · ${esc(robot.version || '')}</small><code>${esc(robot.id)}</code></span><span class="tag ${robot.status === 'online' ? 'green' : 'neutral'}">${esc(robot.status)}</span>${icon('arrow')}</button>`).join('') : `<div class="empty-state"><span class="empty-symbol">${icon('network')}</span><h3>Waiting for a first hello.</h3><p>Run discovery to find robots on your local network.</p></div>`;
}
async function openConnections() {
  if (headControl.active) { headControl.stop(); toast('Release the head control before changing robots.'); return; }
  if (heldMovement.active) { releaseMovement(); toast('Release the movement key before changing robots.'); return; }
  if (state.busy || state.modeOwned) { toast('Finish the active request or stop the behavior before changing robots.'); return; }
  $('#connection-dialog').showModal(); renderRobotList(); await registry(); renderRobotList();
}
async function selectRobot(id) {
  state.keyTiming = null;
  const robot = state.robots.find(r => r.id === id && r.status === 'online'); if (!robot) return;
  resetRobotPages();
  recoveryMonitor.reset(); // a new robot starts with no recovery or approval state
  stopHeartbeat(); state.epoch++; state.cameraAttempted = false; state.cameraError = false; state.robot = robot; state.demo = false; state.hardware = null; state.positions = []; state.imu = null; state.imuAngles = null; state.imuAnglesHistory = { roll: [], pitch: [], yaw: [] }; state.imuYaw = 0; state.imuYawAt = null; state.recovery = null; state.carryMode = null; state.preview = false; state.streamUrl = null; state.modeOwned = false; state.servoDraft = null; resetCalibration(); state.latency = null; state.latencyHistory = []; state.syncedAt = null;
  const epoch = state.epoch; $('#connection-dialog').close(); v2.selectRobot(robot.id); render();
  try {
    const hardware = await command('GetHardwareConfig');
    if (epoch !== state.epoch) return;
    state.hardware = hardware; state.controlRunning = false; state.modeInputUnknown = false; state.programStatus = null; state.headPan = hardware.head_centers?.servo2 ?? null; state.headTilt = hardware.head_centers?.servo1 ?? null;
    // Reconnect to an existing session after a page reload; never start/cancel it.
    if (hasCommand(state.catalog, 'GetIMUCalibrationStatus', state.hardware)) {
      try {
        const job = await command('GetIMUCalibrationStatus');
        if (epoch !== state.epoch) return;
        if (ACTIVE_STATES.includes(jobState(job))) await calibrationResult(job);
      } catch { /* A robot without an active calibration can still be connected. */ }
    }
    if (epoch !== state.epoch) return;
    state.selectedServo = 1; log('Robot connected', robot.ip); render(); await telemetry({ rerender: true, includeServos: true });
    modeController.status().catch(() => {});
    refreshCarryMode();
    if (epoch === state.epoch) syncModeSession(); // the robot may already run a mode (page reload)
  } catch (error) { failure(error); render(); }
}
async function toggleDemo() {
  if (headControl.active) { headControl.stop(); toast('Release the head control first.'); return; }
  state.cameraAttempted = false; state.cameraError = false;
  if (heldMovement.active) { releaseMovement(); toast('Release the movement key before changing workspaces.'); return; }
  if (state.busy || state.modeOwned) { toast('Finish the active request or stop the behavior first.'); return; }
  recoveryMonitor.reset(); // demo on/off starts with no recovery or approval state
  resetRobotPages();
  state.epoch++; stopHeartbeat(); state.demo = !state.demo; state.preview = false; state.streamUrl = null; state.positions = []; state.imu = null; state.imuAngles = null; state.imuAnglesHistory = { roll: [], pitch: [], yaw: [] }; state.imuYaw = 0; state.imuYawAt = null; state.recovery = null; state.carryMode = null; state.servoDraft = null; state.syncedAt = null; state.latency = null; state.latencyHistory = []; resetCalibration(); state.lastAction = null;
  if (state.demo) { state.demoClient = createDemo(); state.hardware = structuredClone(state.demoClient.hardware); state.robot = state.demoClient.robot; }
  else { state.robot = null; state.hardware = null; }
  v2.selectRobot(null); // demo, or no robot: nothing for V2 to poll
  state.controlRunning = false; state.modeInputUnknown = false; state.programStatus = null;
  state.headPan = state.hardware?.head_centers?.servo2 ?? null; state.headTilt = state.hardware?.head_centers?.servo1 ?? null;
  state.keyTiming = null;
  render(); if (state.demo) { await telemetry({ rerender: true, includeServos: true }); await modeController.status(); await refreshCarryMode(); }
}
// A different robot (or demo on/off): forget everything read from the previous one.
function resetRobotPages() {
  servoPoller.reset(); servoPoller.setLive(false); servoSetup.reset(); servoWorkspace.reset();
  state.jointCalibration = freshJointCalibration();
  state.standPitch = freshStandPitchCalibration();
  state.servoCount = null; state.servoCountEpoch = null;
  state.board = { data: null, source: null, etag: null, robotId: null, error: '', draft: null, epoch: null };
  state.joystickTiming = { data: null, error: '', drafts: {}, epoch: null, open: state.joystickTiming.open };
  state.camera = freshCamera();
  stopVisionLoops();
  for (const c of state.visionStudio?.captures || []) try { URL.revokeObjectURL(c.url); } catch {}
  state.visionStudio = freshVisionStudio();
  state.ballSelection = clearBallSelection(state.ballSelection); // keeps method/color, drops points
  lineSelection.invalidate(); // Mode 4: no line point or colour carries over to another robot
  poseDesigner.reset();       // config, torque and readings belong to the previous robot
}
function persistRecords() { localStorage.setItem('rcsa.studio.records', JSON.stringify(state.records)); }
async function deleteLibraryRecord(id) {
  const record = allLibraryRecords().find(r => r.id === id);
  if (!record) return;
  if (record.kind === 'user-action') {
    const name = record.action;
    const ok = await poseConfirm({
      title: `Delete ${name}?`,
      body: `${name} will be deleted from the robot. This cannot be undone from the website.`,
      confirmLabel: 'Delete'
    });
    if (!ok) return;
    await runWrite(`Delete ${name}`, async guard => {
      await command('DeleteUserAction', [name]);
      guard();
    }, { message: `Deleted ${name} from the robot.` });
    // Remove from cached user actions, folder refs, sequence, and savedName if open in Pose Designer.
    const d = state.poseDesigner;
    const remainingActions = Array.isArray(d.actions) ? d.actions.filter(item => item.name !== name) : d.actions;
    const savedCleared = d.savedName === name ? { savedName: null, dirty: d.project.frames.length > 0 } : {};
    state.poseDesigner = { ...d, actions: remainingActions, ...savedCleared };
    state.customFolders = removeActionFolderRef(state.customFolders, name);
    saveCustomFolders(state.customFolders);
    const nextSeq = state.sequence.filter(step => step.id !== id);
    if (nextSeq.length !== state.sequence.length) storeSequence(nextSeq); else render();
    poseDesigner.refreshList().catch(() => {});
    return;
  }
  if (!state.records.some(r => r.id === id)) return;
  const ok = await poseConfirm({
    title: `Delete ${record.name}?`,
    body: 'Remove this saved item from this browser?',
    confirmLabel: 'Delete'
  });
  if (!ok) return;
  state.records = state.records.filter(r => r.id !== id);
  persistRecords();
  const nextSeq = state.sequence.filter(step => step.id !== id);
  if (nextSeq.length !== state.sequence.length) storeSequence(nextSeq); else render();
  toast(`Deleted ${record.name}.`);
}
function openEditor(title, html, submit) { $('#editor-title').textContent = title; $('#editor-form').innerHTML = html; editorSubmit = submit; $('#editor-dialog').showModal(); }
function savePose() {
  if (!state.positions.length || state.positions.some(v => !Number.isInteger(v))) { toast('Read the current joint positions before saving a pose.'); return; }
  const targets = servoTargets(state.positions, state.hardware.servo_count);
  openEditor('Keep that pose', `<p class="muted">Save ${targets.length} current joint positions in this browser.</p><label class="field">Pose name<input name="name" required maxlength="60" placeholder="A new beginning" autofocus></label><label class="field">Transition time (ms)<input name="duration" type="number" min="100" max="30000" step="100" value="1000" required></label><div class="dialog-footer"><span class="muted">No movement is sent when saving.</span><button class="button primary" type="submit">Save pose</button></div>`, form => {
    const record = { id: crypto.randomUUID(), kind: 'pose', name: form.elements.name.value.trim(), duration: Number(form.elements.duration.value), targets };
    if (!validRecord(record)) throw new Error('Enter a valid pose name and transition time.');
    state.records.push(record); persistRecords(); $('#editor-dialog').close(); toast('Pose saved to this browser.'); render();
  });
}
function addAction() {
  openEditor('Add an action shortcut', `<p class="muted">Point to a .d6a action already installed on your robot.</p><label class="field">Display name<input name="name" required maxlength="60" placeholder="My first dance" autofocus></label><label class="field">Robot library folder<input name="library" required pattern="[A-Za-z0-9_-]+" value="UserActions"></label><label class="field">Action filename, without .d6a<input name="action" required pattern="[A-Za-z0-9_-]+" placeholder="my_action"></label><div class="dialog-footer"><span class="muted">Pose Designer saves new actions in UserActions. The robot checks the file when you run it.</span><button class="button primary" type="submit">Save shortcut</button></div>`, form => {
    const record = { id: crypto.randomUUID(), kind: 'action', name: form.elements.name.value.trim(), library: form.elements.library.value, action: form.elements.action.value };
    if (!validRecord(record)) throw new Error('Use letters, numbers, underscores or hyphens for the folder and action.');
    state.records.push(record); persistRecords(); $('#editor-dialog').close(); toast('Action shortcut saved.'); render();
  });
}
async function calibrationResult(result) {
  state.calibrationJob = result?.job || result;
  state.calibrationJobId = state.calibrationJob?.job_id || state.calibrationJob?.id || result?.job_id || state.calibrationJobId;
}
function resetCalibration() {
  Object.assign(state, { calibrationJob: null, calibrationJobId: null, calibrationKind: null, calibrationDraft: null, calibrationStep: null,
    calibrationCapturing: null, calibrationJustCaptured: null, calibrationSaved: false, calibrationStillSince: null, calibrationAccelLog: [] });
}
// A capture finished: show the confirmation, or the Pi's reason if it rejected the pose.
function finishCapture() {
  const pose = state.calibrationCapturing; if (!pose) return;
  state.calibrationCapturing = null;
  const job = state.calibrationJob;
  const done = capturedPoses(job);
  // A rejected REDO keeps the previous capture under the same name, so "the pose is in
  // the list" is not proof. Accepted = the robot's stored summary for this pose changed.
  const summaries = job?.poses && typeof job.poses === 'object' && !Array.isArray(job.poses);
  const accepted = summaries
    ? job.poses[pose] !== undefined && JSON.stringify(job.poses[pose]) !== state.calibrationPoseBefore
    : !done || done.includes(pose);
  if (!accepted) {
    // The page also shows last_error above the instructions until the next capture.
    const kept = state.calibrationPoseBefore !== 'null' ? ' The previous capture of this position is kept.' : '';
    toast((jobError(job) || 'The robot did not confirm this position. Capture it again.') + kept, 'error');
    return;
  }
  // All six captured but the combined result is not valid: go straight to the fixes.
  if (sixPoseCheck(job, state.calibrationSettings).status === 'invalid') {
    state.calibrationJustCaptured = null; state.calibrationStep = 'review';
    toast('Needs correction — calibration is not valid yet.', 'error');
    return;
  }
  state.calibrationJustCaptured = pose; state.calibrationStep = pose;
}
// ---- Cancelling a calibration session on the Pi ----
// Clearing the browser state alone is not enough: the Pi keeps the session and refuses
// to start another. So: ask the Pi to cancel, then poll until it reports "cancelled".
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function cancelCalibrationOnRobot(jobId) {
  let status = await command('CancelIMUCalibration', [jobId]);
  for (let i = 0; i < 40 && jobState(status) === 'cancelling'; i++) { // up to ~10 s for sampling to stop
    await sleep(250);
    status = await command('GetIMUCalibrationStatus', [jobId]);
  }
  if (jobState(status) !== 'cancelled') throw new Error(`The robot did not confirm the cancellation (state: ${jobState(status)}). Nothing was cleared.`);
  return status;
}
// The session the Pi currently holds (it survives page reloads), or null.
async function calibrationOnRobot() {
  const status = await command('GetIMUCalibrationStatus', [null]);
  return ACTIVE_STATES.includes(jobState(status)) ? status : null;
}
// Start a new session. If the Pi still has one, ask first, cancel it, confirm, then start.
async function startCalibration(kind) {
  const samples = Math.max(100, Math.min(1000, Math.round(Number(state.calibrationSamples) || 200)));
  const begin = () => runWrite(`Start ${kind === 'gyro' ? 'gyroscope' : 'accelerometer'} calibration`, async guard => {
    const existing = state.calibrationJob && ACTIVE_STATES.includes(jobState(state.calibrationJob)) ? state.calibrationJob : await calibrationOnRobot();
    guard();
    if (existing) { await cancelCalibrationOnRobot(existing.job_id); guard(); }
    resetCalibration(); state.calibrationKind = kind; state.calibrationSamples = samples;
    if (kind === 'gyro') state.calibrationDraft = 'gyro';
    if (state.demo) await state.demoClient.command('DemoTiltNextSet', [state.calibrationDemoTilt]); // demo checkbox, per session
    await calibrationResult(await command('StartIMUCalibration', [kind, samples])); guard();
    if (!state.calibrationJob || typeof state.calibrationJob !== 'object') state.calibrationJob = { state: 'started' };
  }, { message: kind === 'gyro' ? 'Sampling started. Keep the robot still.' : 'Calibration started. Follow the steps.' });
  let existing = null;
  try { existing = state.calibrationJob && ACTIVE_STATES.includes(jobState(state.calibrationJob)) ? state.calibrationJob : await calibrationOnRobot(); }
  catch (error) { failure(error); return; }
  if (!existing) return begin();
  confirmDiscard(existing, `Start ${kind === 'gyro' ? 'gyroscope' : 'accelerometer'} calibration`, begin);
}
// Ask before throwing away a session the Pi still holds (captured poses are lost).
function confirmDiscard(job, action, then) {
  const captured = (capturedPoses(job) || []).length;
  openEditor('Discard the current calibration?', `<p>The robot still has a ${esc(job.kind === 'accel6' ? 'accelerometer' : 'gyroscope')} calibration session (state: <strong>${esc(jobState(job))}</strong>${captured ? `, ${captured} of 6 positions captured` : ''}).</p><p>It will be cancelled on the robot first. Nothing is saved.</p><div class="dialog-footer"><button class="button" type="button" data-close-dialog>Keep it</button><button class="button primary" type="submit">Cancel it and ${esc(action.toLowerCase())}</button></div>`,
    async () => { $('#editor-dialog').close(); await then(); });
}
// Leave the flow (Cancel calibration / Start over / switch type): cancel on the Pi first.
async function leaveCalibration(nextDraft = null) {
  const job = state.calibrationJob;
  const finish = () => { resetCalibration(); state.calibrationDraft = nextDraft; render(); };
  if (!job || !ACTIVE_STATES.includes(jobState(job))) { finish(); return; } // nothing to cancel (saved, failed, cancelled)
  await runWrite('Cancel IMU calibration', async guard => {
    await cancelCalibrationOnRobot(state.calibrationJobId || job.job_id); guard();
    resetCalibration(); state.calibrationDraft = nextDraft;
  }, { message: 'Calibration cancelled on the robot. Nothing was saved.' });
}

// While the calibration flow is open: fast IMU reads for the live check, and job
// status polling while the Pi is sampling. Read-only requests only.
let calibrationTimer = null, calibrationPolling = false, calibrationStatusAt = 0;
function calibrationOpen() { return state.page === 'settings' && state.settingsTab === 'imu' && active() && !!(state.calibrationJob || state.calibrationDraft); }
function syncCalibrationTimer() {
  if (calibrationOpen() && !calibrationTimer) calibrationTimer = setInterval(() => { if (!document.hidden) calibrationTick().catch(() => {}); }, 350);
  if (!calibrationOpen() && calibrationTimer) { clearInterval(calibrationTimer); calibrationTimer = null; }
}
// Live guidance uses fresh readings spanning one second; the Pi validates capture.
function recordStillness() {
  recordCalibrationStillness(state);
}
async function calibrationTick() {
  if (!calibrationOpen()) return;
  // Update age even while the previous network request is still pending.
  updateCalibrationLive();
  if (calibrationPolling) return;
  calibrationPolling = true; const epoch = state.epoch;
  try {
    if (state.calibrationSettingsEpoch !== epoch) {
      state.calibrationSettingsEpoch = epoch;
      state.calibrationSettings = null;
      if (hasCommand(state.catalog, 'GetIMUCalibrationSettings', state.hardware)) {
        try {
          const settings = await command('GetIMUCalibrationSettings');
          if (epoch !== state.epoch) return;
          state.calibrationSettings = settings;
        } catch { /* Active jobs still report their own captured tolerance. */ }
      }
    }
    if (state.calibrationCapturing || isSampling(state.calibrationJob)) {
      if (state.busy || Date.now() - calibrationStatusAt < 500) return; // the capture request itself is still running
      calibrationStatusAt = Date.now();
      const status = await command('GetIMUCalibrationStatus', [state.calibrationJobId]); if (epoch !== state.epoch) return;
      await calibrationResult(status);
      if (state.calibrationCapturing && !isSampling(state.calibrationJob)) finishCapture();
      if (!state.busy) render();
      return;
    }
    if (!$('[data-cal-live]') || state.busy) return;
    const imu = await command('GetIMUData'); if (epoch !== state.epoch) return;
    state.imu = imu; recordStillness(); updateCalibrationLive();
  } finally { calibrationPolling = false; }
}
function updateCalibrationLive() {
  const panel = $('[data-cal-live]'); if (!panel) return;
  if (state.demo) state.demoClient.showPose(panel.dataset.calLive || null); // demo: placed as shown
  const check = liveCheck(state, panel.dataset.calLive || null);
  const pose = panel.dataset.calLive;
  const tolerance = $('[data-cal-tolerance]', panel);
  if (pose && tolerance) tolerance.textContent = `Raw sensor reading: ${pose[0].toUpperCase()} should read ${pose.endsWith('_pos') ? '+' : '−'}1 g (±${check.tolerance.toFixed(2)}) and the other axes 0 g (±${check.tolerance.toFixed(2)}). The Pi checks stability during capture.`;
  const chip = $('[data-cal-chip]', panel); if (chip) { chip.textContent = check.chip; chip.className = `cal-chip ${check.tone}`; }
  panel.querySelectorAll('[data-cal-value]').forEach(el => { el.textContent = format(check.values[Number(el.dataset.calValue)], 2); });
  panel.querySelectorAll('[data-cal-dot]').forEach(el => { const i = Number(el.dataset.calDot); el.style.left = `${dotPercent(check.values[i])}%`; el.classList.toggle('ok', check.axisOk[i]); });
  const up = $('[data-cal-up]', panel); if (up) up.textContent = check.up;
  const still = $('[data-cal-still]', panel); if (still) still.textContent = `${check.still.toFixed(1)} s`;
  const button = $('[data-cal-capture]'); if (!button) return;
  const start = button.dataset.op === 'start-calibration';
  button.classList.toggle('primary', check.ready);
  button.textContent = check.ready ? (start ? 'Start sampling' : 'Capture this position') : (start ? 'Start anyway' : 'Capture anyway');
}

function runKeybindAction(binding) {
  if (!binding) return;
  releaseMovement();
  return runWrite(binding.label || binding.action, async guard => {
    await playSequenceStep('RunActionFrom', ['UserActions', binding.action, 1], guard);
    guard();
    if (binding.carry === 'on' || binding.carry === 'off') {
      const nextCarry = binding.carry === 'on';
      const res = await command('SetCarryMode', [nextCarry]);
      state.carryMode = res && typeof res.enabled === 'boolean' ? res : { enabled: nextCarry, legs_only_walking: nextCarry };
    }
    state.lastAction = `${binding.label} (${binding.keyLabel})`;
  }, { message: `${binding.label} requested${binding.carry === 'on' ? ' · Carry ON' : binding.carry === 'off' ? ' · Carry OFF' : ''}.` });
}

async function toggleAutoStandUpNow(next) {
  if (!state.recovery) { toast('AUTO stand up status is unavailable.'); return; }
  const enabled = typeof next === 'boolean' ? next : !state.recovery.enabled;
  releaseMovement();
  headControl.stop();
  return runWrite('AUTO stand up', async () => {
    if (!enabled) recoveryMonitor.reset();
    state.recovery = await command('SetAutoStandUp', [enabled]);
  }, { message: `AUTO stand up ${enabled ? 'enabled' : 'disabled'}.` });
}

// A page button's data-op attribute chooses an operation in this switch.
async function perform(op, button) {
  if (op === 'confirm-auto') return toggleAutoStandUpNow(!state.recovery?.enabled);
  if (modeOperations.includes(op)) return modeController.operation(op);
  switch (op) {
    case 'connect': return openConnections();
    // Settings → API V2 session (v2/session-controller.mjs). Never touches V1.
    case 'api-session-enable': await apiSession.enable(); return;
    case 'api-session-disable': await apiSession.disable(); return;
    case 'api-session-check': await apiSession.check(); return;
    case 'api-session-logout': await apiSession.logout(); return;
    case 'refresh': await telemetry({ rerender: true, includeServos: true }); return;
    case 'model-front': state.modelView = 'front'; render(); return;
    case 'model-angle': state.modelView = 'angle'; render(); return;
    case 'servo-focus': state.selectedServo = Number(button.dataset.id); state.servoDraft = null; navigate('settings', true, 'joint-calibration'); return;
    case 'stop': return stopAction();
    case 'movement-stop': return stopMovement();
    case 'walk': if (useContinuousIK() || state.demo) return; return stepAction(button.dataset.direction);
    case 'toggle-carry-mode': {
      const next = !state.carryMode?.enabled;
      return runWrite(next ? 'Enable carry mode' : 'Disable carry mode', async () => {
        const res = await command('SetCarryMode', [next]);
        state.carryMode = res && typeof res.enabled === 'boolean' ? res : { enabled: next, legs_only_walking: next };
      }, { message: next ? 'Carry mode ON — walking uses legs only.' : 'Carry mode OFF — normal walking restored.' });
    }
    case 'carry-keep-up': {
      releaseMovement();
      return runWrite('Keep up', async guard => {
        await playSequenceStep('RunActionFrom', ['UserActions', 'keep_up', 1], guard);
        guard();
        const res = await command('SetCarryMode', [true]);
        state.carryMode = res && typeof res.enabled === 'boolean' ? res : { enabled: true, legs_only_walking: true };
        state.lastAction = 'Keep up (Carry mode ON)';
      }, { message: 'Keep up requested · Carry mode ON.' });
    }
    case 'carry-keep-down': {
      releaseMovement();
      return runWrite('Keep down', async guard => {
        await playSequenceStep('RunActionFrom', ['UserActions', 'keep_down', 1], guard);
        guard();
        const res = await command('SetCarryMode', [false]);
        state.carryMode = res && typeof res.enabled === 'boolean' ? res : { enabled: false, legs_only_walking: false };
        state.lastAction = 'Keep down (Carry mode OFF)';
      }, { message: 'Keep down requested · Carry mode OFF.' });
    }
    case 'run-gamepad-bind': {
      const gb = (state.gamepadBinds || []).find(b => b.id === button.dataset.gpBindId);
      if (gb) return runKeybindAction({ ...gb, label: gb.action });
      return;
    }
    case 'gp-bind-remove': {
      const id = button.dataset.gpBindId;
      const existing = (state.gamepadBinds || []).find(b => b.id === id);
      const piSlot = existing?.piSlot || comboInfo(existing?.combo)?.piSlot;
      if (piSlot && active() && (state.demo || hasCommand(state.catalog, 'SetJoystickCustomAction', state.hardware))) {
        try {
          const piRes = await command('SetJoystickCustomAction', [piSlot, '']);
          const next = piRes?.bindings ? mergePiGamepadBindings(removeGamepadBind(state.gamepadBinds, id), piRes) : removeGamepadBind(state.gamepadBinds, id);
          state.gamepadBinds = next;
          saveGamepadBinds(state.gamepadBinds);
          render();
          toast(`Cleared ${existing?.chipLabel || piSlot} on robot.`);
        } catch (error) {
          toast(error.details?.reason || error.message || 'Could not clear binding on robot.', 'error');
        }
        return;
      }
      state.gamepadBinds = removeGamepadBind(state.gamepadBinds, id);
      saveGamepadBinds(state.gamepadBinds);
      render();
      toast('Gamepad binding removed.');
      return;
    }
    case 'gp-bind-add': {
      const avail = availableGamepadCombos(state.gamepadBinds);
      if (!avail.length) { toast('All 8 SELECT + Button combos are already bound.'); return; }
      if (active() && !state.demo && (!Array.isArray(state.poseDesigner?.actions) || !state.poseDesigner.actions.length)) {
        await poseDesigner.refreshList().catch(() => {});
      }
      const names = (state.poseDesigner?.actions || []).map(a => a.name).filter(Boolean);
      const actionField = names.length
        ? `<label>Custom action<select id="gp-action">${names.map(n => `<option value="${esc(n)}">${esc(n)}</option>`).join('')}</select></label>`
        : `<label>Custom action name<input id="gp-action" required maxlength="64" placeholder="e.g. cross_hurdle"></label>`;
      openEditor('Bind Custom Action', `
        <label>Gamepad combo (SELECT + Button)<select id="gp-combo">${avail.map(c => `<option value="${esc(c.id)}">${esc(c.optionLabel)}</option>`).join('')}</select></label>
        ${actionField}
        <label>Carry mode after action<select id="gp-carry">
          <option value="none">Keep current</option>
          <option value="on">Turn Carry ON (legs-only walk)</option>
          <option value="off">Turn Carry OFF (normal walk)</option>
        </select></label>
        <div class="dialog-footer"><button class="button" type="button" data-close-dialog>Cancel</button><button class="button primary" type="submit">Save binding</button></div>
      `, async () => {
        const combo = $('#gp-combo').value;
        const action = $('#gp-action').value.trim();
        const carry = $('#gp-carry').value;
        const res = addGamepadBind(state.gamepadBinds, { combo, action, carry });
        if (res.error) { toast(res.error, 'error'); return; }
        if (active() && (state.demo || hasCommand(state.catalog, 'SetJoystickCustomAction', state.hardware))) {
          try {
            const piRes = await command('SetJoystickCustomAction', [res.entry.piSlot, res.entry.action]);
            $('#editor-dialog').close();
            state.gamepadBinds = piRes?.bindings ? mergePiGamepadBindings(res.list, piRes) : res.list;
            saveGamepadBinds(state.gamepadBinds);
            render();
            toast(`Saved [${res.entry.chipLabel}] → ${res.entry.action} on robot.`);
          } catch (error) {
            toast(error.details?.reason || error.message || 'Robot rejected gamepad binding.', 'error');
          }
          return;
        }
        $('#editor-dialog').close();
        state.gamepadBinds = res.list;
        saveGamepadBinds(state.gamepadBinds);
        render();
        toast(`Bound [${res.entry.chipLabel}] → ${res.entry.action}`);
      }, { eyebrow: 'GAMEPAD COMBO' });
      return;
    }
    case 'run-keybind': {
      const kb = (state.controlKeybinds || []).find(b => b.id === button.dataset.keybindId);
      if (kb) return runKeybindAction(kb);
      return;
    }
    case 'keybind-remove': {
      const id = button.dataset.keybindId;
      state.controlKeybinds = removeKeybind(state.controlKeybinds, id);
      saveKeybinds(state.controlKeybinds);
      render();
      toast('Shortcut removed.');
      return;
    }
    case 'keybind-add': {
      if (active() && !state.demo && (!Array.isArray(state.poseDesigner?.actions) || !state.poseDesigner.actions.length)) {
        await poseDesigner.refreshList().catch(() => {});
      }
      const names = (state.poseDesigner?.actions || []).map(a => a.name).filter(Boolean);
      const actionField = names.length
        ? `<label>Custom action<select id="kb-action">${names.map(n => `<option value="${esc(n)}">${esc(n)}</option>`).join('')}</select></label>`
        : `<label>Custom action name<input id="kb-action" required maxlength="64" placeholder="e.g. cross_hurdle"></label>`;
      openEditor('Bind Custom Action', `
        <label>Shortcut key (A–Z or 0–9)<input id="kb-key" required maxlength="1" placeholder="e.g. 1" autocomplete="off"></label>
        ${actionField}
        <label>Carry mode after action<select id="kb-carry">
          <option value="none">Keep current</option>
          <option value="on">Turn Carry ON (legs-only walk)</option>
          <option value="off">Turn Carry OFF (normal walk)</option>
        </select></label>
        <div class="dialog-footer"><button class="button" type="button" data-close-dialog>Cancel</button><button class="button primary" type="submit">Save binding</button></div>
      `, async () => {
        const key = $('#kb-key').value.trim();
        const action = $('#kb-action').value.trim();
        const carry = $('#kb-carry').value;
        const res = addKeybind(state.controlKeybinds, { key, action, label: action, carry });
        if (res.error) { toast(res.error, 'error'); return; }
        $('#editor-dialog').close();
        state.controlKeybinds = res.list;
        saveKeybinds(state.controlKeybinds);
        render();
        toast(`Bound [${res.entry.keyLabel}] → ${res.entry.label}`);
      });
      return;
    }
    case 'kick-left-shot': {
      releaseMovement();
      return runWrite('Left shot', async guard => {
        await playSequenceStep('RunActionFrom', ['UserActions', 'left_shot', 1], guard);
        state.lastAction = 'Left shot';
      }, { message: 'Left shot requested.' });
    }
    case 'kick-right-shot': {
      releaseMovement();
      return runWrite('Right shot', async guard => {
        await playSequenceStep('RunActionFrom', ['UserActions', 'right_shot', 1], guard);
        state.lastAction = 'Right shot';
      }, { message: 'Right shot requested.' });
    }
    case 'ik-speed-toggle': {
      state.ikSpeedOpen = !state.ikSpeedOpen;
      state.ikSpeedDrafts = {};
      render();
      return;
    }
    case 'ik-speed-close': {
      state.ikSpeedOpen = false;
      state.ikSpeedDrafts = {};
      render();
      return;
    }
    case 'ik-speed-save-all': {
      for (const dir of IK_SPEED_DIRS) {
        const range = root.querySelector(`[data-ik-speed-range="${dir}"]`);
        const raw = state.ikSpeedDrafts[dir] ?? range?.value ?? ikSpeedFor(dir);
        state.ikSpeeds[dir] = clampIkSpeed(raw, ikSpeedFor(dir));
      }
      state.ikSpeed = state.ikSpeeds.forward;
      state.ikSpeedDrafts = {};
      state.ikSpeedOpen = false;
      saveIkSpeeds();
      render();
      toast('Walking speeds saved.');
      return;
    }
    case 'stand':
    case 'stand-up':
      return runWrite('Stand up', async () => {
        if (state.demo || hasCommand(state.catalog, 'StandUp', state.hardware)) await command('StandUp');
        else await command('RunActionFrom', ['ActionGroups', 'stand_slow', 1]);
        state.lastAction = 'Stand up';
      }, { message: 'Stand up requested.' }).then(() => telemetry({ rerender: true, includeServos: true }).catch(() => {}));
    case 'head-center': return centerHeadNow();
    case 'apply-servo': {
      const target = Number($('#servo-target').value), duration = Number($('#servo-duration').value), id = state.selectedServo;
      return runWrite(`Joint ${id} target`, async () => { await command('SetBusServoPulse', [duration, 1, id, target]); state.servoDraft = target; });
    }
    case 'hold-servo': return runWrite(`Hold joint ${state.selectedServo}`, () => command('HoldBusServoIDs', [state.selectedServo]));
    case 'release-servo': {
      const id = state.selectedServo;
      openEditor(`Release joint ${String(id).padStart(2, '0')}?`, `<p>This joint will lose holding torque. Support the robot before releasing it.</p><div class="dialog-footer"><button class="button" type="button" data-close-dialog>Keep holding</button><button class="button primary" type="submit">Release joint</button></div>`, async () => { $('#editor-dialog').close(); await runWrite(`Release joint ${id}`, () => command('UnloadBusServoIDs', [id])); }); return;
    }
    case 'save-pose': return savePose();
    case 'add-action': return addAction();
    case 'seq-add': return storeSequence(addStep(state.sequence, button.dataset.id));
    case 'seq-remove': return storeSequence(removeStep(state.sequence, Number(button.dataset.index)));
    case 'seq-dec': return storeSequence(adjustTimes(state.sequence, Number(button.dataset.index), -1));
    case 'seq-inc': return storeSequence(adjustTimes(state.sequence, Number(button.dataset.index), 1));
    case 'seq-up': return storeSequence(moveStep(state.sequence, Number(button.dataset.index), -1));
    case 'seq-down': return storeSequence(moveStep(state.sequence, Number(button.dataset.index), 1));
    case 'seq-clear': return storeSequence([]);
    case 'seq-run': return runSequence();
    case 'run-record': {
      const record = allLibraryRecords().find(r => r.id === button.dataset.id); if (!record) return;
      return runWrite(record.name, async guard => {
        if (record.kind === 'pose') {
          await command('SetBusServoPulse', moveParams(record.targets, record.duration));
          state.lastAction = record.name;
        } else if (record.kind === 'user-action' && record.type === 'Pose') {
          await playPoseHoldThenStand(record.action, guard);
          state.lastAction = record.name;
        } else if (record.kind === 'user-action') {
          await playUserThenStand(record.action);
          state.lastAction = record.name;
        } else {
          await playThenStand(record.library, record.action, state.repeats);
          state.lastAction = record.name;
        }
      });
    }
    case 'vision-tab': state.visionStudio.tab = button.dataset.tab || 'lab'; render(); return;
    case 'vision-toggle': {
      const key = button.dataset.key;
      if (!['grid', 'crosshair', 'flipH', 'flipV', 'eyedropper'].includes(key)) return;
      state.visionStudio[key] = !state.visionStudio[key];
      render();
      return;
    }
    case 'vision-snapshot': return captureVisionSnapshot();
    case 'vision-capture-preview': return previewVisionCapture(button.dataset.id);
    case 'vision-capture-delete': {
      const id = button.dataset.id;
      const item = state.visionStudio.captures.find(c => c.id === id);
      if (item) try { URL.revokeObjectURL(item.url); } catch {}
      state.visionStudio.captures = state.visionStudio.captures.filter(c => c.id !== id);
      render();
      return;
    }
    case 'vision-captures-clear': {
      for (const c of state.visionStudio.captures) try { URL.revokeObjectURL(c.url); } catch {}
      state.visionStudio.captures = [];
      render();
      return;
    }
    case 'vision-lab-load': return runWrite('Load LAB profiles', loadVisionLab, { message: 'LAB profiles loaded from robot.' });
    case 'vision-lab-color': state.labColor = button.dataset.color || 'red'; render(); scheduleVisionLabSync(); return;
    case 'vision-lab-exit': return exitVisionLabMask();
    case 'vision-lab-apply': {
      const { color, min, max } = currentLabRange(state);
      return runWrite(`Apply LAB (${color})`, async guard => {
        await ensureVisionLabMode(guard); guard();
        await command('SetLABValue', [{ color, min, max }]);
        state.labValues[color] = { min, max };
        state.visionStudio.labMask = true;
      }, { message: `LAB threshold applied for ${color}.` });
    }
    case 'vision-lab-save': {
      const { color, min, max } = currentLabRange(state);
      return runWrite('Save LAB profiles', async guard => {
        await ensureVisionLabMode(guard); guard();
        await command('SetLABValue', [{ color, min, max }]); guard();
        state.labValues[color] = { min, max };
        await command('SaveLABValue', ['']); guard();
        await stopVisionLabModeAndReopen(guard);
      }, { message: 'LAB profiles saved to robot (returned to normal color view).' });
    }
    case 'vision-cam-apply': return applyVisionCameraSettings();
    case 'vision-head-center': return runWrite('Center head', async () => { await centerHead(); }, { message: 'Head centered.' });
    case 'vision-head-set-center': return setVisionHeadCenter();
    case 'vision-head-step': return stepVisionHead(button.dataset.axis, Number(button.dataset.delta));
    case 'start-preview': state.cameraAttempted = true; cameraChanged(); return runWrite('Camera preview', async guard => {
      const result = await command('StartCameraPreview'); guard();
      if (!state.demo) { const links = result?.stream_url ? result : await command('GetCameraStreamUrl'); guard(); state.streamUrl = safeCameraUrl(links?.stream_url, state.robot.ip); if (!state.streamUrl) throw new Error('The robot did not return a camera URL for its own address.'); }
      state.cameraError = false; state.preview = true;
    }, { message: 'Camera preview requested.' });
    case 'stop-preview': state.cameraAttempted = true; cameraChanged(); return runWrite('Stop camera preview', async () => { await command('StopCameraPreview'); state.preview = false; state.streamUrl = null; });
    case 'start-behavior': return runWrite('Start behavior', async guard => { await command('LoadFunc', [state.behaviorMode]); guard(); await command('StartFunc'); guard(); state.modeOwned = true; startHeartbeat(); });
    case 'stop-behavior': return runWrite('Stop behavior', async () => { await command('StopFunc'); stopHeartbeat(); state.modeOwned = false; });
    case 'apply-vision': {
      const mode = state.behaviorMode, point = [Number($('#vision-x').value), Number($('#vision-y').value)], threshold = Number($('#vision-threshold').value);
      if (![2, 4, 5].includes(mode)) throw new Error('Choose ball tracking, line following or color tracking to set a target.');
      return runWrite('Vision target', async guard => { await command('SetPoint', [mode, point]); guard(); await command('SetThreshold', [mode, threshold]); });
    }
    case 'stand-up': return runWrite('Stand-up recovery', () => command('StandUp'));
    // ---- Fall recovery (Modes 1 and 2) ----
    case 'recovery-continue': return recoveryMonitor.approve();
    case 'recovery-stay': return recoveryMonitor.decline();
    case 'recovery-refresh': return recoveryMonitor.refresh();
    case 'recovery-notice-close': state.recoveryView.notice = ''; render(); return;
    case 'recovery-popup-dismiss': recoveryMonitor.dismissPopup(); return; // hides the popup for this phase only
    case 'demo-fall': // demo only: the simulated robot falls (nothing is sent to a robot)
      if (!state.demo) return;
      try { await state.demoClient.command('DemoSimulateFall', [{ outcome: button.dataset.outcome === 'fail' ? 'fail' : 'recover' }]); await recoveryTick(); }
      catch (error) { failure(error); }
      return;
    // ---- Guided IMU calibration ----
    // Switching type or starting over always cancels the robot's session first.
    case 'calibration-open': return leaveCalibration(button.dataset.kind === 'accel6' ? 'accel6' : 'gyro');
    case 'calibration-close': return leaveCalibration();
    case 'start-calibration': return startCalibration(button?.dataset.kind === 'accel6' ? 'accel6' : 'gyro');
    case 'refresh-calibration': {
      try { await calibrationResult(await command('GetIMUCalibrationStatus', [state.calibrationJobId || null])); render(); } catch (error) { failure(error); } return;
    }
    case 'capture-pose': {
      const pose = button.dataset.pose;
      return runWrite(`Capture ${pose}`, async guard => {
        // Remember the robot's current summary for this pose (to detect a rejected redo).
        state.calibrationPoseBefore = JSON.stringify(state.calibrationJob?.poses?.[pose] ?? null);
        if (state.demo) state.demoClient.showPose(pose); // demo: the robot is placed as shown
        state.calibrationCapturing = pose; state.calibrationJustCaptured = null; state.calibrationStep = pose; render();
        try {
          await command('CaptureIMUCalibrationPose', [state.calibrationJobId, pose]); guard();
          await calibrationResult(await command('GetIMUCalibrationStatus', [state.calibrationJobId])); guard();
        } catch (error) { state.calibrationCapturing = null; throw error; }
        // If the Pi still reports sampling, the calibration timer keeps polling until it finishes.
        if (!isSampling(state.calibrationJob)) finishCapture();
      }, { message: 'Capture request sent. The page shows whether the robot accepted the position.' });
    }
    case 'calibration-next': {
      const from = state.calibrationJustCaptured || currentStep(state);
      state.calibrationJustCaptured = null; state.calibrationStep = nextStep(state, from); state.calibrationStillSince = null; render(); return;
    }
    case 'calibration-redo': case 'calibration-step':
      state.calibrationJustCaptured = null; state.calibrationStep = button.dataset.pose || null; state.calibrationStillSince = null; render(); return;
    case 'save-calibration': return runWrite('Save IMU calibration', async guard => {
      await command('SaveIMUCalibration', [state.calibrationJobId]); guard(); state.calibrationSaved = true;
      try { await calibrationResult(await command('GetIMUCalibrationStatus', [state.calibrationJobId])); } catch { /* saved; status is informational */ }
    }, { message: 'Calibration saved to the robot.' });
    case 'cancel-calibration': return leaveCalibration();
    // ---- Status page ----
    case 'servo-status-refresh': return servoPoller.refresh();
    case 'servo-status-live': servoPoller.setLive(!state.servoStatus.live); render(); return;
    // ---- Status → Positions: Servo Workspace (writes are V2 commands) ----
    case 'servo-ws-toggle': if (state.busy) return; servoWorkspace.toggle(Number(button.dataset.id)); render(); return;
    case 'servo-ws-select-all': if (state.busy) return; servoWorkspace.selectAll(); render(); return;
    case 'servo-ws-clear': if (state.busy) return; servoWorkspace.clear(); render(); return;
    case 'servo-ws-apply':
    case 'servo-ws-release':
    case 'servo-ws-reset':
    case 'servo-ws-assembly': return servoWorkspaceWrite(op);
    case 'setup-get-status': if (state.busy) return; return servoSetup.getStatus();
    case 'servo-count-load': return runWrite('Read servo count', loadServoCount, { message: 'Servo count read from the robot.' });
    // ---- Settings → Board connection ----
    case 'board-pick': {
      const profile = boardCatalog(state.board.data).find(item => item.id === button.dataset.board);
      if (!profile) return;
      const prior = boardDraft(state), keep = profile.transports?.some(item => item.id === prior.transport);
      state.board = { ...state.board, draft: { board: profile.id, transport: keep ? prior.transport : profile.transports?.[0]?.id || null }, test: null }; render(); return;
    }
    case 'board-transport': state.board = { ...state.board, draft: { ...boardDraft(state), transport: button.dataset.transport }, test: null }; render(); return;
    case 'board-test': return testBoard();
    case 'board-choice-discard': state.board = { ...state.board, draft: null, test: null }; render(); return;
    case 'board-choice-save': return saveBoard();
    case 'board-load': state.board.epoch = null; await loadBoard(); render(); return;
    case 'board-save': return saveBoard();
    // ---- Settings → Camera ----
    case 'camera-refresh': state.camera.note = null; await loadCamera(); render(); return;
    case 'camera-close-preview': cameraChanged(); return closeCameraPreview();
    // ---- Control → Mode 2 ball selection (no robot command) ----
    case 'ball-select': return ballSelection.arm();
    case 'ball-find': return ballSelection.find();
    case 'ball-clear': return ballSelection.clear();
    // ---- Mode 4 line selection ----
    case 'line-select': return lineSelection.arm();
    case 'line-clear': return lineSelection.clear();
    case 'line-apply': return lineSelection.apply();
    case 'camera-discard': state.camera = { ...state.camera, draft: null, note: null }; render(); return;
    // ---- Gamepad durations and Run one action ----
    case 'action-timing-load': state.joystickTiming.epoch = null; await loadJoystickTiming(); render(); return;
    case 'action-duration-save': return saveActionDuration(button.dataset.action);
    // ---- Actions & dance → Pose Designer ----
    case 'pose-config-retry': return poseDesigner.loadConfig({ force: true });
    case 'pose-edit-from-library': {
      const name = button.dataset.name;
      state.openActionMenu = null;
      navigate('actions', true, 'pose-designer');
      await poseDesigner.loadConfig();
      if (state.poseDesigner.phase === 'ready') {
        await poseDesigner.open(name);
        if (state.poseDesigner.savedName === name) { applyStoredPoseLabels(name); render(); }
      }
      return;
    }
    case 'cx-menu-toggle': {
      const id = button.dataset.menuId || null;
      state.openActionMenu = state.openActionMenu === id ? null : id;
      render();
      return;
    }
    case 'folder-open': {
      const id = button.dataset.folderId || 'root';
      state.openActionMenu = null;
      state.currentFolderId = id === 'root' || state.customFolders.folders.some(f => f.id === id) ? id : 'root';
      state.actionSearch = '';
      render();
      return;
    }
    case 'library-view': {
      state.openActionMenu = null;
      state.libraryView = button.dataset.view === 'list' ? 'list' : 'grid';
      render();
      if (state.libraryView === 'list') loadActionDurations().catch(() => {});
      return;
    }
    case 'folder-new': {
      state.openActionMenu = null;
      const loc = folderPathText(state.customFolders, state.currentFolderId);
      openEditor('Create New Folder', `<p class="mode-hint">Location: <strong>${esc(loc)} /</strong></p><label>Folder name<input id="cx-folder-name" required maxlength="64" placeholder="e.g. Walk_Tests_2026"></label><div class="dialog-footer"><button class="button" type="button" data-close-dialog>Cancel</button><button class="button primary" type="submit">Create Folder</button></div>`, async () => {
        const res = createFolder(state.customFolders, $('#cx-folder-name').value, state.currentFolderId);
        if (res.error) { toast(res.error, 'error'); return; }
        $('#editor-dialog').close();
        storeCustomFolders(res.data);
        toast(`Created folder "${res.folder.name}".`);
      });
      return;
    }
    case 'folder-rename': {
      state.openActionMenu = null;
      const folderId = button.dataset.folderId;
      const folder = state.customFolders.folders.find(f => f.id === folderId);
      if (!folder) return;
      openEditor('Rename Folder', `<label>Folder name<input id="cx-folder-rename" required maxlength="64" value="${esc(folder.name)}"></label><div class="dialog-footer"><button class="button" type="button" data-close-dialog>Cancel</button><button class="button primary" type="submit">Save</button></div>`, async () => {
        const res = renameFolder(state.customFolders, folderId, $('#cx-folder-rename').value);
        if (res.error) { toast(res.error, 'error'); return; }
        $('#editor-dialog').close();
        storeCustomFolders(res.data);
        toast('Folder renamed.');
      });
      return;
    }
    case 'folder-delete': {
      state.openActionMenu = null;
      const folderId = button.dataset.folderId;
      const folder = state.customFolders.folders.find(f => f.id === folderId);
      if (!folder) return;
      const ok = await poseConfirm({
        title: `Delete folder "${folder.name}"?`,
        body: 'The folder will be removed. Custom actions inside will safely move back to Custom (root).',
        confirmLabel: 'Delete folder'
      });
      if (!ok) return;
      const next = deleteFolder(state.customFolders, folderId);
      if (state.currentFolderId !== 'root' && !next.folders.some(f => f.id === state.currentFolderId)) state.currentFolderId = 'root';
      storeCustomFolders(next);
      toast(`Deleted folder "${folder.name}".`);
      return;
    }
    case 'folder-move-action': {
      state.openActionMenu = null;
      const actionName = button.dataset.name;
      if (!actionName) return;
      const cur = folderOfAction(state.customFolders, actionName);
      const opts = [{ id: 'root', label: 'Custom (Root)' }, ...state.customFolders.folders.map(f => ({ id: f.id, label: folderPathText(state.customFolders, f.id) }))];
      openEditor(`Move "${actionName}"`, `<label>Destination folder<select id="cx-move-dest">${opts.map(o => `<option value="${esc(o.id)}"${o.id === cur ? ' selected' : ''}>${esc(o.label)}</option>`).join('')}</select></label><div class="dialog-footer"><button class="button" type="button" data-close-dialog>Cancel</button><button class="button primary" type="submit">Move</button></div>`, async () => {
        const dest = $('#cx-move-dest').value;
        $('#editor-dialog').close();
        storeCustomFolders(moveActionToFolder(state.customFolders, actionName, dest));
        toast(`Moved "${actionName}" to ${folderPathText(state.customFolders, dest)}.`);
      });
      return;
    }
    case 'library-rename-action': {
      state.openActionMenu = null;
      const oldName = button.dataset.name;
      if (!oldName) return;
      openEditor(`Rename "${oldName}"`, `<label>New action name<input id="cx-action-rename" required maxlength="64" value="${esc(oldName)}"></label><p class="mode-hint">Letters, numbers, underscores, and hyphens only.</p><div class="dialog-footer"><button class="button" type="button" data-close-dialog>Cancel</button><button class="button primary" type="submit">Rename</button></div>`, async () => {
        const newName = $('#cx-action-rename').value.trim();
        if (!/^[A-Za-z0-9_-]{1,64}$/.test(newName)) { toast('Use 1–64 letters, numbers, underscores or hyphens.', 'error'); return; }
        if (newName === oldName) { $('#editor-dialog').close(); return; }
        $('#editor-dialog').close();
        await runWrite(`Rename ${oldName}`, async guard => {
          await command('RenameUserAction', [oldName, newName]);
          guard();
        }, { message: `Renamed "${oldName}" to "${newName}".` });
        state.customFolders = renameActionFolderRef(state.customFolders, oldName, newName);
        saveCustomFolders(state.customFolders);
        const updatedSeq = state.sequence.map(s => (s.id === `user-action:${oldName}` ? { ...s, id: `user-action:${newName}` } : s));
        if (updatedSeq.some((s, i) => s !== state.sequence[i])) storeSequence(updatedSeq);
        await poseDesigner.refreshList().catch(() => {});
        render();
      });
      return;
    }
    case 'library-duplicate-action': {
      state.openActionMenu = null;
      const srcName = button.dataset.name;
      if (!srcName) return;
      const existing = new Set((state.poseDesigner?.actions || []).map(a => a.name));
      let copyName = `${srcName}_copy`.slice(0, 64);
      let idx = 2;
      while (existing.has(copyName)) { copyName = `${srcName}_copy${idx++}`.slice(0, 64); }
      await runWrite(`Duplicate ${srcName}`, async guard => {
        const fetched = await command('GetUserAction', [srcName]);
        guard();
        const frames = Array.isArray(fetched?.frames) ? fetched.frames : [];
        if (!frames.length) throw new Error(`Could not read frames from "${srcName}".`);
        await command('SaveUserAction', [copyName, frames, false]);
        guard();
      }, { message: `Duplicated "${srcName}" as "${copyName}".` });
      const srcFolder = folderOfAction(state.customFolders, srcName);
      if (srcFolder !== 'root') {
        state.customFolders = moveActionToFolder(state.customFolders, copyName, srcFolder);
        saveCustomFolders(state.customFolders);
      }
      await poseDesigner.refreshList().catch(() => {});
      render();
      return;
    }
    case 'library-delete-action': {
      state.openActionMenu = null;
      const name = button.dataset.name;
      if (name) return deleteLibraryRecord(`user-action:${name}`);
      return;
    }
    case 'pose-open-custom-library':
      navigate('actions', true, 'library');
      return;
    case 'pose-new': return poseDesigner.newProject({ stand: true });
    case 'pose-load': return poseDesigner.toggleLibrary();
    case 'pose-library-refresh': await poseDesigner.refreshList(); return;
    case 'library-zero-point': return runWrite('Set zero point', async guard => {
      if (!state.demo) await waitForTelemetryIdle();
      await standSlowNow(guard);
      state.lastAction = 'Set zero point (stand_slow)';
      if (poseDesignerOpen() && state.poseDesigner?.config) {
        const torque = { ...state.poseDesigner.torque };
        for (const s of state.poseDesigner.config.servos) torque[s.id] = 'held';
        state.poseDesigner = { ...state.poseDesigner, torque, diagramAction: 'held' };
        scheduleHeldDiagramClear();
        render();
        if (active() && !state.demo) poseDesigner.refreshPositions({ silent: true, domOnly: true }).catch(() => {});
      }
    }, { message: 'Robot moved to zero posture (stand_slow) — all joints held.' });
    case 'pose-open': {
      const name = button.dataset.name;
      await poseDesigner.open(name);
      if (state.poseDesigner.savedName === name) { applyStoredPoseLabels(name); render(); }
      return;
    }
    case 'pose-rename': return poseDesigner.rename(button.dataset.name);
    case 'pose-delete': return poseDesigner.remove(button.dataset.name);
    case 'pose-save': {
      const prevSaved = state.poseDesigner.savedName;
      await poseDesigner.save();
      if (state.poseDesigner.savedName) {
        if (prevSaved && prevSaved !== state.poseDesigner.savedName) {
          const all = readAllPoseLabels();
          if (all[prevSaved]) { delete all[prevSaved]; try { localStorage.setItem(POSE_LABELS_KEY, JSON.stringify(all)); } catch { /* ignore */ } }
        }
        savePoseLabels(state.poseDesigner.savedName, state.poseDesigner.project.frames);
        if (!prevSaved && state.currentFolderId !== 'root') {
          state.customFolders = moveActionToFolder(state.customFolders, state.poseDesigner.savedName, state.currentFolderId);
          saveCustomFolders(state.customFolders);
        }
      }
      return;
    }
    case 'pose-save-as': {
      await poseDesigner.save({ saveAs: true });
      if (state.poseDesigner.savedName) savePoseLabels(state.poseDesigner.savedName, state.poseDesigner.project.frames);
      return;
    }
    case 'pose-play': case 'pose-play-all': return poseDesigner.play();
    case 'pose-stop': case 'pose-stop-stand': return poseDesigner.stop({ stand: true });
    case 'pose-group': return poseDesigner.selectGroup(button.dataset.group);
    case 'pose-limb': return poseDesigner.toggleGroup(button.dataset.group);
    case 'pose-joint-dot': {
      const id = Number(button.dataset.id);
      return poseDesigner.toggleServo(id, !state.poseDesigner.selected.includes(id));
    }
    case 'pose-joint-tab': {
      poseDesigner.setJointTab(button.dataset.jointTab);
      if (button.dataset.jointTab === 'move' && active() && !state.demo) {
        poseDesigner.refreshPositions({ silent: true, domOnly: true }).catch(() => {});
      }
      return;
    }
    case 'pose-pair-mode': return poseDesigner.setPairMode(button.dataset.pairMode);
    case 'pose-read-positions': return poseDesigner.refreshPositions();
    case 'jc-start': {
      const jc = state.jointCalibration || freshJointCalibration();
      if (jc.active) {
        return runWrite('Reset joint calibration', async guard => {
          try { await command('FinishJointCalibration', [false, 1000]); } catch { /* already idle or unsupported cancel */ }
          guard();
          await command('RunActionFrom', ['ActionGroups', 'stand_slow', 1]);
          state.jointCalibration = freshJointCalibration();
        }, { message: 'Calibration cancelled — robot returned to starting pose.' });
      }
      return runWrite('Start joint calibration', async () => {
        const reply = await command('StartJointCalibration', []);
        const parsed = parseJointCalibrationStart(reply);
        if (hasCommand(state.catalog, 'GetBusServosPulse', state.hardware) || state.demo) {
          try {
            const raw = await command('GetBusServosPulse', ['angularReadback']);
            const values = readArray(raw).map(Number);
            if (values.length) {
              state.positions = values;
              state.positionsAt = Date.now();
            }
          } catch { /* keep existing positions if readback fails */ }
        }
        const id = Number(jc.selectedId) || 1;
        const live = state.positions?.[id - 1];
        const pulse = Number.isInteger(parsed.savedRef[id])
          ? parsed.savedRef[id]
          : Number.isFinite(live) ? Math.max(0, Math.min(1000, Math.round(live))) : jc.pulse;
        state.jointCalibration = {
          ...jc,
          active: true,
          finished: false,
          pulse,
          jointNames: { ...jc.jointNames, ...parsed.jointNames },
          savedRef: { ...jc.savedRef, ...parsed.savedRef },
          savedSign: { ...jc.savedSign, ...parsed.savedSign },
          lastNote: 'Calibration session started. Select a joint on TonyPi.'
        };
      }, { message: 'Joint calibration started.' });
    }
    case 'jc-select-joint': {
      const id = Number(button.dataset.id);
      if (!LEG_JOINT_IDS.includes(id)) return;
      const jc = state.jointCalibration || freshJointCalibration();
      const saved = jc.savedRef?.[id];
      const live = state.positions?.[id - 1];
      const nextPulse = Number.isInteger(saved) ? saved : Number.isFinite(live) ? Math.max(0, Math.min(1000, Math.round(live))) : 500;
      state.jointCalibration = { ...jc, selectedId: id, pulse: nextPulse };
      render();
      return;
    }
    case 'jc-pulse-nudge': {
      const jc = state.jointCalibration || freshJointCalibration();
      const delta = Number(button.dataset.delta) || 0;
      return previewJointCalPulse((jc.pulse ?? 500) + delta);
    }
    case 'jc-pulse-preset': {
      return previewJointCalPulse(Number(button.dataset.pulse) || 500);
    }
    case 'jc-save-ref': {
      const jc = state.jointCalibration || freshJointCalibration();
      const id = Number(jc.selectedId) || 1;
      const name = jointNameFor(jc, id);
      const pulse = Math.max(0, Math.min(1000, Math.round(Number(jc.pulse ?? 500))));
      return runWrite(`Save reference ${name}`, async () => {
        await command('SaveJointReference', [name, pulse]);
        state.jointCalibration = { ...jc, pulse, savedRef: { ...jc.savedRef, [id]: pulse }, lastNote: `Saved reference pulse ${pulse} for ${name} (ID ${String(id).padStart(2, '0')}).` };
      }, { message: `Reference saved for ${name} (${pulse}).` });
    }
    case 'jc-test-dir': {
      const jc = state.jointCalibration || freshJointCalibration();
      const id = Number(jc.selectedId) || 1;
      const name = jointNameFor(jc, id);
      return runWrite(`Test direction ${name}`, async () => {
        await command('TestJointDirection', [name, 10]);
        state.jointCalibration = { ...jc, lastNote: `Tested ${name} (ID ${String(id).padStart(2, '0')}) with +10. Choose +1 or −1 below.` };
      }, { message: `Tested ${name} (+10).` });
    }
    case 'jc-save-dir': {
      const jc = state.jointCalibration || freshJointCalibration();
      const id = Number(jc.selectedId) || 1;
      const name = jointNameFor(jc, id);
      const sign = Number(button.dataset.sign) === -1 ? -1 : 1;
      return runWrite(`Save direction ${name}`, async () => {
        await command('SaveJointDirection', [name, sign]);
        state.jointCalibration = { ...jc, savedSign: { ...jc.savedSign, [id]: sign }, lastNote: `Saved direction ${sign === 1 ? '+1' : '−1'} for ${name} (ID ${String(id).padStart(2, '0')}).` };
      }, { message: `Direction ${sign === 1 ? '+1' : '−1'} saved for ${name}.` });
    }
    case 'jc-finish': {
      const jc = state.jointCalibration || freshJointCalibration();
      return runWrite('Finish joint calibration', async () => {
        await command('FinishJointCalibration', [true, 3000]);
        state.jointCalibration = { ...jc, active: false, finished: true, lastNote: 'Joint calibration finished and applied (3000 ms).' };
      }, { message: 'Joint calibration finished and applied.' });
    }
    case 'sp-start': {
      return runWrite('Start stand pitch calibration', async () => {
        await command('StartStandPitchCalibration', []);
        state.standPitch = { ...freshStandPitchCalibration(), active: true, durationMs: state.standPitch?.durationMs || 3000, lastNote: 'Stand pitch calibration session started. Press Measure to read IMU.' };
      }, { message: 'Stand pitch calibration session started.' });
    }
    case 'sp-measure': {
      const sp = state.standPitch || freshStandPitchCalibration();
      return runWrite('Measure stand pitch', async () => {
        const reply = await command('MeasureStandPitch', []);
        const measurement = parseStandPitchMeasure(reply);
        state.standPitch = { ...sp, active: true, measured: true, measurement, lastNote: 'IMU pitch measured and correction calculated.' };
      }, { message: 'Stand pitch measured.' });
    }
    case 'sp-preview': {
      const sp = state.standPitch || freshStandPitchCalibration();
      const durationMs = Math.max(100, Math.min(30000, Math.round(Number(sp.durationMs) || 3000)));
      return runWrite(`Preview stand pitch correction (${durationMs} ms)`, async () => {
        await command('PreviewStandPitchCorrection', [durationMs]);
        state.standPitch = { ...sp, durationMs, previewed: true, lastNote: `Preview correction applied (${durationMs} ms, not saved yet).` };
      }, { message: `Preview correction applied (${durationMs} ms).` });
    }
    case 'sp-save': {
      const sp = state.standPitch || freshStandPitchCalibration();
      return runWrite('Save stand pitch calibration', async () => {
        await command('SaveStandPitchCalibration', []);
        state.standPitch = { ...sp, active: false, saved: true, lastNote: 'Stand pitch calibration saved to file and standing pose.' };
      }, { message: 'Stand pitch calibration saved.' });
    }
    case 'sp-cancel': {
      const sp = state.standPitch || freshStandPitchCalibration();
      return runWrite('Cancel stand pitch calibration', async () => {
        await command('CancelStandPitchCalibration', []);
        state.standPitch = { ...freshStandPitchCalibration(), durationMs: sp.durationMs || 3000, lastNote: 'Stand pitch calibration cancelled (no changes saved).' };
      }, { message: 'Stand pitch calibration cancelled.' });
    }
    case 'pose-clear-selection': return poseDesigner.clearSelection();
    case 'pose-view-filter': return poseDesigner.setViewFilter(button.dataset.viewFilter);
    case 'joint-test-filter': state.jointTest = { ...state.jointTest, viewFilter: button.dataset.viewFilter || 'all' }; render(); return;
    case 'joint-test-pair-mode': state.jointTest = { ...state.jointTest, pairMode: button.dataset.pairMode || 'off' }; render(); return;
    case 'joint-test-refresh': return telemetry({ rerender: true, includeServos: true });
    case 'joint-test-step': return stepJointTestServo(Number(button.dataset.id), Number(button.dataset.delta));
    case 'pose-release': return poseDesigner.release();
    case 'pose-nudge': return poseDesigner.nudgeServo(Number(button.dataset.id), Number(button.dataset.delta), { liveOnly: true });
    case 'pose-capture': return poseDesigner.capture();
    case 'pose-capture-frame': return poseDesigner.capture({ asNewFrame: true });
    case 'pose-hold': return poseDesigner.hold();
    case 'pose-restore': return poseDesigner.restore(Number(button.dataset.id));
    case 'pose-apply-frame': return poseDesigner.applyToFrame();
    case 'pose-add-frame': return poseDesigner.addFrame();
    case 'pose-frame-select': return poseDesigner.selectFrame(Number(button.dataset.index));
    case 'pose-frame-preview': return poseDesigner.previewFrame(Number(button.dataset.index));
    case 'pose-frame-duplicate': return poseDesigner.frameOp('duplicate', button.dataset.index !== undefined ? Number(button.dataset.index) : null);
    case 'pose-frame-delete': return poseDesigner.frameOp('delete', button.dataset.index !== undefined ? Number(button.dataset.index) : null);
    case 'pose-frame-zero': return poseDesigner.addZeroPointFrame();
    case 'pose-stand-legs': return poseDesigner.standLegsOnly(2000);
    case 'pose-frame-edit': return poseDesigner.toggleEditFrame(Number(button.dataset.index));
    case 'pose-frame-edit-save': return poseDesigner.saveEditFrame();
    case 'pose-frame-edit-cancel': return poseDesigner.cancelEditFrame();
    case 'pose-frames-clear': return poseDesigner.clearFrames();
    case 'pose-frame-up': return poseDesigner.frameOp('up');
    case 'pose-frame-down': return poseDesigner.frameOp('down');
    case 'pose-preview': return poseDesigner.preview();
    case 'export-workspace': {
      const blob = new Blob([JSON.stringify({ format: 'rcsa-studio-workspace', version: 1, records: state.records }, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob), anchor = document.createElement('a'); anchor.href = url; anchor.download = 'rcsa-studio-workspace.json'; anchor.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); toast('Workspace exported.'); return;
    }
  }
}

// Event delegation: one listener handles buttons even after the page HTML changes.
document.addEventListener('click', event => {
  if (state.openActionMenu && !event.target.closest('.cx-menu-wrap')) {
    state.openActionMenu = null;
    if (!event.target.closest('[data-op], [data-nav]')) { render(); return; }
  }
  const mode = event.target.closest('[data-robot-mode]');
  if (mode && !mode.disabled && Number(mode.dataset.robotMode)!==state.robotMode) { modeController.select(Number(mode.dataset.robotMode)).catch(failure); return; }
  const method = event.target.closest('[data-control-method]');
  if (method && !method.disabled && method.dataset.controlMethod!==state.controlMethod) { modeController.select(1,method.dataset.controlMethod).catch(failure); return; }
  const close = event.target.closest('[data-close-dialog]'); if (close) { close.closest('dialog').close(); return; }
  const nav = event.target.closest('[data-nav]'); if (nav) { event.preventDefault(); navigate(nav.dataset.nav, true, nav.dataset.settingsTab || nav.dataset.statusTab || nav.dataset.actionsTab); return; }
  const select = event.target.closest('[data-select-robot]'); if (select) { selectRobot(select.dataset.selectRobot).catch(failure); return; }
  const filter = event.target.closest('[data-filter]'); if (filter) { state.actionFilter = filter.dataset.filter; render(); return; }
  const op = event.target.closest('[data-op]');
  if (op && !op.disabled) {
    // Mouse/touch press on − / + and body walk pad is already handled by pointerdown (press-and-hold).
    if ((op.dataset.op === 'pose-nudge' || op.dataset.op === 'walk') && event.detail > 0) return;
    Promise.resolve(perform(op.dataset.op, op)).catch(failure);
    return;
  }
  if (state.ikSpeedOpen && !event.target.closest('#ik-speed-popover, [data-op="ik-speed-toggle"]')) {
    state.ikSpeedOpen = false; state.ikSpeedDrafts = {}; render(); return;
  }
  // Pose Designer: clicking anywhere on a frame row selects that frame (except interactive controls).
  const frameRow = event.target.closest('[data-pose-frame-row]');
  if (frameRow && !event.target.closest('button, select')) {
    const idx = Number(frameRow.dataset.poseFrameRow);
    if (idx !== state.poseDesigner.selectedFrame && !event.target.closest('input')) poseDesigner.selectFrame(idx);
  }
});
// Pose Designer: press-and-hold − / + to move a servo continuously by ±5 within limits.
let poseJogHold = null;
function stopPoseJogHold() {
  if (!poseJogHold) return;
  poseJogHold.active = false;
  if (poseJogHold.timer) clearTimeout(poseJogHold.timer);
  poseJogHold = null;
}
document.addEventListener('pointerdown', event => {
  if (event.button !== 0 && event.pointerType === 'mouse') return;
  const btn = event.target.closest('[data-op="pose-nudge"]');
  if (!btn || btn.disabled) return;
  stopPoseJogHold();
  const id = Number(btn.dataset.id), delta = Number(btn.dataset.delta);
  const hold = { active: true, timer: null };
  poseJogHold = hold;
  (async () => {
    let first = true;
    while (hold.active) {
      const moved = await poseDesigner.nudgeServo(id, delta, { liveOnly: true });
      if (!moved || !hold.active) break;
      await new Promise(resolve => { hold.timer = setTimeout(resolve, first ? 240 : 95); });
      first = false;
    }
    if (poseJogHold === hold) poseJogHold = null;
  })().catch(failure);
});
window.addEventListener('pointerup', stopPoseJogHold);
window.addEventListener('pointercancel', stopPoseJogHold);
window.addEventListener('blur', stopPoseJogHold);
document.addEventListener('visibilitychange', () => { if (document.hidden) stopPoseJogHold(); });

// Actions → Sequence, Trash & Pose Designer Timeline: drag-and-drop handlers.
let seqDragActionId = null, seqDragStepIndex = null, poseDragFrameIndex = null, poseDropAfter = false, trashDragId = null, trashDragFolderId = null, moveDragActionName = null;
function clearSeqDragUi() {
  root.querySelectorAll('.is-dragging').forEach(el => el.classList.remove('is-dragging'));
  root.querySelectorAll('.drag-over').forEach(el => el.classList.remove('drag-over'));
  root.querySelectorAll('.drop-before').forEach(el => el.classList.remove('drop-before'));
  root.querySelectorAll('.drop-after').forEach(el => el.classList.remove('drop-after'));
  root.querySelectorAll('.folder-drop-over').forEach(el => el.classList.remove('folder-drop-over'));
}
document.addEventListener('dragstart', event => {
  if (event.target.closest('button, input, select, a, label')) { event.preventDefault(); return; }
  const poseRow = event.target.closest('[data-pose-frame-row]');
  if (poseRow) {
    poseDragFrameIndex = Number(poseRow.dataset.poseFrameRow);
    poseDropAfter = false;
    seqDragActionId = null; seqDragStepIndex = null; trashDragId = null; trashDragFolderId = null; moveDragActionName = null;
    poseRow.classList.add('is-dragging');
    event.dataTransfer?.setData('text/plain', `pose-frame:${poseDragFrameIndex}`);
    if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
    return;
  }
  const folderTile = event.target.closest('[data-trash-folder-id]');
  if (folderTile) {
    trashDragFolderId = folderTile.dataset.trashFolderId;
    seqDragActionId = null; trashDragId = null; seqDragStepIndex = null; poseDragFrameIndex = null; moveDragActionName = null;
    folderTile.classList.add('is-dragging');
    event.dataTransfer?.setData('text/plain', `folder:${trashDragFolderId}`);
    if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
    return;
  }
  const card = event.target.closest('[data-action-move-name], [data-seq-drag-id], [data-trash-drag-id]');
  if (card) {
    seqDragActionId = card.dataset.seqDragId || null;
    trashDragId = card.dataset.trashDragId || null;
    moveDragActionName = card.dataset.actionMoveName || null;
    trashDragFolderId = null; seqDragStepIndex = null; poseDragFrameIndex = null;
    card.classList.add('is-dragging');
    event.dataTransfer?.setData('text/plain', moveDragActionName ? `move:${moveDragActionName}` : seqDragActionId ? `action:${seqDragActionId}` : `trash:${trashDragId}`);
    if (event.dataTransfer) event.dataTransfer.effectAllowed = 'copyMove';
    return;
  }
  const step = event.target.closest('[data-seq-step-index]');
  if (step) {
    seqDragStepIndex = Number(step.dataset.seqStepIndex);
    seqDragActionId = null; poseDragFrameIndex = null; trashDragId = null; trashDragFolderId = null; moveDragActionName = null;
    step.classList.add('is-dragging');
    event.dataTransfer?.setData('text/plain', `step:${seqDragStepIndex}`);
    if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
  }
});
document.addEventListener('dragover', event => {
  if (poseDragFrameIndex !== null) {
    const overRow = event.target.closest('[data-pose-frame-row]');
    if (!overRow) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    root.querySelectorAll('.drop-before, .drop-after').forEach(el => { el.classList.remove('drop-before'); el.classList.remove('drop-after'); });
    const overIdx = Number(overRow.dataset.poseFrameRow);
    if (overIdx !== poseDragFrameIndex) {
      const rect = overRow.getBoundingClientRect();
      poseDropAfter = event.clientY > rect.top + rect.height / 2;
      overRow.classList.add(poseDropAfter ? 'drop-after' : 'drop-before');
    }
    return;
  }
  const folderDrop = event.target.closest('[data-folder-drop-id]');
  if (folderDrop && moveDragActionName) {
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    root.querySelectorAll('.folder-drop-over').forEach(el => el.classList.remove('folder-drop-over'));
    folderDrop.classList.add('folder-drop-over');
    return;
  }
  const trashZone = event.target.closest('[data-trash-dropzone]');
  if (trashZone && (trashDragId || trashDragFolderId)) {
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    trashZone.classList.add('drag-over');
    return;
  }
  if (seqDragActionId === null && seqDragStepIndex === null) return;
  const zone = event.target.closest('[data-seq-dropzone]');
  if (!zone) return;
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = seqDragStepIndex !== null ? 'move' : 'copy';
  const box = $('.sequence-dropzone', zone) || zone;
  box.classList.add('drag-over');
  root.querySelectorAll('.drop-before').forEach(el => el.classList.remove('drop-before'));
  const overStep = event.target.closest('[data-seq-step-index]');
  if (overStep && Number(overStep.dataset.seqStepIndex) !== seqDragStepIndex) overStep.classList.add('drop-before');
});
document.addEventListener('dragleave', event => {
  const folderDrop = event.target.closest('[data-folder-drop-id]');
  if (folderDrop && !folderDrop.contains(event.relatedTarget)) { folderDrop.classList.remove('folder-drop-over'); return; }
  const trashZone = event.target.closest('[data-trash-dropzone]');
  if (trashZone && !trashZone.contains(event.relatedTarget)) { trashZone.classList.remove('drag-over'); return; }
  const zone = event.target.closest('[data-seq-dropzone]');
  if (!zone || zone.contains(event.relatedTarget)) return;
  const box = $('.sequence-dropzone', zone) || zone;
  box.classList.remove('drag-over');
  root.querySelectorAll('.drop-before').forEach(el => el.classList.remove('drop-before'));
});
document.addEventListener('drop', event => {
  if (poseDragFrameIndex !== null) {
    const targetRow = event.target.closest('[data-pose-frame-row]');
    const from = poseDragFrameIndex, after = poseDropAfter;
    poseDragFrameIndex = null; poseDropAfter = false; clearSeqDragUi();
    if (!targetRow) return;
    event.preventDefault();
    let to = Number(targetRow.dataset.poseFrameRow);
    if (after && to < from) to += 1;
    else if (!after && to > from) to -= 1;
    poseDesigner.moveFrameTo(from, to);
    if (state.poseDesigner.savedName) savePoseLabels(state.poseDesigner.savedName, state.poseDesigner.project.frames);
    return;
  }
  const folderDrop = event.target.closest('[data-folder-drop-id]');
  if (folderDrop && moveDragActionName) {
    const actionName = moveDragActionName, destId = folderDrop.dataset.folderDropId;
    seqDragActionId = null; seqDragStepIndex = null; trashDragId = null; trashDragFolderId = null; moveDragActionName = null; clearSeqDragUi();
    event.preventDefault();
    storeCustomFolders(moveActionToFolder(state.customFolders, actionName, destId));
    toast(`Moved "${actionName}" to ${folderPathText(state.customFolders, destId)}.`);
    return;
  }
  const trashZone = event.target.closest('[data-trash-dropzone]');
  if (trashZone) {
    const payload = event.dataTransfer?.getData('text/plain') || '';
    const folderId = trashDragFolderId ?? (payload.startsWith('folder:') ? payload.slice(7) : null);
    const deleteId = trashDragId ?? (payload.startsWith('trash:') ? payload.slice(6) : payload.startsWith('action:') ? payload.slice(7) : null);
    seqDragActionId = null; seqDragStepIndex = null; trashDragId = null; trashDragFolderId = null; moveDragActionName = null; clearSeqDragUi();
    if (folderId) {
      event.preventDefault();
      perform('folder-delete', { dataset: { folderId } }).catch(failure);
      return;
    }
    if (!deleteId) return;
    event.preventDefault();
    deleteLibraryRecord(deleteId).catch(failure);
    return;
  }
  const zone = event.target.closest('[data-seq-dropzone]');
  if (!zone) return;
  const payload = event.dataTransfer?.getData('text/plain') || '';
  const actionId = seqDragActionId ?? (payload.startsWith('action:') ? payload.slice(7) : null);
  const fromIndex = seqDragStepIndex ?? (payload.startsWith('step:') ? Number(payload.slice(5)) : null);
  seqDragActionId = null; seqDragStepIndex = null; trashDragId = null; trashDragFolderId = null; moveDragActionName = null; clearSeqDragUi();
  if (actionId === null && !Number.isInteger(fromIndex)) return;
  event.preventDefault();
  const targetStep = event.target.closest('[data-seq-step-index]');
  const targetIndex = targetStep ? Number(targetStep.dataset.seqStepIndex) : null;
  if (Number.isInteger(fromIndex)) {
    const to = targetIndex !== null ? targetIndex : Math.max(0, state.sequence.length - 1);
    storeSequence(reorderStep(state.sequence, fromIndex, to));
    return;
  }
  const record = allLibraryRecords().find(r => r.id === actionId && isAction(r));
  if (!record) return;
  if (state.sequence.length >= MAX_STEPS) { toast(`Sequence is full (${MAX_STEPS} / ${MAX_STEPS}).`); return; }
  storeSequence(targetIndex !== null ? insertStep(state.sequence, record.id, targetIndex) : addStep(state.sequence, record.id));
});
document.addEventListener('dragend', () => { seqDragActionId = null; seqDragStepIndex = null; poseDragFrameIndex = null; poseDropAfter = false; trashDragId = null; trashDragFolderId = null; moveDragActionName = null; clearSeqDragUi(); });
$('#connect-button').addEventListener('click', () => openConnections().catch(failure));
$('#demo-button')?.addEventListener('click', () => toggleDemo().catch(failure));
$('#stop-button').addEventListener('click', stopAction);
$('#help-button')?.addEventListener('click', () => $('#guide-dialog').showModal());
// Color theme: Light Mode is the default; user choice is stored in localStorage.
function currentTheme() { return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light'; }
function syncThemeButton() {
  const mode = currentTheme(), next = mode === 'dark' ? 'light' : 'dark';
  const btn = $('#theme-button');
  if (btn) { btn.setAttribute('aria-label', `Switch to ${next} theme`); btn.setAttribute('aria-pressed', String(mode === 'dark')); }
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', mode === 'dark' ? '#0b0e13' : '#f5f7f9');
}
try {
  const saved = localStorage.getItem('rcsa-theme');
  document.documentElement.dataset.theme = saved === 'dark' ? 'dark' : 'light';
} catch {
  document.documentElement.dataset.theme = 'light';
}
syncThemeButton();
$('#theme-button').addEventListener('click', () => {
  const next = currentTheme() === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem('rcsa-theme', next); } catch { /* storage unavailable */ }
  syncThemeButton();
});
// Narrow screens: the sidebar is a drawer.
function setNavOpen(open) { document.body.classList.toggle('nav-open', open); $('#menu-button').setAttribute('aria-expanded', String(open)); }
$('#menu-button').addEventListener('click', () => setNavOpen(!document.body.classList.contains('nav-open')));
document.querySelectorAll('[data-sidebar-close]').forEach(el => el.addEventListener('click', () => setNavOpen(false)));
$('#navigation').addEventListener('click', event => { if (event.target.closest('[data-nav]')) setNavOpen(false); });
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && document.body.classList.contains('nav-open')) setNavOpen(false);
  if (event.key === 'Escape' && state.openActionMenu) { state.openActionMenu = null; render(); }
  if (event.key === 'Escape' && state.ikSpeedOpen) { state.ikSpeedOpen = false; state.ikSpeedDrafts = {}; render(); }
  if (event.key === 'Enter' && event.target?.dataset?.jointMoveInput) { event.preventDefault(); event.target.blur(); }
});
$('#editor-form').addEventListener('submit', async event => { event.preventDefault(); try { await editorSubmit?.(event.target); } catch (error) { failure(error); } });
// Connect screen: "Find by address" sends the discovery request to one private IPv4 address.
$('#address-form').addEventListener('submit', async event => {
  event.preventDefault();
  const address = $('#connect-address').value.trim(), button = $('#address-button');
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(address)) { $('#discovery-status').textContent = 'Enter an IPv4 address such as 192.168.0.205.'; return; }
  button.disabled = true; $('#discovery-status').textContent = `Asking ${address}…`;
  try {
    const data = await requestApi('/api/discover', { method: 'POST', body: JSON.stringify({ address }) });
    state.robots = data.robots || []; state.gateway = true; renderRobotList();
    $('#discovery-status').textContent = state.robots.some(r => r.ip === address && r.status === 'online') ? `${address} answered.` : `No reply from ${address}. Check the address and that the robot is on.`;
  } catch (error) { $('#discovery-status').textContent = error.message; }
  finally { button.disabled = false; updateChrome(); }
});
$('#connect-demo-button').addEventListener('click', () => { $('#connection-dialog').close(); if (!state.demo) toggleDemo().catch(failure); });
// Safety checklist: a reminder kept in this browser only; it never blocks connecting.
$$('[data-safety-check]').forEach(box => {
  try { box.checked = localStorage.getItem(`rcsa-safety-${box.dataset.safetyCheck}`) === '1'; } catch { /* storage unavailable */ }
  box.addEventListener('change', () => { try { localStorage.setItem(`rcsa-safety-${box.dataset.safetyCheck}`, box.checked ? '1' : '0'); } catch { /* storage unavailable */ } });
});
$('#discover-button').addEventListener('click', async () => {
  const button = $('#discover-button'); button.disabled = true; $('#discovery-status').textContent = 'Listening for robot replies…';
  try { const data = await requestApi('/api/discover', { method: 'POST' }); state.robots = data.robots || []; state.gateway = true; renderRobotList(); $('#discovery-status').textContent = `${state.robots.filter(r => r.status === 'online').length} robot(s) online.`; }
  catch (error) { $('#discovery-status').textContent = error.message; }
  finally { button.disabled = false; updateChrome(); }
});
document.addEventListener('input', event => {
  const target = event.target;
  if (target.id === 'servo-target') { state.servoDraft = Number(target.value); $('#target-output').textContent = target.value; }
  if (target.dataset?.ikSpeedRange) {
    const dir = target.dataset.ikSpeedRange;
    const v = clampIkSpeed(target.value, ikSpeedFor(dir));
    state.ikSpeedDrafts = { ...state.ikSpeedDrafts, [dir]: v };
    syncIkSpeedDom();
  }
  if (target.id === 'vision-x') $('#target-x-output').textContent = Number(target.value).toFixed(2);
  if (target.id === 'vision-y') $('#target-y-output').textContent = Number(target.value).toFixed(2);
  if (target.dataset?.visionLabMin !== undefined || target.dataset?.visionLabMax !== undefined) {
    const isMin = target.dataset.visionLabMin !== undefined;
    const ch = Number(isMin ? target.dataset.visionLabMin : target.dataset.visionLabMax);
    const { color, min, max } = currentLabRange(state);
    const val = Math.max(0, Math.min(255, Number(target.value) || 0));
    if (isMin) { min[ch] = val; if (min[ch] > max[ch]) max[ch] = min[ch]; }
    else { max[ch] = val; if (max[ch] < min[ch]) min[ch] = max[ch]; }
    state.labValues = { ...state.labValues, [color]: { min, max } };
    const read = root.querySelector(`[data-vision-lab-read="${ch}"]`);
    if (read) read.textContent = `${min[ch]} – ${max[ch]}`;
    const pairMin = root.querySelector(`[data-vision-lab-min="${ch}"]`);
    const pairMax = root.querySelector(`[data-vision-lab-max="${ch}"]`);
    if (pairMin) pairMin.value = min[ch];
    if (pairMax) pairMax.value = max[ch];
    scheduleVisionLabSync();
  }
  if (target.dataset?.visionHead) {
    const axis = target.dataset.visionHead;
    const val = Math.max(500, Math.min(2500, Math.round(Number(target.value) || 1500)));
    state[axis === 'pan' ? 'headPan' : 'headTilt'] = val;
    const out = $(`#vision-head-${axis}-val`);
    if (out) out.textContent = String(val);
  }
  if (target.id === 'calibration-samples') state.calibrationSamples = Number(target.value);
  // Servo Workspace drafts are kept across re-renders (validated when sent).
  if (target.dataset?.wsField && target.dataset.wsField !== 'mode') setWorkspaceField(state.servoWorkspace, target.dataset.wsField, target.value);
  if (target.dataset?.wsPulse !== undefined) setPerIdPulse(state.servoWorkspace, Number(target.dataset.wsPulse), target.value);
  // Mode 2: typed X/Y (Manual) and the threshold are kept across re-renders.
  if (state.page === 'control' && state.robotMode === 2) {
    if ((target.id === 'mode-target-x' || target.id === 'mode-target-y') && !target.readOnly) {
      const x = $('#mode-target-x')?.value, y = $('#mode-target-y')?.value;
      ballSelection.type(x === '' ? NaN : Number(x), y === '' ? NaN : Number(y)); syncBallApply();
    }
    if (target.id === 'mode-threshold') {
      state.visionDraft = { ...state.visionDraft, threshold: target.value };
      const label = $('#m2-threshold-val');
      if (label && Number.isFinite(Number(target.value))) label.textContent = Number(target.value).toFixed(2);
    }
  }
  // Mode 4 threshold: kept across re-renders; Apply updates without a re-render (keeps focus).
  if (state.page === 'control' && state.robotMode === 4 && target.id === 'line-threshold') {
    lineSelection.setThreshold(target.value);
    const label = $('#m4-threshold-val');
    if (label && Number.isFinite(Number(target.value))) label.textContent = Number(target.value).toFixed(2);
    syncLineApply();
  }
  // Mode 5: keep threshold slider and manual X/Y coordinates synced with the pin overlay.
  if (state.page === 'control' && state.robotMode === 5) {
    if (target.id === 'mode-threshold') {
      const val = Number(target.value);
      if (Number.isFinite(val)) {
        state.visionDraft = { ...(state.visionDraft || { x: 0.5, y: 0.5 }), threshold: val };
        const label = $('#m5-threshold-val'); if (label) label.textContent = val.toFixed(2);
      }
    }
    if (target.id === 'mode-target-x' || target.id === 'mode-target-y') {
      const x = Number($('#mode-target-x')?.value), y = Number($('#mode-target-y')?.value);
      if (Number.isFinite(x) && Number.isFinite(y) && x >= 0 && x <= 1 && y >= 0 && y <= 1) {
        state.visionDraft = { ...(state.visionDraft || { threshold: 0.3 }), x, y, picked: true };
        syncMode5Pin(x, y);
      }
    }
  }
  // Camera form: remember the choice so a re-render shows it, not the saved value.
  if (target.dataset?.cameraField) state.camera = updateDraft(state.camera, target.dataset.cameraField, target.value);
  // Walking speed slider and number box mirror each other; the number box is what Save sends.
  if (target.dataset?.actionDurationRange) {
    const name = target.dataset.actionDurationRange, box = document.querySelector(`[data-action-duration="${CSS.escape(name)}"]`);
    if (box) box.value = target.value;
    state.joystickTiming.drafts = { ...state.joystickTiming.drafts, [name]: Number(target.value) };
  }
  if (target.dataset?.actionDuration) { const range = document.querySelector(`[data-action-duration-range="${CSS.escape(target.dataset.actionDuration)}"]`); if (range && target.value !== '') range.value = target.value; }
  if (target.dataset?.actionDuration) { state.joystickTiming.drafts = { ...state.joystickTiming.drafts, [target.dataset.actionDuration]: target.value === '' ? NaN : Number(target.value) }; }
  // Pose Designer: editor values stay in state; the paired number/slider follows without a re-render.
  if (target.dataset?.jcPulseRange !== undefined || target.dataset?.jcPulse !== undefined) {
    const pulse = Math.max(0, Math.min(1000, Math.round(Number(target.value) || 0)));
    state.jointCalibration = { ...(state.jointCalibration || freshJointCalibration()), pulse };
    const pair = target.dataset.jcPulseRange !== undefined ? $('#jc-pulse-input') : $('#jc-pulse-range');
    if (pair && target.value !== '') pair.value = String(pulse);
  }
  if (target.dataset?.spDuration !== undefined) {
    const durationMs = Math.max(100, Math.min(30000, Math.round(Number(target.value) || 3000)));
    state.standPitch = { ...(state.standPitch || freshStandPitchCalibration()), durationMs };
  }
  if (target.dataset?.jointMoveSlider) {
    const id = Number(target.dataset.jointMoveSlider);
    const val = String(Math.round(Number(target.value)));
    const out = root.querySelector(`[data-pose-measured="${id}"]`);
    if (out) { if (out.tagName === 'INPUT') out.value = val; else out.textContent = val; }
  }
  if (target.dataset?.poseName !== undefined) poseDesigner.setName(target.value);
  if (target.dataset?.poseNextLabel !== undefined) poseDesigner.setNextFrameLabel(target.value);
  if (target.dataset?.poseFrameLabel !== undefined) poseDesigner.setFrameLabel(Number(target.dataset.poseFrameLabel), target.value);
  if (target.dataset?.posePulse || target.dataset?.poseSlider) {
    const id = Number(target.dataset.posePulse || target.dataset.poseSlider);
    poseDesigner.setDraft(id, target.value);
    const pair = target.dataset.posePulse ? $(`[data-pose-slider="${id}"]`) : $(`#pose-pulse-${id}`);
    if (pair && target.value !== '') pair.value = target.value;
  }
  if (target.id === 'action-repeats') state.repeats = Math.max(1, Math.min(20, Number(target.value) || 1));
  if (target.id === 'component-search') $$('.component-card').forEach(card => { card.hidden = !card.textContent.toLowerCase().includes(target.value.toLowerCase()); });
  if (target.id === 'action-search' || target.id === 'catalog-search') {
    const id = target.id, cursor = target.selectionStart;
    state[id === 'action-search' ? 'actionSearch' : 'catalogSearch'] = target.value; render();
    $(`#${id}`).focus(); $(`#${id}`).setSelectionRange(cursor, cursor);
  }
});
document.addEventListener('change', event => {
  if (event.target.dataset?.sequenceTimes !== undefined) { storeSequence(setTimes(state.sequence, Number(event.target.dataset.sequenceTimes), event.target.value)); return; }
  // Demo only: make the capture that completes the six slightly tilted (shows the redo flow).
  if (event.target.id === 'demo-tilt-capture' && state.demo) { state.calibrationDemoTilt = event.target.checked; state.demoClient.command('DemoTiltNextSet', [event.target.checked]).catch(failure); return; }
  if (event.target.id === 'action-sort') { state.librarySort = event.target.value; render(); return; }
  if (event.target.id === 'servo-select') { state.selectedServo = Number(event.target.value); state.servoDraft = null; render(); }
  if (event.target.dataset?.wsField === 'mode') { setWorkspaceField(state.servoWorkspace, 'mode', event.target.value); render(); return; }
  if (event.target.id === 'step-size') state.stepSize = event.target.value;
  if (event.target.dataset?.ikSpeedRange) { event.target.blur(); return; }
  if (event.target.dataset?.visionDetectColor !== undefined) { state.visionStudio.detectColor = event.target.value; state.visionStudio.detection = null; return; }
  if (event.target.dataset?.visionHead) { moveVisionHead(event.target.dataset.visionHead, event.target.value); return; }
  if (event.target.dataset?.jcPulseRange !== undefined || event.target.dataset?.jcPulse !== undefined) {
    previewJointCalPulse(event.target.value);
    return;
  }
  if (event.target.dataset?.jointTestJog !== undefined) {
    state.jointTest = { ...state.jointTest, jogMode: event.target.checked };
    render();
    return;
  }
  if (event.target.dataset?.jointMoveSlider || event.target.dataset?.jointMoveInput) {
    const id = Number(event.target.dataset.jointMoveSlider || event.target.dataset.jointMoveInput);
    const ctx = event.target.dataset.jointMoveContext;
    const raw = event.target.value;
    if (raw === '' || !Number.isFinite(Number(raw))) return;
    const val = Number(raw);
    if (ctx === 'pose-designer') poseDesigner.setServoPulse(id, val, { liveOnly: true });
    else moveJointTestServo(id, val);
    return;
  }
  // Pose Designer: committed values re-render (validation marks, timeline checks, unsaved tag).
  if (event.target.dataset?.poseGroupAll) { poseDesigner.setGroupSelected(event.target.dataset.poseGroupAll, event.target.checked); return; }
  if (event.target.dataset?.poseServo) poseDesigner.toggleServo(Number(event.target.dataset.poseServo), event.target.checked);
  if (event.target.dataset?.poseReleaseMode !== undefined) { poseDesigner.setReleaseMode(event.target.checked); return; }
  if (event.target.dataset?.poseMirrorToggle !== undefined) { poseDesigner.setPairMode(event.target.checked ? 'mirror' : 'off'); return; }
  if (event.target.dataset?.poseJogMode !== undefined) {
    const on = event.target.checked;
    poseDesigner.setJogMode(on);
    if (on && active() && !state.demo) {
      (async () => {
        const cfg = state.poseDesigner?.config;
        const releasedIds = cfg ? cfg.servos.map(s => s.id).filter(id => state.poseDesigner.torque?.[id] === 'released') : [];
        if (releasedIds.length && hasCommand(state.catalog, 'HoldBusServoIDs', state.hardware)) {
          try {
            await command('HoldBusServoIDs', releasedIds);
            const torque = { ...state.poseDesigner.torque };
            for (const id of releasedIds) torque[id] = 'held';
            state.poseDesigner = { ...state.poseDesigner, torque, diagramAction: 'held' };
            scheduleHeldDiagramClear();
            render();
          } catch { /* refreshPositions still runs */ }
        }
        await poseDesigner.refreshPositions({ silent: true, domOnly: true });
      })().catch(() => {});
    }
    return;
  }
  if (event.target.dataset?.poseSelectAll !== undefined) {
    if (event.target.checked) poseDesigner.selectGroup('all'); else poseDesigner.clearSelection();
    return;
  }
  if (event.target.dataset?.poseAutosync !== undefined) poseDesigner.setAutoApply(event.target.checked);
  if (event.target.dataset?.poseFramePos !== undefined) {
    poseDesigner.moveFrameTo(Number(event.target.dataset.poseFramePos), Number(event.target.value));
    if (state.poseDesigner.savedName) savePoseLabels(state.poseDesigner.savedName, state.poseDesigner.project.frames);
    return;
  }
  if (event.target.dataset?.poseName !== undefined) {
    setTimeout(() => { if (poseDesignerOpen() && !state.busy) render(); }, 0);
    return;
  }
  if (event.target.dataset?.poseFrameLabel !== undefined) {
    if (state.poseDesigner.savedName) savePoseLabels(state.poseDesigner.savedName, state.poseDesigner.project.frames);
    return;
  }
  if (event.target.dataset?.poseDuration) {
    poseDesigner.setDuration(Number(event.target.dataset.poseDuration), event.target.value);
    setTimeout(() => { if (poseDesignerOpen() && !state.busy) render(); }, 0);
    return;
  }
  if (event.target.dataset?.posePulse || event.target.dataset?.poseSlider) {
    poseDesigner.commitDraft(Number(event.target.dataset.posePulse || event.target.dataset.poseSlider));
    setTimeout(() => { if (poseDesignerOpen() && !state.busy) render(); }, 0);
    return;
  }
  if (event.target.dataset?.poseName !== undefined) render();
  if (event.target.id === 'mode-lab-color') { state.labColor = event.target.value; render(); }
  if (event.target.name === 'board-channel') state.board.draft = event.target.value;
  // Mode 2 method / color: only while stopped (ballSelection refuses and re-renders otherwise).
  if (event.target.name === 'ball-method') { if (!ballSelection.setMethod(event.target.value)) render(); }
  if (event.target.name === 'ball-color') { if (!ballSelection.setColor(event.target.value)) render(); }
  // Source picked: show "Not saved yet" at once (number fields wait for the next render).
  if (event.target.id === 'camera-source') { state.camera = updateDraft(state.camera, 'backend', event.target.value); render(); }
  if (event.target.id === 'behavior-mode') { if (state.modeOwned) { toast('Stop the current behavior before choosing another.'); event.target.value = state.behaviorMode; } else state.behaviorMode = Number(event.target.value); }
  if (event.target.id === 'auto-standup') { toggleAutoStandUpNow(event.target.checked).catch(failure); }
});
document.addEventListener('submit', event => {
  const form = event.target; if (form.id === 'editor-form') return;
  if (form.id === 'api-session-form') {
    // The secret goes straight to the session controller; the field is cleared
    // at once and the value is never put in state, the activity log or a toast.
    event.preventDefault();
    const input = $('#api-session-password'); const secret = input?.value || ''; if (input) input.value = '';
    if (!secret) { toast('Enter the API V2 login secret.'); return; }
    apiSession.login(secret).catch(failure);
    return;
  }
  if (!['servo-count-form', 'camera-config-form', 'ai-key-form', 'servo-id-form'].includes(form.id)) return;
  event.preventDefault();
  if (form.id === 'servo-count-form') {
    const count = Number($('#servo-count-setting').value);
    if (!Number.isInteger(count) || count < 1 || count > 253) { toast('Enter a whole number from 1 to 253.', 'error'); return; }
    runWrite('Servo count', async () => {
      const saved = await command('SetServoCount', [count]);
      state.servoCount = Number.isInteger(saved?.servo_count) ? saved.servo_count : count;
      state.hardware = await command('GetHardwareConfig'); state.selectedServo = 1; state.positions = [];
      servoPoller.reset(); // Status reads the new ID list (1 … count) from now on
      pruneSelection(state.servoWorkspace, state.hardware?.servo_count);
    }, { message: `Servo count saved. Status now reads IDs 1–${count}.` });
  }
  if (form.id === 'servo-id-form') {
    const current = idFromInput($('#setup-current-id')?.value), next = idFromInput($('#setup-new-id')?.value);
    runWrite('Set servo ID', async () => {
      const outcome = await servoSetup.setId(next, current);
      if (outcome?.kind !== 'verified') throw new Error(outcome?.text || 'The ID was not changed.');
    }, { message: 'Servo ID change verified by the robot.' });
  }
  if (form.id === 'camera-config-form') saveCameraSettings();
  if (form.id === 'ai-key-form') {
    const llm = $('#llm-key').value, vllm = $('#vllm-key').value;
    if (!llm && !vllm) { toast('Enter at least one new key.'); return; }
    runWrite('AI key settings', async guard => { if (llm) { await command('SetLLMKey', [llm]); guard(); } if (vllm) await command('SetVLLMKey', [vllm]); }, { message: 'Entered keys updated.' });
  }
});
// Remember whether the Walking speed panel is open, so re-rendering keeps it open.
document.addEventListener('toggle', event => {
  if (event.target.id === 'walking-speed-panel') state.joystickTiming.open = event.target.open;
}, true);
window.addEventListener('popstate', () => { const route = routeFromPath(location.pathname); navigate(route.page, false, route.tab); });
// Keyboard shortcuts. While Manual PC is started:
//   W / S = forward / backward, A / D = rotate, Shift+A / Shift+D = shift sideways (body)
//   Arrow keys = head (gradual while held), Home = center head
// Body and head keys work at the same time. Auto-repeated keydown events are ignored.
const typingTarget = target => target.closest?.('input,select,textarea,[contenteditable]');
document.addEventListener('keydown', event => {
  // Typing, open dialogs and browser shortcuts never drive the robot.
  if (event.ctrlKey || event.metaKey || event.altKey || document.querySelector('dialog[open]') || typingTarget(event.target)) { releaseMovement(); return; }
  const head = headDirection(event.key);
  // Stop arrows/Home from scrolling the page, including their auto-repeat events.
  if (manualPC(state) && (head || event.key === 'Home')) event.preventDefault();
  if (event.repeat) return;
  if (event.key === ' ' && active()) { event.preventDefault(); stopAction(); return; }
  if (event.key === '/' && state.page === 'overview') { event.preventDefault(); $('#component-search')?.focus(); return; }
  if (!manualPC(state)) return;
  if (head) { heldHeadKey = event.key; headControl.start(head); return; }
  if (event.key === 'Home') { centerHeadNow(); return; }
  const kb = findKeybindByCode(state.controlKeybinds, event.code);
  if (kb && active() && !state.busy && !state.recoveryLock) {
    event.preventDefault();
    runKeybindAction(kb).catch(failure);
    return;
  }
  if (event.key === 'Shift' && heldCode && !state.busy) { heldMovement.setDirection(movementDirection(heldCode, true)); updateHeldStatus(); return; }
  const direction = movementDirection(event.code, event.shiftKey);
  if (!direction || !active() || state.busy || (!state.demo && !hasCommand(state.catalog, 'KeepMoving', state.hardware) && !hasCommand(state.catalog, 'StartPCMovement', state.hardware))) return;
  event.preventDefault(); heldCode = event.code; heldMovement.setDirection(direction); syncButtons(); updateHeldStatus();
});
document.addEventListener('keyup', event => {
  // Release only what this key was holding, so the head and body stay independent.
  if (event.code === heldCode) { event.preventDefault(); heldCode = null; heldMovement.stop(); updateHeldStatus(); }
  else if (event.key === heldHeadKey) { event.preventDefault(); heldHeadKey = null; headControl.stop(); }
  else if (event.key === 'Shift' && heldCode) { heldMovement.setDirection(movementDirection(heldCode)); updateHeldStatus(); }
});
document.addEventListener('pointerdown', event => {
  const walkBtn = event.target.closest('[data-op="walk"]');
  if (walkBtn && !walkBtn.disabled && manualPC(state) && active() && !state.busy && (event.pointerType !== 'mouse' || event.button === 0)) {
    if (state.demo || hasCommand(state.catalog, 'KeepMoving', state.hardware) || hasCommand(state.catalog, 'StartPCMovement', state.hardware)) {
      event.preventDefault();
      walkBtn.setPointerCapture?.(event.pointerId);
      heldPadButton = walkBtn;
      heldMovement.setDirection(walkBtn.dataset.direction);
      syncButtons();
      updateHeldStatus();
      return;
    }
  }
  const button = event.target.closest('[data-head]');
  if (button && !button.disabled && manualPC(state)) {
    event.preventDefault(); button.setPointerCapture?.(event.pointerId); headControl.start(button.dataset.head); return;
  }
  const visionStage = event.target.closest('[data-vision-stage]');
  if (visionStage && state.page === 'vision' && state.visionStudio.eyedropper) {
    event.preventDefault();
    sampleVisionEyedropper(event).catch(failure);
    return;
  }
  const view = event.target.closest('[data-camera-target]');
  // Mode 2: a click only counts after Select ball (Manual); it picks a draft point, nothing is sent.
  if (view && state.page === 'control' && state.robotMode === 2) {
    if (!state.ballSelection?.armed) return;
    const image = $('#camera-feed');
    const point = clickToPoint(view.getBoundingClientRect(), image?.naturalWidth || 0, image?.naturalHeight || 0, event.clientX, event.clientY);
    if (point) { event.preventDefault(); ballSelection.pick(point); }
    return;
  }
  // Mode 4: a click only counts after Select line; it picks ONE draft point, nothing is sent.
  if (view && state.page === 'control' && state.robotMode === 4) {
    if (!state.lineSelection?.armed) return;
    const image = $('#camera-feed');
    const point = clickToPoint(view.getBoundingClientRect(), image?.naturalWidth || 0, image?.naturalHeight || 0, event.clientX, event.clientY);
    if (point) { event.preventDefault(); lineSelection.pick(point); }
    return;
  }
  if (view && state.page==='control' && state.controlRunning && [2,5].includes(state.robotMode)) {
    const image = $('#camera-feed') || view;
    const rect = image.getBoundingClientRect();
    const scale = image.naturalWidth ? Math.min(rect.width/image.naturalWidth, rect.height/image.naturalHeight) : 1;
    const width = image.naturalWidth ? image.naturalWidth*scale : rect.width;
    const height = image.naturalHeight ? image.naturalHeight*scale : rect.height;
    const x = (event.clientX-rect.left-(rect.width-width)/2)/width;
    const y = (event.clientY-rect.top-(rect.height-height)/2)/height;
    if (x<0 || x>1 || y<0 || y>1) return;
    const fx = Number(x.toFixed(2)), fy = Number(y.toFixed(2));
    if ($('#mode-target-x')) $('#mode-target-x').value = fx.toFixed(2);
    if ($('#mode-target-y')) $('#mode-target-y').value = fy.toFixed(2);
    if (state.robotMode === 5) {
      state.visionDraft = { ...(state.visionDraft || { threshold: 0.3 }), x: fx, y: fy, picked: true };
      syncMode5Pin(fx, fy);
    }
  }
});
function syncMode5Pin(x, y) {
  const cx = (x * 100).toFixed(2), cy = (y * 100).toFixed(2);
  const svg = $('.m5-pin-overlay');
  if (svg) svg.classList.remove('hidden');
  const h = $('#m5-pin-h'); if (h) { h.setAttribute('y1', cy); h.setAttribute('y2', cy); }
  const v = $('#m5-pin-v'); if (v) { v.setAttribute('x1', cx); v.setAttribute('x2', cx); }
  const ring = $('#m5-pin-ring'); if (ring) { ring.setAttribute('cx', cx); ring.setAttribute('cy', cy); }
  const dot = $('#m5-pin-dot'); if (dot) { dot.setAttribute('cx', cx); dot.setAttribute('cy', cy); }
  const coord = $('#m5-coord'); if (coord) coord.textContent = `(${x.toFixed(2)}, ${y.toFixed(2)})`;
  const chip = $('#m5-camera-chip');
  if (chip && !(Array.isArray(state.pickedColor) && state.pickedColor.length >= 3)) {
    chip.textContent = `Point (${x.toFixed(2)}, ${y.toFixed(2)}) · press Start tracking`;
  }
}
document.addEventListener('pointermove', event => {
  if (state.page !== 'vision') return;
  const stage = event.target.closest('[data-vision-stage]');
  if (!stage) return;
  const rect = stage.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  const x = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
  const y = Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height));
  state.visionStudio.cursor = { x, y };
  const label = $('#vision-cursor-coord');
  if (label) label.textContent = `(${x.toFixed(2)}, ${y.toFixed(2)})`;
});
document.addEventListener('pointerup', () => { headControl.stop(); releasePadWalk(); });
document.addEventListener('pointercancel', () => { headControl.stop(); releasePadWalk(); });
document.addEventListener('lostpointercapture', () => { headControl.stop(); releasePadWalk(); });
window.addEventListener('blur', releaseMovement);
document.addEventListener('visibilitychange', () => { if (document.hidden) releaseMovement(); else servoPoller.sync(); });
document.addEventListener('focusin', event => { if (event.target.closest('input,select,textarea,[contenteditable],dialog')) releaseMovement(); });
window.addEventListener('pagehide', () => {
  const token = heldMovement.token;
  if (token && !state.demo && state.robot) fetch(`/api/robots/${encodeURIComponent(state.robot.id)}/manual-movement`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: useContinuousIK() ? 'ik-stop' : 'stop', token }), keepalive: true }).catch(() => {});
  releaseMovement(); stopVisionLoops(); stopHeartbeat(); clearInterval(telemetryTimer); clearInterval(registryTimer); clearInterval(calibrationTimer); clearInterval(joystickTimer); servoPoller.reset();
  v2.dispose(); // stops V2 state/command polling (reads only)
});

// Application startup. Loading a page does not select or move a physical robot.
async function init() {
  // Old addresses (for example /sensors) are replaced by their current address.
  const current = pathFor(state.page, currentTab(state.page));
  if (location.pathname !== current && location.pathname !== '/index.html') history.replaceState({}, '', current);
  render();
  // The same-origin gateway says in /api/health whether it offers the localhost
  // automatic browser session (V2_BROWSER_AUTO_LOCALHOST). If it does, the page
  // signs in to API V2 by itself; if not (default), session recovery runs only
  // when the user opened the API V2 session controls before, otherwise this
  // sends nothing and the page stays on V1.
  const health = requestApi('/api/health');
  const autoSession = await health.then(value => value?.v2BrowserAutoSession === true, () => false);
  await apiSession.start({ autoSession }).catch(() => {});
  const results = await Promise.allSettled([health, requestApi('/api/commands'), v2.listRobots()]);
  state.gateway = results[0].status === 'fulfilled';
  if (results[1].status === 'fulfilled') state.catalog = results[1].value.commands || [];
  if (results[2].status === 'fulfilled') state.robots = results[2].value.robots || [];
  render();
  // Start on the Connect screen when nothing is selected yet (no robot, no demo).
  if (state.gateway && !state.robot && !state.demo && !$('#connection-dialog').open) openConnections().catch(() => {});
  telemetryTimer = setInterval(() => { if (!document.hidden && !state.busy) telemetry().catch(() => {}); }, 2500);
  registryTimer = setInterval(() => { if (!document.hidden) registry().catch(() => {}); }, 10000);
}
init().catch(failure);
