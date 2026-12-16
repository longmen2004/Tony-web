// Status → Set ID: change the saved ID of ONE isolated bus servo (USB or UART/GPIO).
// Pi contract: pi_pc_movement/SERVO_STATUS_API.md (GetSingleBusServoStatus, SetBusServoID).
//
//   locked ──Get Status──> checking ──all checks pass──> ready ──Set ID──> writing
//     ^                       │ any failure                  │ verified: stays ready (new ID)
//     └───────────────────────┴──────────────────────────────┘ uncertain / refused: locked again
//
// Get Status runs the visible checks in this order:
//   1. the ACTIVE board connection is USB (GetBoardCommunication),
//   2. the user confirms that exactly one bus servo is physically connected,
//   3. GetSingleBusServoStatus(true) returns a valid reply (a device node alone is not proof).
// The gateway repeats checks 1-2 itself and the Pi re-reads the ID before writing.
// The board cannot count connected servos, so Get Status does NOT prove there is one:
// that is what the confirmation is for.
// A write is sent once. An uncertain result is never retried: read the status again.
//
// The write may go through API V2 (Phase 4 step 4, ctx.writeId -> bridge
// changeServoId). Get Status (USB check, confirmation, diagnostic) is always
// V1. A write that went through V2 locks the setup after EVERY outcome
// (verified, not applied, uncertain): Get Status is required before the next
// change. A V1 write behaves exactly as before.

export const CHECKS = [
  ['usb', 'Active board connection is USB'],
  ['confirm', 'You confirmed exactly one bus servo is connected'],
  ['read', 'The servo answered the single-servo diagnostic']
];

export const freshSetup = () => ({ phase: 'locked', checks: {}, error: '', notice: '', diag: null, board: null,
  epoch: null, currentId: null, newId: null, result: null });

// Integer 0..253; 254 is broadcast and never allowed. Returns an error text or ''.
export function checkBusId(value, name) {
  if (value === 254) return `${name} cannot be 254 (broadcast).`;
  if (!Number.isInteger(value) || value < 0 || value > 253) return `${name} must be a whole number from 0 to 253.`;
  return '';
}

// Read a number field: '' -> NaN so it fails the check above.
export const idFromInput = text => (String(text ?? '').trim() === '' ? NaN : Number(text));

// V2_ID_BUSY: the bridge refused because another ID change is still in flight; nothing was sent.
const nothingSent = error => ['ROBOT_BUSY', 'INVALID_PARAMS', 'CONFIRMATION_REQUIRED', 'USB_REQUIRED', 'BOARD_LINK_UNSUPPORTED', 'ROBOT_METHOD_MISSING', 'V2_ID_BUSY'].includes(error?.code);

// V2 write outcomes (bridge.mjs changeServoId). Never retried, never sent through V1.
const V2_NOT_APPLIED = 'V2_ID_NOT_APPLIED', V2_UNKNOWN = 'V2_ID_OUTCOME_UNKNOWN';
const AGAIN = 'Press Get Status again before another ID change.';

// ctx: { state, readBoard(), confirmIsolation() -> Promise<boolean>, setupRequest(action, body), changed(),
//        writeId(currentId, newId) -> Promise<{ result, source: 'v1'|'v2' }> (optional; default: V1 set-id) }
export function createServoSetup(ctx) {
  const { state, readBoard, confirmIsolation, setupRequest, changed = () => {} } = ctx;
  const writeId = ctx.writeId || (async (oldId, newId) => ({ result: await setupRequest('set-id', { oldId, newId, confirmSingleServo: true }), source: 'v1' }));
  if (!state.servoSetup) state.servoSetup = freshSetup();
  const setup = () => state.servoSetup;

  // Editing is allowed only for the robot, channel and connection the checks ran on.
  function valid() {
    const s = setup();
    return s.phase === 'ready' && s.epoch === state.epoch && !!s.diag;
  }

  function lock(message, notice = '') {
    Object.assign(setup(), { phase: 'locked', diag: null, currentId: null, newId: null, epoch: null, error: message || '', notice });
  }

  async function getStatus() {
    const s = setup();
    if (s.phase === 'checking' || s.phase === 'writing') return;
    const epoch = state.epoch;
    Object.assign(s, { phase: 'checking', checks: { usb: 'running' }, error: '', notice: '', diag: null, result: null, currentId: null, newId: null });
    changed();
    const fail = (key, message) => { s.checks[key] = 'fail'; lock(message); setup().checks = s.checks; changed(); };
    // 1. Active USB connection.
    let board;
    try { board = await readBoard(); }
    catch (error) { fail('usb', `The board connection could not be read: ${error.details?.reason || error.message}`); return; }
    if (epoch !== state.epoch) { lock('The robot changed during the checks.'); changed(); return; }
    const active = board?.active;
    if (active?.channel !== 'usb' && active?.channel !== 'gpio') { fail('usb', `The active connection is ${active?.channel || 'unknown'}. Servo ID setup works over USB or UART/GPIO only.`); return; }
    s.board = board; s.checks.usb = 'ok'; s.checks.confirm = 'running'; changed();
    // 2. Explicit isolation confirmation (asked every time Get Status is pressed).
    if (!await confirmIsolation()) { fail('confirm', 'Not confirmed. Connect exactly one bus servo, then press Get Status again.'); return; }
    s.checks.confirm = 'ok'; s.checks.read = 'running'; changed();
    // 3. A valid diagnostic reply.
    try {
      const reply = await setupRequest('diagnose', { confirmSingleServo: true });
      if (epoch !== state.epoch) { lock('The robot changed during the checks.'); changed(); return; }
      const servo = reply?.servo;
      if (!servo || servo.responding !== true || checkBusId(servo.id, 'ID')) throw new Error('The robot did not return a valid single-servo status.');
      s.checks.read = 'ok';
      Object.assign(s, { phase: 'ready', diag: servo, epoch, currentId: servo.id, newId: null, error: '' });
    } catch (error) {
      fail('read', error.details?.reason || error.message || 'The single-servo diagnostic failed.');
      return;
    }
    changed();
  }

  async function setId(newId, currentId = setup().currentId) {
    const s = setup();
    if (s.phase === 'writing') return { kind: 'blocked', text: 'An ID change is already being written.' };
    if (!valid()) { lock('Setup is no longer valid. Press Get Status again.'); changed(); return { kind: 'blocked', text: 'Setup is no longer valid. Press Get Status again.' }; }
    const error = checkBusId(currentId, 'Current ID') || checkBusId(newId, 'New ID') || (newId === currentId ? 'The new ID is the same as the current ID.' : '');
    if (error) { s.error = error; changed(); return { kind: 'blocked', text: error }; }
    Object.assign(s, { phase: 'writing', error: '', result: null, newId });
    changed();
    try {
      const { result, source } = await writeId(currentId, newId);
      // Verified by a fresh read on the Pi: the same isolated servo now has the new ID.
      s.result = { kind: 'verified', text: `Verified: the servo now reports ID ${result.observed_id}. Other settings were preserved.` };
      if (source === 'v2') lock('', AGAIN);
      else Object.assign(s, { phase: 'ready', currentId: result.observed_id, newId: null, diag: { ...s.diag, id: result.observed_id } });
      setup().result = s.result;
    } catch (failure) {
      const reason = failure.details?.reason || failure.message || 'The request failed.';
      if (failure?.code === V2_NOT_APPLIED) {
        // Certain: API V2 (or the Pi behind it) refused before writing.
        s.result = { kind: 'refused', text: `Not changed: ${reason}` };
        lock('', AGAIN);
      } else if (failure?.code === V2_UNKNOWN) {
        s.result = { kind: 'uncertain', text: `Outcome uncertain: ${reason}. The ID may already have changed. It was not sent again.` };
        lock('', 'Press Get Status to read the actual ID before trying again.');
      } else if (nothingSent(failure)) {
        // Certain: the gateway or Pi refused before writing. The setup stays as it was.
        s.phase = 'ready'; s.error = reason; s.result = { kind: 'blocked', text: `Not sent: ${reason}` };
      } else if (failure.code === 'ROBOT_REJECTED') {
        // The Pi refused (e.g. a different ID is connected). Nothing written, but our
        // picture of the servo is wrong: read it again before any further change.
        s.result = { kind: 'refused', text: `Not changed: ${reason}` };
        lock('', 'Press Get Status to read the servo again.');
      } else {
        // Timeout, lost reply or code id_change_not_verified: the ID MAY have changed.
        s.result = { kind: 'uncertain', text: `Outcome uncertain: ${reason}. The ID may already have changed. It was not sent again.` };
        lock('', 'Press Get Status to read the actual ID before trying again.');
      }
      setup().result = s.result;
    }
    changed();
    return s.result;
  }

  return {
    getStatus, setId, valid,
    // Disconnect, robot change, channel change or a failed read: editing locks again.
    invalidate(reason) {
      const s = setup();
      if (s.phase === 'ready' || s.phase === 'checking') { lock('', reason); changed(); }
    },
    reset() { state.servoSetup = freshSetup(); }
  };
}
