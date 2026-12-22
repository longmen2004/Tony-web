const { AppError } = require('../domain/errors.cjs');
const { runWhenIdle } = require('./actionSequence.cjs');

// Handles POST /api/robots/:id/control with one of four actions:
//   start   - stop whatever is running, then load and start ONE selected mode
//   stop    - stop every task (mode function, gamepad service, actions, held movement)
//   reset   - stop, then request stand_slow; the AUTO stand up setting is preserved
//   restart - stop (best effort), then restart only the robot program service
//
// Race rules (the reason this file has maps of promises):
//   * Stop / Reset / Restart cancel a start that is still in progress.
//   * A second Stop while another stop-like action is running waits for it
//     instead of failing, so double-clicking Stop is harmless.
//   * Start is refused while a stop-like action is still finishing.
function createControlService({ commandService, manualMovement, programService }) {
  const pendingStarts = new Map(); // robotId -> Promise of a start that has not finished
  const stopping = new Map();      // robotId -> Promise of a running stop / reset / restart
  const revisions = new Map();     // robotId -> number; changing it cancels a pending start
  const send = (id, method, params = []) => commandService.sendCommand(id, method, params);

  // Ask every part of the robot program to stop. Each step is attempted even if an
  // earlier step fails, then the failures are reported together.
  async function stopEverything(id) {
    const failed = [];
    async function attempt(label, step) {
      try { await step(); }
      catch (error) {
        // No SSH configuration means this gateway can neither start nor stop the
        // gamepad service. That is reported by program-status, not as a stop failure.
        if (label === 'gamepad service' && error.code === 'PROGRAM_CONTROL_UNAVAILABLE') return;
        // Older Pi services may not implement StopJoystickMode; ignore method-not-found
        // so normal Stop still succeeds cleanly.
        if (label === 'StopJoystickMode' && error.code === 'ROBOT_METHOD_MISSING') return;
        failed.push(label);
      }
    }
    // 1. Halt quickly and in parallel. The gamepad runs in its own process
    //    (joystick.service), so StopFunc alone cannot stop it.
    await Promise.all([
      attempt('gamepad service', () => programService.run(id, 'pauseGamepad')),
      attempt('StopJoystickMode', () => send(id, 'StopJoystickMode')),
      attempt('StopFunc', () => send(id, 'StopFunc')),
      attempt('StopActionGroup', () => send(id, 'StopActionGroup', ['stopActionGroup']))
    ]);
    // The gamepad no longer walks (or its stop failed and was reported): joint reads may run again.
    if (!failed.includes('gamepad service') && !failed.includes('StopJoystickMode')) manualMovement.setGamepad?.(id, false);
    // 2. A held/one-click movement session stops its action and then requests
    //    stand_slow. This runs AFTER StopActionGroup so nothing cancels the stand.
    await attempt('manual movement', () => manualMovement.stopAll(id));
    // 3. Unload the mode function last.
    await attempt('UnloadFunc', () => send(id, 'UnloadFunc'));
    if (failed.length) {
      throw new AppError('STOP_UNCONFIRMED', `Stop could not be confirmed for: ${failed.join(', ')}. Check the robot.`, 502);
    }
    return { stopped: true };
  }

  // Cancel a pending start, stop everything, and stop again once that start settles
  // (its last request may have reached the robot after the first stop).
  async function cancelAndStop(id) {
    revisions.set(id, (revisions.get(id) || 0) + 1);
    const pendingStart = pendingStarts.get(id);
    await stopEverything(id);
    if (pendingStart) { await pendingStart.catch(() => {}); await stopEverything(id); }
  }

  async function reset(id) {
    // Remember AUTO stand up first. If it cannot be read, reset still continues.
    let recovery = null;
    try { recovery = await send(id, 'GetAutoStandUpStatus'); } catch { recovery = null; }
    await cancelAndStop(id);
    // The SDK can consume an idle cooperative-stop flag without moving. The
    // second accepted stand runs after that flag and any prior action settle.
    await runWhenIdle(commandService, id, ['ActionGroups', 'stand_slow', 1]);
    await runWhenIdle(commandService, id, ['ActionGroups', 'stand_slow', 1]);
    if (recovery && typeof recovery.enabled === 'boolean') {
      const after = await send(id, 'GetAutoStandUpStatus').catch(() => null);
      if (!after || after.enabled !== recovery.enabled) await send(id, 'SetAutoStandUp', [recovery.enabled]);
    }
    return { reset: true, standingRequested: true, autoStandUp: recovery ? !!recovery.enabled : null };
  }

  async function restart(id) {
    // A hung program may not answer stop requests; restarting is the way out,
    // so a failed stop must not block it. Only tonypi.service is restarted:
    // the Raspberry Pi itself keeps running.
    try { await cancelAndStop(id); } catch { /* restart below replaces the program anyway */ }
    await programService.run(id, 'restart');
    return { restarting: true };
  }

  async function start(id, mode, method) {
    const revision = revisions.get(id) || 0;
    const guard = () => {
      if ((revisions.get(id) || 0) !== revision) throw new AppError('COMMAND_CANCELLED', 'Mode start cancelled by Stop.', 409);
    };
    const gamepad = mode === 1 && method === 'gamepad';
    const work = (async () => {
      try {
        await stopEverything(id); guard();
        if (gamepad) {
          // Marked before starting: joint reads must not hit the bus while it walks.
          manualMovement.setGamepad?.(id, true);
          await send(id, 'StartJoystickMode'); guard();
          return { started: true, mode, method: 'gamepad' };
        }
        await send(id, 'LoadFunc', [mode]); guard();
        await send(id, 'StartFunc'); guard();
        return { started: true, mode, method: mode === 1 ? method : null };
      } catch (error) {
        // Never leave a half-started mode running.
        await stopEverything(id).catch(() => {});
        throw error;
      }
    })();
    pendingStarts.set(id, work);
    try { return await work; }
    finally { if (pendingStarts.get(id) === work) pendingStarts.delete(id); }
  }

  // Reboots the whole Raspberry Pi. Movement and modes are stopped first so the robot
  // is not walking when the program disappears; like restart, a hung program that cannot
  // confirm the stop does not prevent the reboot.
  async function reboot(id) {
    try { await cancelAndStop(id); } catch { /* the reboot ends every task anyway */ }
    await programService.run(id, 'reboot');
    return { rebooting: true };
  }

  async function handle(id, body) {
    const { action, mode, method } = body;
    if (Object.keys(body).some(key => !['action', 'mode', 'method'].includes(key)) || !['start', 'stop', 'reset', 'restart', 'reboot'].includes(action)) {
      throw new AppError('INVALID_PARAMS', 'Invalid control action.');
    }
    if (action === 'start' && (!Number.isInteger(mode) || mode < 1 || mode > 18 || (mode === 1 && !['pc', 'gamepad'].includes(method)))) {
      throw new AppError('INVALID_PARAMS', 'Choose one of the 18 modes and a valid control method.');
    }

    const running = stopping.get(id);
    if (action === 'start') {
      if (running || pendingStarts.has(id)) throw new AppError('ROBOT_BUSY', 'Another control operation is finishing.', 409);
      return start(id, mode, method);
    }
    if (running) {
      if (action !== 'stop') throw new AppError('ROBOT_BUSY', 'Another control operation is finishing.', 409);
      // Join the operation already stopping the robot. If it failed, try once more.
      try { await running; return { stopped: true }; }
      catch {
        if (stopping.get(id) === running) stopping.delete(id); // never re-join a failed stop
        return handle(id, body);
      }
    }

    const work = action === 'stop' ? cancelAndStop(id).then(() => ({ stopped: true }))
      : action === 'reset' ? reset(id)
      : action === 'reboot' ? reboot(id)
      : restart(id);
    stopping.set(id, work);
    try { return await work; }
    finally { if (stopping.get(id) === work) stopping.delete(id); }
  }

  return { handle };
}

module.exports = { createControlService };
