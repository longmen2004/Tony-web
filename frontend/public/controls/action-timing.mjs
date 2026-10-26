// "Action duration (seconds)": how long ONE stored movement action takes.
// Longer = slower. These are frame timings, not measured speeds (no m/s).
//
// One shared "Walking speed" setting on the Control page (Manual PC and Gamepad tabs):
//   * Gamepad: per-action durations saved on the Pi (GetJoystickMovementTiming /
//     SetJoystickActionDuration). They apply to the NEXT held movement; a running
//     movement keeps the timing it loaded. The page shows saved AND applied values.
//   * Keyboard (held W/A/S/D and the movement buttons): the SAME saved durations. The
//     Pi has no per-action keyboard setting, so before each new key press the gateway
//     sets the Pi's keyboard timing factor = duration / original duration
//     (backend/src/services/keyboardTiming.cjs). keyboardTiming() below is the same rule,
//     used to show the result and in demo mode.

import { hasCommand } from '../ui-core.mjs';

// The six gait actions with saved joystick durations (Pi joystick_movement.py).
export const GAIT_ACTIONS = [
  { action: 'go_forward', label: 'Forward', alias: 'forward', transitions: true },
  { action: 'back_fast', label: 'Backward', alias: 'backward', transitions: true },
  { action: 'turn_left', label: 'Turn left', alias: 'rotate_left', transitions: false },
  { action: 'turn_right', label: 'Turn right', alias: 'rotate_right', transitions: false },
  { action: 'left_move', label: 'Shift left', alias: 'shift_left', transitions: false },
  { action: 'right_move', label: 'Shift right', alias: 'shift_right', transitions: false }
];
// go_forward is fixed by the Pi contract; every other action has its own limits.
export const FORWARD_LIMITS = { min: 0.5, max: 3 };
export const ANY_LIMITS = { min: 0.1, max: 120 };

// Keyboard timing factor range on the Pi (SetMovementTiming). Forward's original
// action is 0.5 s, so the keyboard's forward maximum is 3.0 x 0.5 = 1.5 s.
export const KEYBOARD_FACTOR = { min: 0.85, max: 3 };
const round3 = value => Math.round(value * 1000) / 1000;

// Keyboard timing for one saved action ({ duration_seconds, original_seconds }), or null.
//   factor           the Pi's keyboard timing factor used for that key
//   keyboardSeconds  how long one action takes on the keyboard
//   limited          the saved value is outside what the keyboard can do
export function keyboardTiming(item) {
  const seconds = item?.duration_seconds, original = item?.original_seconds;
  if (!Number.isFinite(seconds) || seconds <= 0 || !Number.isFinite(original) || original <= 0) return null;
  const wanted = seconds / original;
  const factor = round3(Math.min(KEYBOARD_FACTOR.max, Math.max(KEYBOARD_FACTOR.min, wanted)));
  return { seconds, original, factor, keyboardSeconds: round3(original * factor), limited: Math.abs(wanted - factor) > 0.0005 };
}

// Keyboard timing for one direction (forward, rotate_left, ...) from a
// GetJoystickMovementTiming reply. Same result as the gateway (keyboardTiming.cjs).
export function keyboardTimingFor(timing, direction) {
  const gait = GAIT_ACTIONS.find(item => item.alias === direction);
  const key = gait ? keyboardTiming(timing?.actions?.[gait.action]) : null;
  return key ? { direction, action: gait.action, ...key } : null;
}

// The keyboard follows Walking speed when the gateway offers the requests it uses.
export const keyboardSupported = state => !!state.demo ||
  ['GetJoystickMovementTiming', 'GetMovementTiming', 'SetMovementTiming', 'StartPCMovement']
    .every(method => hasCommand(state.catalog || [], method, state.hardware));

// Display limits rounded INSIDE the Pi's range (3 decimals), so a typed value that
// matches the hint is never refused for a rounding difference.
export function shownMin(value) { let shown = round3(Math.ceil(value * 1000) / 1000); if (shown < value) shown = round3(shown + 0.001); return shown; }
export function shownMax(value) { let shown = round3(Math.floor(value * 1000) / 1000); if (shown > value) shown = round3(shown - 0.001); return shown; }
export const seconds = value => (Number.isFinite(value) ? `${Number(value.toFixed(3))} s` : '—');

// Limits for one action: the getter's numbers, else the fixed forward rule, else null.
export function limitsFor(action, timing) {
  const item = timing?.actions?.[action];
  if (Number.isFinite(item?.minimum_seconds) && Number.isFinite(item?.maximum_seconds)) {
    return { min: item.minimum_seconds, max: item.maximum_seconds, source: 'robot' };
  }
  if (action === 'go_forward') return { ...FORWARD_LIMITS, source: 'contract' };
  return null;
}

// '' when the value can be sent, else a message. Limits null = only the generic range.
export function checkDuration(value, limits) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 'Enter the action duration in seconds.';
  const { min, max } = limits || ANY_LIMITS;
  if (value < min || value > max) return `Action duration must be from ${shownMin(min)} to ${shownMax(max)} seconds${limits ? '' : ' (the robot checks this action’s own limits)'}.`;
  return '';
}

// Gamepad table rows: saved vs applied, per action.
//   applied   the running joystick process loaded the current saved revision
//   pending   saved settings changed after the current movement loaded its timing
//   not_loaded the joystick process reports, but no held movement has started yet
//   unknown   runtime:null — no fresh report (service stopped?): applied value unknown
export function joystickRows(timing) {
  const runtime = timing?.runtime && typeof timing.runtime === 'object' ? timing.runtime : null;
  return GAIT_ACTIONS.filter(item => timing?.actions?.[item.action]).map(item => {
    const saved = timing.actions[item.action];
    const appliedItem = runtime?.applied_actions?.[item.action];
    const applied = Number.isFinite(appliedItem?.duration_seconds) ? appliedItem.duration_seconds : null;
    const status = !runtime ? 'unknown'
      : !runtime.applied_actions ? 'not_loaded'
      : runtime.applied_revision === timing.revision ? 'applied' : 'pending';
    return { ...item, saved: saved.duration_seconds, min: saved.minimum_seconds, max: saved.maximum_seconds,
      original: saved.original_seconds, applied: status === 'unknown' ? null : applied, status };
  });
}

export const APPLIED_LABELS = {
  applied: 'Applied', pending: 'Saved — applies after release, standing and a new movement',
  not_loaded: 'Not loaded yet — applies when the next held movement starts', unknown: 'Applied value unknown (no fresh joystick report)'
};
