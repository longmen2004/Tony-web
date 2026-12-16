const { AppError } = require('../domain/errors.cjs');
const { validateCommand } = require('../domain/validateCommand.cjs');
const { SERVO_STATUS_RULES } = require('../domain/commands/servoStatus.cjs');

// Servo status on the Pi's bus controller (pi_pc_movement/SERVO_STATUS_API.md).
//
// POST /api/robots/:id/servo-status  { ids: [1, 2, ...] }
//   Measured positions (not the last commanded target) with GetBusServosStatus.
//   The Pi reads IDs one after another inside a 3-second budget, so this service:
//     * sends batches of at most 16 IDs,
//     * re-reads IDs the Pi skipped (batch_deadline_exceeded) in small batches of 4,
//       at most twice (reads only; nothing moves),
//     * keeps one result per ID, so one missing servo never hides the others.
//   One read per robot at a time: a second request for the same IDs joins the
//   running one, anything else answers ROBOT_BUSY (nothing sent).
//
// POST /api/robots/:id/servo-setup
//   { action: 'diagnose', confirmSingleServo: true }
//   { action: 'set-id', oldId, newId, confirmSingleServo: true }
//   Checked here, before the Pi is asked: the isolation confirmation is exactly
//   true and the ACTIVE board connection is USB (GetBoardCommunication). The Pi
//   still re-reads the current ID and preserves the other settings itself.
//   SetBusServoID is sent once and never retried, whatever happens.

const BATCH = 16;        // IDs per normal read (the Pi accepts up to 32)
const RETRY_BATCH = 4;   // IDs per re-read of skipped IDs
const RETRY_ROUNDS = 2;  // bounded: skipped IDs are re-read at most twice
const SKIPPED = 'batch_deadline_exceeded';

function chunks(list, size) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

// One Pi entry -> what the page shows for that ID.
function entryState(entry) {
  if (entry?.responding === true && Number.isInteger(entry.position_ticks)) return 'ok';
  const error = typeof entry?.error === 'string' ? entry.error : '';
  if (error.startsWith(SKIPPED)) return 'skipped';
  if (/^timeout/i.test(error)) return 'no_response';
  return error ? 'error' : 'no_response';
}

function createServoStatusService({ commandService }) {
  const send = (robotId, method, params = []) => commandService.sendCommand(robotId, method, params);
  const running = new Map(); // robotId -> { kind: 'read' | 'setup' | 'workspace', key, promise }

  function claim(robotId, kind, key, work) {
    const current = running.get(robotId);
    if (current) {
      if (kind === 'read' && current.kind === 'read' && current.key === key) return current.promise;
      throw new AppError('ROBOT_BUSY', current.kind === 'read'
        ? 'A servo status read is still running. Try again in a moment.'
        : current.kind === 'workspace'
          ? 'Another servo workspace command is still running.'
          : 'A single-servo setup request is still running.', 409);
    }
    const entry = { kind, key, promise: null };
    entry.promise = (async () => {
      try { return await work(); }
      finally { if (running.get(robotId) === entry) running.delete(robotId); }
    })();
    running.set(robotId, entry);
    return entry.promise;
  }

  // One GetBusServosStatus request -> Map(id -> Pi entry).
  async function readBatch(robotId, ids) {
    const result = await send(robotId, 'GetBusServosStatus', [ids]);
    if (!result || typeof result !== 'object' || !Array.isArray(result.servos)) {
      throw new AppError('INVALID_ROBOT_RESPONSE', 'Robot returned an invalid servo status list', 502);
    }
    const byId = new Map();
    for (const entry of result.servos) if (ids.includes(entry?.id)) byId.set(entry.id, entry);
    return byId;
  }

  function toView(id, entry) {
    if (!entry) return { id, state: 'error', position: null, error: 'The robot did not report this ID.', sampledAt: null };
    const state = entryState(entry);
    return {
      id, state,
      position: state === 'ok' ? entry.position_ticks : null,
      error: state === 'ok' ? null : String(entry.error || 'No position reply').slice(0, 200),
      sampledAt: Number.isFinite(entry.sampled_at) ? entry.sampled_at : null
    };
  }

  async function readPositions(robotId, ids) {
    const { min, max } = SERVO_STATUS_RULES.busId;
    if (!Array.isArray(ids) || ids.length < 1 || ids.length > max ||
      ids.some(id => !Number.isInteger(id) || id < min || id > max) || new Set(ids).size !== ids.length) {
      throw new AppError('INVALID_PARAMS', 'ids must be 1 to 253 unique servo IDs from 0 to 253 (254 is broadcast).');
    }
    return claim(robotId, 'read', ids.join(','), async () => {
      const results = new Map();
      let firstError = null, batches = 0, retried = 0;
      for (const batch of chunks(ids, BATCH)) {
        try {
          const found = await readBatch(robotId, batch); batches++;
          for (const id of batch) results.set(id, toView(id, found.get(id)));
        } catch (error) {
          // Nothing was read yet: report the request's own failure (rejected, unsupported,
          // timeout). Later failures keep what was already read and mark the rest.
          if (!results.size) throw error;
          firstError = error;
          break;
        }
      }
      for (let round = 0; round < RETRY_ROUNDS && !firstError; round++) {
        const skipped = ids.filter(id => results.get(id)?.state === 'skipped');
        if (!skipped.length) break;
        for (const batch of chunks(skipped, RETRY_BATCH)) {
          try {
            const found = await readBatch(robotId, batch); batches++; retried += batch.length;
            for (const id of batch) results.set(id, toView(id, found.get(id)));
          } catch (error) { firstError = error; break; }
        }
      }
      const servos = ids.map(id => results.get(id) || { id, state: 'not_read', position: null,
        error: firstError ? `Not read: ${firstError.details?.reason || firstError.message}` : 'Not read', sampledAt: null });
      return { servos, simultaneous: false, batches, retried, readAt: new Date().toISOString() };
    });
  }

  // Service-side checks for the isolated single-servo flow (never browser-only).
  function requireConfirmation(value) {
    if (value !== true) throw new AppError('CONFIRMATION_REQUIRED', 'Confirm that exactly one bus servo is physically connected.', 400);
  }
  // Servo ID setup runs over the active USB or GPIO/UART board link. The Pi still
  // enforces its own rules and refuses what it cannot do; the isolation
  // confirmation (exactly one bus servo connected) is required either way.
  async function requireUsb(robotId) {
    const board = await send(robotId, 'GetBoardCommunication');
    const active = board?.active;
    if (!active || typeof active.channel !== 'string') throw new AppError('INVALID_ROBOT_RESPONSE', 'Robot returned an invalid board connection status', 502);
    if (active.channel !== 'usb' && active.channel !== 'gpio') {
      throw new AppError('BOARD_LINK_UNSUPPORTED', `The active board connection is ${active.channel}. Servo ID setup works over USB or UART/GPIO only.`, 409);
    }
    return { channel: active.channel, transport: active.transport ?? null, port: active.port ?? null, restartRequired: board.restart_required === true };
  }

  async function diagnose(robotId, { confirmSingleServo }) {
    requireConfirmation(confirmSingleServo);
    return claim(robotId, 'setup', null, async () => {
      const board = await requireUsb(robotId);
      const servo = await send(robotId, 'GetSingleBusServoStatus', [true]);
      // Device presence is not communication: only a valid diagnostic reply counts.
      if (!servo || servo.responding !== true || !Number.isInteger(servo.id) || servo.id < 0 || servo.id > 253) {
        throw new AppError('INVALID_ROBOT_RESPONSE', 'The robot did not return a valid single-servo status.', 502);
      }
      return { board, servo };
    });
  }

  async function setId(robotId, { oldId, newId, confirmSingleServo }) {
    requireConfirmation(confirmSingleServo);
    validateCommand('SetBusServoID', [oldId, newId, true]); // 0..253, never 254
    return claim(robotId, 'setup', null, async () => {
      await requireUsb(robotId);
      let result;
      try { result = await send(robotId, 'SetBusServoID', [oldId, newId, true]); }
      catch (error) {
        // The Pi says the write may have reached the servo: never repeat it.
        if (error.code === 'ROBOT_REJECTED' && error.details?.robot?.code === 'id_change_not_verified') {
          throw new AppError('ID_WRITE_UNCERTAIN', error.details.reason, 502, { ...error.details, outcomeUnknown: true });
        }
        throw error;
      }
      if (!result || result.verified !== true || result.observed_id !== newId) {
        throw new AppError('ID_WRITE_UNCERTAIN', 'The robot did not confirm the new ID.', 502, { outcomeUnknown: true });
      }
      return result;
    });
  }

  async function setup(robotId, body) {
    const allowed = ['action', 'confirmSingleServo', 'oldId', 'newId'];
    if (Object.keys(body).some(key => !allowed.includes(key))) throw new AppError('INVALID_PARAMS', 'Unknown servo setup field.');
    if (body.action === 'diagnose') return diagnose(robotId, body);
    if (body.action === 'set-id') return setId(robotId, body);
    throw new AppError('INVALID_PARAMS', 'Use diagnose or set-id.');
  }

  // ---------- Servo Workspace writes (Status -> Positions) ----------
  // Called only from the V2 command gateway (commandStore work), once per
  // admitted command, never retried. The Pi owns the safety interlocks (mode,
  // PC movement, action, recovery, IMU calibration, other body owners) and
  // stops joystick.service itself; a refusal arrives as [false, {error}].
  // Its human-readable text becomes the command problem title. Any failure
  // after the request was sent stays outcome-unknown (commandService marks it).
  async function workspaceSend(robotId, method, params) {
    // The Status page's live readback may still be mid-read when the person presses
    // a write button. A read is harmless and short, so wait for it to finish
    // (a few rounds, in case the poller starts the next one) instead of refusing
    // with ROBOT_BUSY. Nothing has been sent to the robot while waiting.
    for (let round = 0; round < 5; round += 1) {
      const current = running.get(robotId);
      if (current?.kind !== 'read') break;
      await current.promise.catch(() => {});
    }
    return claim(robotId, 'workspace', null, async () => {
      try { return await send(robotId, method, params); }
      catch (error) {
        if (error?.code === 'ROBOT_REJECTED' && typeof error.details?.reason === 'string') {
          throw new AppError('ROBOT_REJECTED', error.details.reason, 422, error.details);
        }
        throw error;
      }
    });
  }
  const unreadable = what => new AppError('INVALID_ROBOT_RESPONSE', `The robot did not return a readable ${what} reply.`, 502, { outcomeUnknown: true });
  const isId = value => Number.isInteger(value) && value >= 1 && value <= 253;
  const idList = value => Array.isArray(value) && value.every(isId) ? [...value] : null;

  // changes: [{ id, pulse }]; validated again (with servo_count) by commandService.
  async function setPulses(robotId, { changes, durationMs }) {
    validateCommand('SetServoPulses', [changes, durationMs]);
    const result = await workspaceSend(robotId, 'SetServoPulses', [changes.map(({ id, pulse }) => ({ id, pulse })), durationMs]);
    const sentIds = idList(result?.sent_ids);
    if (!sentIds || !Array.isArray(result.accepted) || !Number.isInteger(result.duration_ms)) throw unreadable('pulse write');
    const accepted = result.accepted
      .filter(entry => isId(entry?.id) && Number.isInteger(entry.pulse))
      .map(entry => ({ id: entry.id, pulse: entry.pulse }));
    return { accepted, sent_ids: sentIds, duration_ms: result.duration_ms };
  }

  async function releaseTorque(robotId, { ids }) {
    validateCommand('ReleaseServoTorque', [ids]);
    const result = await workspaceSend(robotId, 'ReleaseServoTorque', [[...ids]]);
    const sentIds = idList(result?.sent_ids);
    if (!sentIds) throw unreadable('torque release');
    return {
      sent_ids: sentIds,
      acknowledged: result.acknowledged === true,
      note: typeof result.note === 'string' ? result.note.slice(0, 200) : null
    };
  }

  // pose: 'initial' (ResetServoPose) | 'assembly' (MoveToAssemblyPose).
  async function movePose(robotId, { pose, durationMs }) {
    if (pose === 'initial') {
      const result = await workspaceSend(robotId, 'ResetServoPose', []);
      if (!result || typeof result.body !== 'object' || typeof result.head !== 'object') throw unreadable('reset pose');
      return { pose, body: result.body, head: result.head };
    }
    if (pose === 'assembly') {
      const params = durationMs === undefined ? [] : [durationMs];
      validateCommand('MoveToAssemblyPose', params);
      const result = await workspaceSend(robotId, 'MoveToAssemblyPose', params);
      if (!result || !Array.isArray(result.body_targets) || !Array.isArray(result.head_targets) || !Number.isInteger(result.duration_ms)) {
        throw unreadable('assembly pose');
      }
      return { pose, body_targets: result.body_targets, head_targets: result.head_targets, duration_ms: result.duration_ms };
    }
    throw new AppError('INVALID_PARAMS', 'pose must be initial or assembly');
  }

  return { readPositions, setup, diagnose, setId, setPulses, releaseTorque, movePose };
}

module.exports = { createServoStatusService };
