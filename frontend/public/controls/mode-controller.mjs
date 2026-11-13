import { requestApi, safeCameraUrl, esc } from '../ui-core.mjs';
import { recoveryModesText } from './recovery-monitor.mjs';
import { applyBlocker, selectedPoint } from './ball-selection.mjs';

// Robot-mode operations for the Control page: select, Start, Stop, Reset,
// AUTO stand up and Restart program. The page layout lives in pages/control.mjs;
// this file only changes `state` and talks to the gateway.
//
// Rules from the approved design:
//   * Selecting a mode never starts it. If something is running, it is stopped first.
//   * Start is the only way to run a mode.
//   * Stop always works, even while another request is still in progress.
//   * Reset keeps the AUTO stand up setting; Restart restarts only the robot program
//     (Settings → Board connection); Reboot system (Control page) restarts the whole Pi.
//
// `ctx` is supplied by app.js (and by the tests), so this file has no hidden globals.
export function createModeController(ctx) {
  const {
    state, command, runWrite, render, toast, openEditor, releaseBody, stopHead,
    centerHead, stopHeartbeat, startHeartbeat,
    closeEditor = () => document.querySelector('#editor-dialog')?.close(),
    // Fall recovery (Modes 1 and 2): a pending "Continue?" approval no longer counts after this.
    invalidateRecovery = () => {},
    // Restart program accepted: the board connection, servo setup and joystick state
    // the page knew about are out of date (app.js clears them).
    restarted = () => {},
    // Mode 2 ball selection (controls/ball-selection.mjs): forget the draft point/candidate
    // whenever the running session ends or changes, and after a successful Apply.
    invalidateSelection = () => {}, selectionApplied = () => {},
    // Mode 4 line selection (controls/line-selection.mjs): forget the draft point and the
    // applied line colour whenever the running session ends or changes.
    invalidateLine = () => {},
    // Optional API V2 Mode Session hooks (app.js wires them to the V2 bridge).
    // startSession({ mode, method, v1Start }) starts the selected mode;
    // stopSession({ v1Stop }) stops the running mode before a mode switch.
    // Each resolves only after the robot confirmed the new state, and calls the
    // given V1 function itself when V2 cannot be used. Left out (tests, demo):
    // the V1 /control request is sent directly, exactly as before.
    startSession = null, stopSession = null,
    // readSession() reads the robot's own mode lifecycle (read-only) and resolves
    // { session } where session is { loaded_mode_id, running, phase } or null
    // ("not known"). Left out (tests, demo, V1): sync() does nothing.
    readSession = null,
    now = () => Date.now(),
    readNumber = id => Number(document.querySelector(`#${id}`)?.value),
    api = requestApi
  } = ctx;
  let switching = false; // true while a mode switch is waiting for its Stop request

  // One request to POST /control. Demo mode simulates the same steps in the browser.
  async function controlRequest(action, extra = {}) {
    if (state.demo) {
      const recovery = state.recovery?.enabled;
      await command('StopFunc'); await command('StopActionGroup', ['stopActionGroup']); await command('UnloadFunc');
      if (action === 'start') { await command('LoadFunc', [extra.mode]); await command('StartFunc'); }
      if (action === 'reset') await command('RunActionFrom', ['ActionGroups', 'stand_slow', 1]);
      return { autoStandUp: recovery ?? null, ...extra };
    }
    return api(`/api/robots/${encodeURIComponent(state.robot.id)}/control`, {
      method: 'POST', timeout: 150000, body: JSON.stringify({ action, ...extra })
    });
  }

  // Start the selected mode, and stop the running mode before a mode switch.
  // These two (and only these) may go through API V2. Demo mode always uses V1.
  // Stop Task / Reset (stand_slow), Restart and Reboot always use V1 /control.
  function startRequest(mode, method) {
    const v1Start = () => controlRequest('start', { mode, method });
    return state.demo || !startSession ? v1Start() : startSession({ mode, method, v1Start });
  }
  function switchStopRequest() {
    const v1Stop = () => controlRequest('stop');
    return state.demo || !stopSession ? v1Stop() : stopSession({ v1Stop });
  }

  // Stop local activity immediately (keys, head buttons, heartbeat). This does not
  // wait for the network, so the following Stop request is sent without delay.
  function pause() {
    invalidateRecovery(); // Stop, Reset, Restart, mode/tab change and Start all come through here
    invalidateSelection(); // a Mode 2 point picked before this belongs to an old session
    invalidateLine();      // a Mode 4 line point / colour belongs to an old session too
    releaseBody();
    stopHead();
    stopHeartbeat();
    state.controlRunning = false;
    state.modeOwned = false;
    state.modeInputUnknown = false;
  }

  // Match the page to the robot's own mode lifecycle (page opened, robot
  // selected, Refresh). Read-only: it never sends Start, Stop or a heartbeat.
  //   active + running -> show that mode running. The read does not say which
  //     Mode 1 input method is in use, so the page keeps its method only if it
  //     started this same Mode 1 run itself; otherwise state.modeInputUnknown
  //     keeps Manual PC / Gamepad controls off until the user stops the mode.
  //   idle             -> forget a stale local "running" (nothing is sent).
  //   anything else, a failed read, or no V2 -> the page keeps its own state.
  // The answer is ignored if anything else happened meanwhile (a write, a mode
  // switch, another robot).
  async function sync() {
    if (state.demo || !readSession || !state.robot || state.busy || switching) return false;
    const robotId = state.robot.id, revision = state.revision;
    let session = null;
    try { session = (await readSession())?.session ?? null; } catch { session = null; }
    if (!session || state.demo || state.robot?.id !== robotId || state.revision !== revision || state.busy || switching) return false;
    const idle = session.phase === 'idle' && session.running === false && session.loaded_mode_id === null;
    const active = session.phase === 'active' && session.running === true && Number.isInteger(session.loaded_mode_id);
    if (idle) {
      if (!state.controlRunning && !state.modeOwned && !state.modeInputUnknown) return false;
      invalidateRecovery(); invalidateSelection(); invalidateLine();
      stopHeartbeat();
      state.controlRunning = false; state.modeOwned = false; state.modeInputUnknown = false;
      return true;
    }
    if (!active) return false;
    const mode = session.loaded_mode_id;
    // This page's own run of the same mode: nothing new to learn.
    if (state.controlRunning && state.robotMode === mode) return false;
    invalidateSelection(); invalidateLine(); // points picked for another selection
    state.robotMode = mode; state.behaviorMode = mode; state.controlRunning = true;
    // Not started by this page: no heartbeat ownership, and for Mode 1 the
    // input method is unknown.
    stopHeartbeat(); state.modeOwned = false;
    state.modeInputUnknown = mode === 1;
    return true;
  }

  // While a function runs, the robot's stream shows that function's processed output.
  async function cameraForMode() {
    if (!state.demo) {
      const links = await command('GetCameraStreamUrl');
      const url = safeCameraUrl(links?.stream_url, state.robot.ip);
      if (!url) throw new Error('The robot returned an invalid camera address.');
      state.streamUrl = url;
    }
    state.preview = true; state.cameraError = false;
  }

  // Reads program and physical-gamepad status (SSH on the gateway; simulated in demo).
  async function status() {
    if (state.demo) {
      state.programStatus = { program: 'active', gamepadService: state.controlRunning && state.robotMode === 1 && state.controlMethod === 'gamepad' ? 'active' : 'inactive', gamepadConnected: true, gamepadName: 'Demo physical gamepad' };
    } else state.programStatus = await api(`/api/robots/${encodeURIComponent(state.robot.id)}/program-status`);
    return state.programStatus;
  }

  async function stop() {
    pause();
    // The user-facing Stop Task button also settles the robot into stand_slow.
    // Keep internal mode switching on the plain `stop` action below so selecting
    // another mode does not introduce an unnecessary posture movement.
    await runWrite('Stop mode', async () => {
      const result = await controlRequest('reset');
      // reset preserves AUTO stand up. null means the gateway could not read it,
      // so retain the last value shown by the page.
      if (typeof result.autoStandUp === 'boolean') state.recovery = { ...state.recovery, enabled: result.autoStandUp };
      if (state.programStatus) state.programStatus = { ...state.programStatus, gamepadService: 'inactive' };
    }, { stop: true, message: 'Task stopped; stand_slow requested.' });
  }

  // Sidebar click or Manual PC / Gamepad tab click. Changes the selection only.
  async function select(id, method = state.controlMethod) {
    if (!Number.isInteger(id) || id < 1 || id > 18 || !['pc', 'gamepad'].includes(method)) return;
    if (switching) { toast('The previous mode is still stopping.'); return; }
    const change = () => {
      state.robotMode = id; state.controlMethod = method;
      state.visionDraft = { x: .5, y: .5, threshold: .3 }; state.pickedColor = null;
      render();
    };
    const somethingRunning = state.controlRunning || state.modeOwned || state.busy || state.programStatus?.gamepadService === 'active';
    if (!somethingRunning) { pause(); change(); }
    else {
      // Stop the current task first. If Stop cannot be confirmed, keep the old
      // selection so the screen never hides a task that may still be running.
      switching = true;
      pause();
      try {
        await runWrite('Switch mode', async () => { await switchStopRequest(); change(); },
          { stop: true, message: 'Previous task stopped. Press Start to run the selected mode.' });
      } finally { switching = false; }
    }
    if (state.robot) status().then(() => { if (state.page === 'control' && !state.busy) render(); }).catch(() => {});
  }

  async function start() {
    if (state.controlRunning) return;
    pause();
    await runWrite('Start mode', async guard => {
      const mode = state.robotMode, method = state.controlMethod;
      await startRequest(mode, method); guard();
      state.controlRunning = true; state.modeOwned = true; state.behaviorMode = mode;
      startHeartbeat(); // the robot stops a function that receives no heartbeat
      // The mode is running now. The steps below only improve the view, so a
      // failure becomes a warning instead of reporting that Start failed.
      const warnings = [];
      if (mode === 1 && method === 'pc') { await centerHead().catch(error => warnings.push(`Head centering: ${error.message}`)); guard(); }
      await cameraForMode().catch(error => { state.cameraError = true; warnings.push(error.message); }); guard();
      if (mode === 9) await loadLAB().catch(error => warnings.push(`LAB profiles: ${error.message}`));
      await status().catch(() => {});
      warnings.forEach(text => toast(text, 'error'));
    }, { message: state.robotMode === 4
      ? 'Mode 4 started. It only opens camera processing and waits for line selection; the robot does not walk yet. Press Select line.'
      : state.robotMode === 6
        ? 'Face detection started. Watch the camera and the robot; Mode 6 has no fall recovery.'
        : state.robotMode === 7
          ? 'AprilTag mode started. Show one tag (ID 1, 2 or 3) to the camera; Mode 7 has no fall recovery.'
          : state.robotMode === 8
            ? 'Transport started. The robot moves by itself and may repeat; supervise it. Mode 8 has no fall recovery.'
            : 'Mode started. The camera shows its output.' });
  }

  // The AUTO stand up switch always asks before changing.
  function confirmAuto() {
    if (!state.recovery) { toast('AUTO stand up status is unavailable.'); return; }
    const enabled = !state.recovery.enabled;
    releaseBody(); stopHead();
    openEditor(`${enabled ? 'Enable' : 'Disable'} AUTO stand up?`,
      `<p>${enabled ? 'The robot may stand up automatically after a detected fall.' : 'Automatic fall recovery will be disabled.'} The current mode keeps running.</p><p class="muted">Covers (as reported by the robot): ${esc(recoveryModesText(state.recovery) || 'none')}.</p><div class="dialog-footer"><button class="button" type="button" data-close-dialog>Cancel</button><button class="button primary" type="submit">Confirm</button></div>`,
      async () => {
        closeEditor();
        await runWrite('AUTO stand up', async () => {
          if (!enabled) invalidateRecovery(); // turning AUTO off cancels a pending approval
          state.recovery = await command('SetAutoStandUp', [enabled]);
        },
          { message: `AUTO stand up ${enabled ? 'enabled' : 'disabled'}.` });
      });
  }

  async function reset() {
    pause();
    await runWrite('Reset robot', async () => {
      const result = await controlRequest('reset');
      // null means the gateway could not read the setting; keep what we know.
      if (typeof result.autoStandUp === 'boolean') state.recovery = { ...state.recovery, enabled: result.autoStandUp };
      if (state.programStatus) state.programStatus = { ...state.programStatus, gamepadService: 'inactive' };
    }, { stop: true, message: 'Tasks stopped; stand_slow requested. AUTO stand up setting kept.' });
  }

  // Restarts only the robot application (tonypi.service), never the Raspberry Pi.
  function confirmRestart() {
    releaseBody(); stopHead();
    openEditor('Restart robot program?',
      '<p>The active mode stops and the robot application (TonyPi) restarts. The joystick service is stopped; it starts again, with the saved board connection, the next time you start Gamepad control. The Raspberry Pi itself stays on. Reconnect when the program is ready.</p><div class="dialog-footer"><button class="button" type="button" data-close-dialog>Cancel</button><button class="button primary" type="submit">Restart program</button></div>',
      async () => {
        closeEditor();
        pause();
        await runWrite('Restart program', async () => {
          await controlRequest('restart');
          restarted();
          state.preview = false; state.streamUrl = null; state.cameraAttempted = true;
          state.positions = []; state.imu = null; state.recovery = null; state.programStatus = null;
        }, { stop: true, message: 'Program restart accepted. Reconnect the robot when it is ready.' });
      });
  }

  // Control page "Reboot system": reboots the whole Raspberry Pi (replaces the separate
  // Reset robot / Restart program buttons there). Always asks first.
  function confirmReboot() {
    releaseBody(); stopHead();
    openEditor('Reboot the whole system?',
      '<p>Every mode and movement stops, then the Raspberry Pi restarts. The robot is offline for about a minute and the camera stops.</p><p><strong>Hold or support the robot first:</strong> while the Pi restarts nothing controls the servos, so the robot may sag or fall.</p><p>The page finds the robot again when it is back. Press Start to run a mode after that.</p><div class="dialog-footer"><button class="button" type="button" data-close-dialog>Cancel</button><button class="button primary" type="submit">Reboot system</button></div>',
      async () => {
        closeEditor();
        pause();
        await runWrite('Reboot system', async () => {
          await controlRequest('reboot');
          restarted();
          state.preview = false; state.streamUrl = null; state.cameraAttempted = true;
          state.positions = []; state.imu = null; state.recovery = null; state.programStatus = null;
        }, { stop: true, message: 'Reboot accepted. The robot is offline for about a minute; reconnect when it is back.' });
      });
  }

  async function loadLAB() {
    const raw = await command('GetLABValue');
    const data = raw?.color_range || raw;
    state.labValues = Object.fromEntries(Object.entries(data || {}).filter(([, value]) =>
      Array.isArray(value?.min) && value.min.length === 3 && Array.isArray(value?.max) && value.max.length === 3));
    if (!state.labValues[state.labColor]) state.labColor = Object.keys(state.labValues)[0] || 'red';
  }

  // Mode-specific settings. Only settings with reliable API acknowledgements are offered:
  // tracking target for modes 2 and 5, LAB profiles for mode 9 (see mode-settings.mjs).
  // Mode 2 sends the point picked with Manual / Automatic selection (never a default);
  // Mode 5 reads its fields exactly as before.
  async function applyTarget() {
    if (![2, 5].includes(state.robotMode) || !state.controlRunning) return;
    if (state.robotMode === 2) return applyBallTarget();
    const point = [readNumber('mode-target-x'), readNumber('mode-target-y')];
    const threshold = readNumber('mode-threshold');
    if (![...point, threshold].every(value => Number.isFinite(value) && value >= 0 && value <= 1)) { toast('Target values must be from 0 to 1.', 'error'); return; }
    return runWrite('Tracking target', async guard => {
      await command('SetPoint', [state.robotMode, point]); guard();
      await command('SetThreshold', [state.robotMode, threshold]); guard();
      state.visionDraft = { x: point[0], y: point[1], threshold };
      state.pickedColor = await command('GetRGBValue', [state.robotMode]);
    });
  }

  async function applyBallTarget() {
    const problem = applyBlocker(state, now());
    if (problem) { toast(problem, 'error'); render(); return; }
    const picked = selectedPoint(state.ballSelection, now());
    const point = [picked.x, picked.y];
    const threshold = readNumber('mode-threshold');
    if (![...point, threshold].every(value => Number.isFinite(value) && value >= 0 && value <= 1)) { toast('Target values must be from 0 to 1.', 'error'); return; }
    const session = state.ballSelection.session;
    return runWrite('Ball target', async guard => {
      if (state.ballSelection?.session !== session) throw Object.assign(new Error('The selection changed. Pick the ball again.'), { code: 'COMMAND_CANCELLED' });
      await command('SetPoint', [2, point]); guard();
      await command('SetThreshold', [2, threshold]); guard();
      state.visionDraft = { x: point[0], y: point[1], threshold };
      selectionApplied(point);
      state.pickedColor = await command('GetRGBValue', [2]);
    }, { message: 'Ball target sent. Watch the robot; Stop is at the top of the page.' });
  }

  async function operation(op) {
    switch (op) {
      case 'mode-start': return start();
      case 'mode-stop': return stop();
      case 'mode-reset': return reset();
      case 'confirm-auto': return confirmAuto();
      case 'confirm-restart': return confirmRestart();
      case 'confirm-reboot': return confirmReboot();
      case 'program-status': try { await sync(); await status(); render(); } catch (error) { toast(error.message, 'error'); } return;
      case 'mode-lab-load': return runWrite('Read LAB profiles', loadLAB);
      case 'mode-target': return applyTarget();
      case 'mode-lab-apply': {
        if (state.robotMode !== 9 || !state.controlRunning) return;
        const min = [0, 1, 2].map(i => readNumber(`lab-min-${i}`));
        const max = [0, 1, 2].map(i => readNumber(`lab-max-${i}`));
        return runWrite('LAB preview', async () => { await command('SetLABValue', [{ color: state.labColor, min, max }]); state.labValues[state.labColor] = { min, max }; });
      }
      case 'mode-lab-save':
        if (state.robotMode === 9 && state.controlRunning) return runWrite('Save color profiles', () => command('SaveLABValue', ['']));
    }
  }

  return { operation, select, start, stop, reset, status, sync };
}

// Operations handled by this controller (app.js forwards these data-op values here).
export const modeOperations = ['mode-start', 'mode-stop', 'mode-reset', 'confirm-auto', 'confirm-restart', 'confirm-reboot', 'program-status', 'mode-target', 'mode-lab-load', 'mode-lab-apply', 'mode-lab-save'];
