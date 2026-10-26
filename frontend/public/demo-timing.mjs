// Demo only (no robot): simulated versions of the duration, joystick timing, board
// connection and servo status requests, following the Pi contracts in pi_pc_movement/.
// Values are simulated and the page labels the workspace as a demo. Hardware-only
// operations are NOT simulated as successes: the single-servo diagnostic (and so Set ID)
// refuses in demo, and the joystick program never reports (runtime: null).

// Original action times used for the simulated limits (go_forward is fixed 0.5..3 s).
// Demo values; the real limits come from the robot's action files.
const ORIGINAL = { go_forward: 0.5, back_fast: 1, turn_left: 1, turn_right: 1, left_move: 1.3, right_move: 1.3, go_forward_one_step: 1.2, go_forward_one_small_step: 1 };
const ALIASES = { forward: 'go_forward', backward: 'back_fast', rotate_left: 'turn_left', rotate_right: 'turn_right', shift_left: 'left_move', shift_right: 'right_move' };
const GAITS = ['go_forward', 'back_fast', 'turn_left', 'turn_right', 'left_move', 'right_move'];

function limits(action) {
  return action === 'go_forward' ? [0.5, 3] : [ORIGINAL[action] * 0.85, ORIGINAL[action] * 3];
}
function checkSeconds(action, seconds) {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0.1 || seconds > 120) throw new Error('seconds must be a finite number from 0.1 to 120');
  const [low, high] = limits(action);
  if (seconds < low || seconds > high) throw new Error(`Requested duration must be between ${low.toFixed(3)} and ${high.toFixed(3)} seconds for this action`);
}

export function createDemoTiming({ now = () => Date.now(), mode1Started = () => false, positions = () => [] } = {}) {
  // ---- One-shot ActionForDuration simulation (status like GetPCMovementStatus) ----
  let run = null; // { segments: [{ phase, ms }], started, seconds, stopAt }
  let last = { active: false, phase: 'idle', error: null, stop_reason: null, duration_seconds: null, duration_semantics: null, remaining_seconds: 0 };

  function current() {
    if (!run) return null;
    let t = now() - run.started;
    for (const segment of run.segments) {
      if (t < segment.ms) return { segment, into: t };
      t -= segment.ms;
    }
    return null;
  }
  function pcStatus() {
    const at = current();
    if (!run) return { ...last };
    if (!at) {
      last = { active: false, phase: 'idle', error: null, stop_reason: run.stopped ? 'explicit_stop_request' : 'action_completed',
        duration_seconds: run.seconds, duration_semantics: 'single_action', remaining_seconds: 0, demo: true };
      run = null;
      return { ...last };
    }
    return { active: true, phase: at.segment.phase, error: null, stop_reason: null, duration_seconds: run.seconds, duration_semantics: 'single_action',
      remaining_seconds: at.segment.phase === 'playing' ? Math.max(0, (at.segment.ms - at.into) / 1000) : 0, demo: true };
  }
  function actionForDuration(action, seconds) {
    if (!mode1Started()) throw new Error('Start Mode 1 Manual PC before ActionForDuration');
    if (run) throw new Error('Movement is busy or stopping; wait for idle');
    const name = ALIASES[action] || action;
    if (!ORIGINAL[name]) throw new Error('Demo: unknown action ' + action);
    checkSeconds(name, seconds);
    const factor = seconds / ORIGINAL[name];
    const transitions = name === 'go_forward' || name === 'back_fast';
    const segments = [
      ...(transitions ? [{ phase: 'starting', ms: 1075 * factor }] : []),
      { phase: 'playing', ms: seconds * 1000 },
      ...(transitions ? [{ phase: 'finishing', ms: 175 * factor }] : []),
      { phase: 'standing', ms: 1000 }
    ];
    run = { segments, started: now(), seconds, stopped: false };
    return pcStatus();
  }
  // Stop: finish the current segment, skip the rest of start/selected, keep end + stand.
  function stop() {
    const at = current();
    if (!run || !at) return pcStatus();
    run.stopped = true;
    const index = run.segments.indexOf(at.segment);
    const elapsedBefore = run.segments.slice(0, index).reduce((sum, s) => sum + s.ms, 0);
    const keep = run.segments.slice(0, index + 1);
    const rest = run.segments.slice(index + 1).filter(s => s.phase === 'finishing' || s.phase === 'standing');
    run.segments = [...keep, ...rest];
    run.started = now() - elapsedBefore - at.into;
    return pcStatus();
  }

  // ---- Joystick timing: saved values only; no joystick process in the demo ----
  const saved = Object.fromEntries(GAITS.map(name => [name, name === 'go_forward' ? 1 : ORIGINAL[name]]));
  let revision = 'demo0001';
  function joystickTiming() {
    return { revision, persisted: true, applies: 'next_movement', runtime: null,
      actions: Object.fromEntries(GAITS.map(name => { const [low, high] = limits(name); return [name, { duration_seconds: saved[name], minimum_seconds: low, maximum_seconds: high, original_seconds: ORIGINAL[name] }]; })) };
  }
  function setJoystick(action, seconds) {
    const name = ALIASES[action] || action;
    if (!GAITS.includes(name)) throw new Error('Supported actions: ' + GAITS.join(', '));
    checkSeconds(name, seconds);
    saved[name] = seconds; revision = 'demo' + Math.random().toString(16).slice(2, 10);
    return joystickTiming();
  }

  // ---- Board connection: saved choice changes, the running connection does not ----
  const link = channel => ({ channel, transport: channel === 'usb' ? 'usb_hid' : 'uart', backend: 'bus_servo_controller',
    port: channel === 'usb' ? '/dev/hiwonder-bus' : '/dev/ttyAMA0', device_present: true,
    baudrate: channel === 'usb' ? null : 9600, protocol: 'hiwonder_bus_servo_controller_55_55', connection_verified: false });
  let active = 'usb', configured = 'usb';
  const board = () => ({ active: link(active), configured: link(configured), restart_required: active !== configured, available_channels: ['usb', 'gpio'] });

  // ---- Servo status (same shape as the gateway's /servo-status reply) ----
  function servoStatus(ids, count) {
    const values = positions();
    return { simultaneous: false, batches: Math.ceil(ids.length / 16), retried: 0, readAt: new Date(now()).toISOString(), demo: true,
      servos: ids.map(id => id <= Math.min(count, values.length) && Number.isInteger(values[id - 1])
        ? { id, state: 'ok', position: values[id - 1], error: null, sampledAt: now() / 1000 }
        : { id, state: 'no_response', position: null, error: 'timeout; no position reply from this ID (demo has no servo with this ID)', sampledAt: now() / 1000 }) };
  }

  return {
    pcStatus, actionForDuration, stopPC: stop, joystickTiming, setJoystick, board, servoStatus,
    setBoard(channel) { if (!['usb', 'gpio'].includes(channel)) throw new Error('channel must be usb or gpio'); configured = channel; return board(); },
    // Demo "Restart program": the running connection becomes the saved one.
    restartProgram() { active = configured; },
    // Not simulated as a success: this needs a physical robot with exactly one servo.
    singleServo() { throw Object.assign(new Error('Demo workspace: the single-servo diagnostic needs a physical robot with exactly one bus servo connected over USB. Nothing was read.'), { code: 'DEMO_UNAVAILABLE' }); },
    get moving() { return !!run && !!current(); }
  };
}
