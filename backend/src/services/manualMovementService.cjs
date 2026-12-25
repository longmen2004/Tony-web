const { AppError } = require('../domain/errors.cjs');
const { standAfterAction, runWhenIdle, runCommandWhenIdle } = require('./actionSequence.cjs');
const { validateCommand } = require('../domain/validateCommand.cjs');
const { PC_MOVEMENT_RULES } = require('../domain/commands/pcMovement.cjs');
const { keyboardTiming, profilesFor, sameFactor } = require('./keyboardTiming.cjs');

// POST /api/robots/:id/manual-movement
//
// Speed of held keys and movement buttons = the shared "Walking speed" durations
// (the gamepad's GetJoystickMovementTiming), turned into the Pi's keyboard timing
// factor. See keyboardTiming.cjs for the rule and its limits.
//
// Held keys (Manual PC):  start -> renew every 400 ms -> stop
//   New key press: read the saved duration and the robot's current factor (read-only).
//   If the factor must change, wait until the robot is idle (the previous press may
//   still be standing), SetMovementTiming, then StartPCMovement(direction, 'normal',
//   token). Shift pressed or released while holding: same token, new direction, same
//   factor. The Pi plays the gait transitions and finishes with stand_slow by itself,
//   and stops on its own if renewals stop arriving (1800 ms lease). This service sends
//   NO RunActionFrom and NO stand, and never retries an uncertain request.
//
// One click on a movement button (Manual PC):  step
//   RunActionWithSpeed(action, factor). The Pi plays the action, then stand_slow, and
//   reports progress in GetPCMovementStatus. This service polls that status until
//   active:false and reports the Pi's error, if any.
//
// Run one action for a chosen duration (Manual PC):  duration
//   ActionForDuration(action, seconds) is sent ONCE. The Pi plays the action once,
//   scaled to that time (gait start/end and stand_slow are extra, outside it).
//   The reply means "scheduled": the page polls GetPCMovementStatus for progress.
//   No stand is added here and nothing is retried after a failure or timeout.
//
// Action library playback:  play
//   Runs one named action with RunActionFrom, then stand_slow (unchanged).
//
// Speed profiles:  saveTiming(profiles)
//   Stops movement, waits until the Pi is idle, then SetMovementTiming.

// The one action file each movement button plays (stored in ActionGroups on the Pi).
const STEP_ACTIONS = {
  forward: 'go_forward_one_small_step', backward: 'back_one_step',
  rotate_left: 'turn_left_small_step', rotate_right: 'turn_right_small_step',
  shift_left: 'left_move', shift_right: 'right_move'
};

// Map UI/PC movement direction names onto Continuous IK KeepMoving directions.
const IK_DIRECTIONS = {
  forward: 'forward',
  backward: 'backward',
  rotate_left: 'turn_left',
  rotate_right: 'turn_right',
  shift_left: 'move_left',
  shift_right: 'move_right',
  turn_left: 'turn_left',
  turn_right: 'turn_right',
  move_left: 'move_left',
  move_right: 'move_right'
};

// Joint-position reads ask every servo over the same bus the walking gait writes to,
// so they can delay gait frames. They are refused while a key press is walking and
// while Gamepad control runs (joystick.service plays its gait on the same bus).
const BUS_READS_PAUSED_WHILE_WALKING = ['GetBusServosPulse'];
// A press counts as walking until this long after its last start/renewal: the Pi lease
// (1.8 s) has then run out, so a press that was never stopped cannot block reads forever.
const WALKING_GRACE_MS = 3000;

// trace (optional): called once per held-key start/renew/stop with its timing, for the
// live walking investigation (MOVEMENT_TRACE in config.cjs). It never changes behavior.
function createManualMovementService({ commandService, wait = ms => new Promise(resolve => setTimeout(resolve, ms)), idleTimeoutMs = 20000, stepTimeoutMs = 130000, standOptions = {}, now = () => Date.now(), trace = null }) {
  const send = (robotId, method, params = []) => commandService.sendCommand(robotId, method, params);
  const cancelledTokens = new Map(); // "robot:token" -> expiry time; a released key cannot start later
  const playSessions = new Map();    // robotId -> action-library playback session
  const stepSessions = new Map();    // robotId -> { token, sent } for one movement-button click
  const durationSessions = new Map(); // robotId -> { token } of the last Run once request
  const keyPresses = new Map();      // robotId -> { token, timing, seenAt, ik? } of the held key press
  const ikSessions = new Set();      // robotId currently prepared or walking with Continuous IK

  function rememberCancelled(robotId, token) {
    const now = Date.now();
    for (const [key, until] of cancelledTokens) if (until < now) cancelledTokens.delete(key);
    cancelledTokens.set(robotId + ':' + token, now + 30000);
  }
  const isCancelled = (robotId, token) => (cancelledTokens.get(robotId + ':' + token) || 0) > Date.now();

  // Show the Pi's own reason ("Stop joystick.service before PC movement") instead of
  // a generic "Robot rejected ..." message.
  function explain(error) {
    if (error.code === 'ROBOT_REJECTED' && error.details?.reason) {
      return new AppError('ROBOT_REJECTED', error.details.reason, error.status, error.details);
    }
    return error;
  }

  async function status(robotId) { return send(robotId, 'GetPCMovementStatus'); }

  // Wait until the Pi reports active:false (gait finished and stand_slow done).
  async function waitForIdle(robotId, cancelled = () => false, timeoutMs = idleTimeoutMs) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const current = await status(robotId);
      if (!current.active) return current;
      if (cancelled()) return current;
      if (Date.now() > deadline) throw new AppError('PC_MOVEMENT_STILL_ACTIVE', 'The robot is still finishing its movement. Wait, then try again.', 504);
      await wait(200);
    }
  }

  // The gateway lock answers ROBOT_BUSY *before* sending anything (for example while a
  // head step is in flight), so retrying that answer is safe. Any other failure,
  // including an uncertain timeout, is never retried.
  async function sendMotion(robotId, method, params) {
    for (let attempt = 0; ; attempt++) {
      try { return await send(robotId, method, params); }
      catch (error) {
        if (error.code !== 'ROBOT_BUSY' || attempt >= 10) throw explain(error);
        await wait(50);
      }
    }
  }

  // All three profiles carry the same factor (keyboardTiming.cjs), so any name works.
  const KEYBOARD_PROFILE = 'normal';
  const startOnce = (robotId, direction, token) => sendMotion(robotId, 'StartPCMovement', [direction, KEYBOARD_PROFILE, token]);

  // The keyboard timing for one direction, from the shared Walking speed (read-only).
  // No saved duration = nothing is started (the speed would be unknown).
  async function walkingTiming(robotId, direction) {
    const durations = await send(robotId, 'GetJoystickMovementTiming').catch(error => {
      throw new AppError('WALKING_SPEED_UNAVAILABLE', 'Walking speed could not be read, so nothing was started: ' + (explain(error).message), 502);
    });
    const timing = keyboardTiming(durations, direction);
    if (!timing) throw new AppError('WALKING_SPEED_UNAVAILABLE', 'The robot did not report a walking speed for ' + direction + ', so nothing was started.', 502);
    return timing;
  }

  // Put the keyboard factor on the robot, if it is not there already. The robot only
  // accepts a new factor while idle, so wait for the previous movement to finish.
  // Returns false if the key was released meanwhile (then nothing is changed).
  async function useFactor(robotId, timing, cancelled) {
    const current = await send(robotId, 'GetMovementTiming');
    if (sameFactor(current?.profiles, timing.factor)) return true;
    await waitForIdle(robotId, cancelled);
    if (cancelled()) return false;
    const profiles = profilesFor(timing.factor);
    validateCommand('SetMovementTiming', [profiles]);
    await sendMotion(robotId, 'SetMovementTiming', [profiles]); // a failure is thrown, never retried
    return !cancelled();
  }

  async function start(robotId, { token, direction }) {
    if (!PC_MOVEMENT_RULES.directions.includes(direction)) {
      throw new AppError('INVALID_PARAMS', 'Choose a supported direction.');
    }
    if (isCancelled(robotId, token)) throw new AppError('MOVEMENT_CANCELLED', 'This movement was already released.', 409);
    const cancelled = () => isCancelled(robotId, token);

    // Same key press, new direction (Shift pressed or released while holding): the
    // robot keeps the factor this press started with (it cannot change while moving).
    const held = keyPresses.get(robotId);
    if (held?.token === token) {
      held.seenAt = now();
      return { active: true, timing: { ...held.timing, direction, kept: true }, status: await startOnce(robotId, direction, token) };
    }

    // New key press: use the saved Walking speed for this direction.
    const timing = await walkingTiming(robotId, direction);
    if (cancelled()) return { stopped: true };
    if (!await useFactor(robotId, timing, cancelled)) return { stopped: true };
    keyPresses.set(robotId, { token, timing, seenAt: now() });
    try { return { active: true, timing, status: await startOnce(robotId, direction, token) }; }
    catch (error) {
      // The previous key press may still be finishing its gait and standing, and the
      // Pi definitely refused (nothing moved). Wait for idle, or for this key's
      // release, then try once more. Uncertain failures are thrown, never retried.
      if (cancelled()) return { stopped: true }; // released while starting
      if (!/busy or stopping/i.test(error.message)) { keyPresses.delete(robotId); throw error; }
    }
    await waitForIdle(robotId, cancelled);
    if (cancelled()) return { stopped: true };
    return { active: true, timing, status: await startOnce(robotId, direction, token) };
  }

  async function renew(robotId, token) {
    try {
      const status = await send(robotId, 'RenewPCMovement', [token]);
      const held = keyPresses.get(robotId);
      if (held?.token === token) held.seenAt = now();
      return { active: true, status };
    }
    catch (error) {
      // If the Pi's worker failed, its status holds the real reason.
      const reason = await status(robotId).then(s => s.error).catch(() => null);
      if (reason) throw new AppError('PC_MOVEMENT_ERROR', 'Movement stopped by the robot: ' + reason, 409);
      throw explain(error);
    }
  }

  async function stop(robotId, token) {
    rememberCancelled(robotId, token);
    if (keyPresses.get(robotId)?.token === token) keyPresses.delete(robotId);
    const step = stepSessions.get(robotId);
    if (step?.token === token) {
      // Not sent yet: the step sees the cancellation and never starts.
      // Sent: the Pi finishes the current segment, then stands by itself.
      if (step.sent) await send(robotId, 'StopPCMovement', []).catch(error => { throw explain(error); });
      return { stopping: true };
    }
    const play = playSessions.get(robotId);
    if (play?.token === token) return stopPlay(robotId, play);
    // A Run once action runs under the Pi's own internal token: stop "any" session.
    if (durationSessions.get(robotId)?.token === token) {
      return { stopping: true, status: await send(robotId, 'StopPCMovement', []).catch(error => { throw explain(error); }) };
    }
    // Stop acknowledgement means "requested". The Pi finishes the gait and stands.
    return { stopping: true, status: await send(robotId, 'StopPCMovement', [token]).catch(error => { throw explain(error); }) };
  }

  // ---- Continuous IK walking (PrepareContinuousMovement / KeepMoving / StopMovement) ----
  async function ikPrepare(robotId) {
    ikSessions.add(robotId);
    try {
      const status = await sendMotion(robotId, 'PrepareContinuousMovement', []);
      return { prepared: true, engine: 'ik_gait', status };
    } catch (error) {
      ikSessions.delete(robotId);
      throw explain(error);
    }
  }

  async function ikKeep(robotId, { token, direction, speed }) {
    const ikDirection = Object.hasOwn(IK_DIRECTIONS, direction) ? IK_DIRECTIONS[direction] : null;
    if (!ikDirection) {
      throw new AppError('INVALID_PARAMS', 'Choose a supported direction.');
    }
    if (typeof speed !== 'number' || !Number.isFinite(speed) || speed < PC_MOVEMENT_RULES.continuousSpeed.min || speed > PC_MOVEMENT_RULES.continuousSpeed.max) {
      throw new AppError('INVALID_PARAMS', `Continuous IK speed must be a number from ${PC_MOVEMENT_RULES.continuousSpeed.min} to ${PC_MOVEMENT_RULES.continuousSpeed.max}.`);
    }
    if (isCancelled(robotId, token)) return { stopped: true, engine: 'ik_gait' };
    ikSessions.add(robotId);
    if (speed > 0) keyPresses.set(robotId, { token, ik: true, direction: ikDirection, speed, seenAt: now() });
    else if (keyPresses.get(robotId)?.token === token) keyPresses.delete(robotId);
    try {
      const status = await send(robotId, 'KeepMoving', [ikDirection, speed]);
      const held = keyPresses.get(robotId);
      if (held?.token === token) held.seenAt = now();
      return { active: speed > 0, engine: 'ik_gait', direction: ikDirection, speed, status };
    } catch (error) {
      const transient = ['ROBOT_TIMEOUT', 'ROBOT_UNREACHABLE', 'ROBOT_HTTP_ERROR', 'ROBOT_BUSY'].includes(error.code);
      if (!transient && keyPresses.get(robotId)?.token === token) keyPresses.delete(robotId);
      throw explain(error);
    }
  }

  async function ikStop(robotId, token) {
    rememberCancelled(robotId, token);
    if (keyPresses.get(robotId)?.token === token) keyPresses.delete(robotId);
    ikSessions.delete(robotId);
    const status = await send(robotId, 'StopMovement', []).catch(error => { throw explain(error); });
    return { stopping: true, engine: 'ik_gait', status };
  }

  // Used by Stop / mode switch / Gamepad / Reset: stop any PC session and wait until
  // the Pi reports active:false. Reports the Pi's error if that session failed.
  async function stopAll(robotId) {
    const hadIK = ikSessions.has(robotId) || !!keyPresses.get(robotId)?.ik;
    keyPresses.delete(robotId);
    ikSessions.delete(robotId);
    if (hadIK) await send(robotId, 'StopMovement', []).catch(() => {});
    const play = playSessions.get(robotId);
    if (play) await stopPlay(robotId, play);
    const before = await status(robotId);
    if (!before.active) return { idle: true };
    await send(robotId, 'StopPCMovement', []);
    const after = await waitForIdle(robotId);
    if (after.error) throw new AppError('PC_MOVEMENT_ERROR', 'PC movement stopped with an error: ' + after.error + '. Check the robot.', 502);
    return { idle: true };
  }

  // ---- One movement-button click: RunActionWithSpeed with the Walking speed factor ----
  async function step(robotId, { token, direction }) {
    if (!Object.hasOwn(STEP_ACTIONS, direction)) {
      throw new AppError('INVALID_PARAMS', 'Choose a supported direction.');
    }
    if (isCancelled(robotId, token)) throw new AppError('MOVEMENT_CANCELLED', 'This movement was already stopped.', 409);
    if (stepSessions.has(robotId)) throw new AppError('ROBOT_BUSY', 'A movement button action is already running.', 409);
    const session = { token, sent: false };
    stepSessions.set(robotId, session);
    try {
      // Same speed as the held key for this direction (shared Walking speed).
      const timing = await walkingTiming(robotId, direction);
      const multiplier = timing.factor;
      const params = [STEP_ACTIONS[direction], multiplier, 1, 'ActionGroups'];
      validateCommand('RunActionWithSpeed', params); // also checks the Pi's reply is in range
      try { await sendMotion(robotId, 'RunActionWithSpeed', params); }
      catch (error) {
        // Only a definite "busy or stopping" refusal (nothing moved) waits and tries once more.
        if (!/busy or stopping/i.test(error.message)) throw error;
        await waitForIdle(robotId, () => isCancelled(robotId, token));
        if (isCancelled(robotId, token)) return { stopped: true };
        await sendMotion(robotId, 'RunActionWithSpeed', params);
      }
      session.sent = true;
      if (isCancelled(robotId, token)) await send(robotId, 'StopPCMovement', []); // stopped while starting
      // Acknowledgement is not completion: poll until the Pi has finished and stood up.
      const final = await waitForIdle(robotId, () => false, stepTimeoutMs);
      if (final.error) throw new AppError('PC_MOVEMENT_ERROR', 'Movement stopped by the robot: ' + final.error, 502);
      return { finished: true, action: params[0], multiplier, timing, stopped: isCancelled(robotId, token) };
    } finally {
      if (stepSessions.get(robotId) === session) stepSessions.delete(robotId);
    }
  }

  // ---- Run one action for a duration: ActionForDuration, sent once ----
  async function duration(robotId, { token, actionName, seconds }) {
    validateCommand('ActionForDuration', [actionName, seconds]); // name, 0.1-120 s, forward 0.5-3
    if (isCancelled(robotId, token)) throw new AppError('MOVEMENT_CANCELLED', 'This action was already stopped.', 409);
    durationSessions.set(robotId, { token });
    // sendMotion only repeats the gateway's own ROBOT_BUSY answer (nothing was sent).
    const status = await sendMotion(robotId, 'ActionForDuration', [actionName, seconds]);
    // Stop pressed while the request was on its way: stop it now (the Pi stands by itself).
    if (isCancelled(robotId, token)) { await send(robotId, 'StopPCMovement', []); return { scheduled: true, stopped: true, status }; }
    return { scheduled: true, status };
  }

  // ---- Speed profiles: stop, wait for idle, then save ----
  async function saveTiming(robotId, profiles) {
    validateCommand('SetMovementTiming', [profiles]); // range 0.85-3.0 and slow >= normal >= fast
    await stopAll(robotId);
    try { return await sendMotion(robotId, 'SetMovementTiming', [profiles]); }
    catch (error) { throw explain(error); }
  }

  // ---- Action library playback (RunActionFrom / PlayUserAction, then stand_slow) ----
  async function stopPlay(robotId, session) {
    if (session.stopping) return session.stopping;
    session.cancelled = true;
    session.stopping = (async () => {
      try {
        if (session.userAction) await Promise.allSettled([send(robotId, 'StopUserAction', []), send(robotId, 'StopActionGroup', ['stopActionGroup'])]);
        else await send(robotId, 'StopActionGroup', ['stopActionGroup']);
        await Promise.allSettled([session.start]);
        await standAfterAction(commandService, robotId, standOptions);
        return { stopped: true, standingRequested: true };
      } finally { if (playSessions.get(robotId) === session) playSessions.delete(robotId); }
    })();
    return session.stopping;
  }

  async function play(robotId, { token, library, actionName, times, standAfter = false }) {
    validateCommand('RunActionFrom', [library, actionName, times]);
    if (times < 1 || times > 20) throw new AppError('INVALID_PARAMS', 'Playback repetitions must be from 1 to 20.');
    if (isCancelled(robotId, token)) throw new AppError('MOVEMENT_CANCELLED', 'This movement was already released.', 409);
    if (playSessions.has(robotId)) throw new AppError('ROBOT_BUSY', 'An action is already playing or stopping.', 409);
    const session = { token, cancelled: false };
    playSessions.set(robotId, session);
    session.start = runWhenIdle(commandService, robotId, [library, actionName, times], { ...standOptions, cancelled: () => session.cancelled });
    try {
      await session.start;
      if (session.cancelled) { await session.stopping; return { stopped: true }; }
      if (standAfter && actionName !== 'stand_slow') {
        await standAfterAction(commandService, robotId, { ...standOptions, cancelled: () => session.cancelled });
        return { standingRequested: true, action: actionName };
      }
      return { standingRequested: false, action: actionName };
    } catch (error) {
      if (session.stopping) { await session.stopping.catch(() => {}); throw error; }
      // A failed action is stopped without adding another movement (no stand).
      await Promise.allSettled([send(robotId, 'StopActionGroup', ['stopActionGroup']), send(robotId, 'StopBusServo', ['stopAction'])]);
      throw error;
    } finally {
      if (playSessions.get(robotId) === session && !session.stopping) playSessions.delete(robotId);
    }
  }

  async function playUser(robotId, { token, actionName, standAfter = false }) {
    validateCommand('PlayUserAction', [actionName, 1]);
    if (isCancelled(robotId, token)) throw new AppError('MOVEMENT_CANCELLED', 'This movement was already released.', 409);
    if (playSessions.has(robotId)) throw new AppError('ROBOT_BUSY', 'An action is already playing or stopping.', 409);
    const session = { token, cancelled: false, userAction: true };
    playSessions.set(robotId, session);
    session.start = runCommandWhenIdle(commandService, robotId, 'PlayUserAction', [actionName, 1], { ...standOptions, cancelled: () => session.cancelled });
    try {
      await session.start;
      if (session.cancelled) { await session.stopping; return { stopped: true }; }
      if (standAfter) {
        await standAfterAction(commandService, robotId, { ...standOptions, cancelled: () => session.cancelled });
        return { standingRequested: true, action: actionName };
      }
      return { standingRequested: false, action: actionName };
    } catch (error) {
      if (session.stopping) { await session.stopping.catch(() => {}); throw error; }
      await Promise.allSettled([send(robotId, 'StopUserAction', []), send(robotId, 'StopActionGroup', ['stopActionGroup']), send(robotId, 'StopBusServo', ['stopAction'])]);
      throw error;
    } finally {
      if (playSessions.get(robotId) === session && !session.stopping) playSessions.delete(robotId);
    }
  }

  // Held-key requests, timed for the trace: arrival gap since the previous request of the
  // same press (a browser/network stall shows here) and the time spent answering it.
  const lastArrival = new Map(); // token -> time the previous start/renew/stop arrived
  async function traced(robotId, body, run) {
    if (!trace || !['start', 'renew', 'stop', 'ik-keep', 'ik-stop'].includes(body.action)) return run();
    const arrived = now();
    const gapMs = lastArrival.has(body.token) ? arrived - lastArrival.get(body.token) : null;
    if (body.action === 'stop' || body.action === 'ik-stop') lastArrival.delete(body.token); else lastArrival.set(body.token, arrived);
    if (lastArrival.size > 50) lastArrival.delete(lastArrival.keys().next().value);
    const event = { at: new Date(arrived).toISOString(), robotId, action: body.action, token: body.token.slice(0, 8), direction: body.direction, gapMs };
    try {
      const result = await run();
      trace({ ...event, ms: now() - arrived, ok: true, stopped: result?.stopped || undefined });
      return result;
    } catch (error) {
      trace({ ...event, ms: now() - arrived, ok: false, code: error.code, message: error.message });
      throw error;
    }
  }

  async function handle(robotId, body) {
    const { action, token } = body;
    const allowed = ['action', 'token', 'direction', 'library', 'actionName', 'times', 'seconds'];
    if (action === 'ik-keep') allowed.push('speed');
    if (!['start', 'renew', 'stop', 'step', 'play', 'play-user', 'duration', 'ik-prepare', 'ik-keep', 'ik-stop'].includes(action) || typeof token !== 'string' || !PC_MOVEMENT_RULES.token.test(token)) {
      throw new AppError('INVALID_PARAMS', 'Use start, renew, stop, step, play, play-user, duration, ik-prepare, ik-keep or ik-stop with an 8-80 character movement token.');
    }
    if (Object.keys(body).some(key => !allowed.includes(key))) throw new AppError('INVALID_PARAMS', 'Unknown movement field.');
    if (action === 'start') return traced(robotId, body, () => start(robotId, body));
    if (action === 'renew') return traced(robotId, body, () => renew(robotId, token));
    if (action === 'stop') return traced(robotId, body, () => stop(robotId, token));
    if (action === 'ik-prepare') return ikPrepare(robotId);
    if (action === 'ik-keep') return traced(robotId, body, () => ikKeep(robotId, body));
    if (action === 'ik-stop') return traced(robotId, body, () => ikStop(robotId, token));
    if (action === 'step') return step(robotId, body);
    if (action === 'duration') return duration(robotId, body);
    if (action === 'play-user') return playUser(robotId, body);
    return play(robotId, body);
  }

  // Gateway shutdown: ask the Pi to stop. Its lease would stop the walk anyway.
  async function close() {
    await Promise.allSettled([...playSessions].map(([id, session]) => stopPlay(id, session)));
  }
  // Gamepad control (joystick.service) walks by itself; controlService marks it on/off.
  const gamepads = new Set();
  function setGamepad(robotId, running) { if (running) gamepads.add(robotId); else gamepads.delete(robotId); }
  // Can the body be walking on this robot right now (held key started/renewed recently,
  // or Gamepad control running)?
  function isWalking(robotId) {
    const held = keyPresses.get(robotId);
    return gamepads.has(robotId) || (!!held && now() - held.seenAt < WALKING_GRACE_MS);
  }
  // Refuse a joint-position read while walking (nothing is sent to the robot).
  function checkBusRead(robotId, method) {
    if (BUS_READS_PAUSED_WHILE_WALKING.includes(method) && isWalking(robotId)) {
      throw new AppError('MOTION_ACTIVE', 'Joint position reads wait while the robot walks: they share the servo bus with the gait.', 409);
    }
  }
  return { handle, close, stopAll, status, saveTiming, isWalking, checkBusRead, setGamepad };
}

module.exports = { createManualMovementService };
