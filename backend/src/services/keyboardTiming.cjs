// Keyboard walking speed (held W/A/S/D and the movement buttons) comes from the
// shared "Walking speed" setting: the per-action durations the gamepad uses
// (GetJoystickMovementTiming, "Action duration (seconds)", longer = slower).
//
// The Pi's keyboard walking has no per-action duration setting of its own. It has one
// timing factor (SetMovementTiming, 0.85 to 3.0) that scales the gait start, every
// repeated step and the gait end, while stand_slow keeps its own timing. That is the
// same way the joystick applies its durations. So the keyboard uses
//
//     factor = saved action duration / the action's original duration
//
// Example: forward saved 1.0 s, original 0.5 s  ->  factor 2.0 (twice as slow).
//
// Limits (shown on the page):
//   * One factor per key press. Pressing or releasing Shift while a key is held changes
//     direction but keeps the factor the press started with.
//   * The factor cannot go above 3.0, so on the keyboard forward is at most
//     3.0 x 0.5 s = 1.5 s (the gamepad allows 3.0 s). Longer saved values use 1.5 s.

// Pi direction name -> gait action whose saved duration sets the speed.
const WALKING_ACTIONS = {
  forward: 'go_forward', backward: 'back_fast', rotate_left: 'turn_left',
  rotate_right: 'turn_right', shift_left: 'left_move', shift_right: 'right_move'
};
const FACTOR_LIMITS = { min: 0.85, max: 3 }; // SetMovementTiming / RunActionWithSpeed range

const round3 = value => Math.round(value * 1000) / 1000;

// Keyboard timing for one direction, from a GetJoystickMovementTiming reply.
// Returns null when the robot did not report that action's duration.
function keyboardTiming(timing, direction) {
  const action = WALKING_ACTIONS[direction];
  const item = action ? timing?.actions?.[action] : null;
  const seconds = item?.duration_seconds, original = item?.original_seconds;
  if (!Number.isFinite(seconds) || seconds <= 0 || !Number.isFinite(original) || original <= 0) return null;
  const wanted = seconds / original;
  const factor = round3(Math.min(FACTOR_LIMITS.max, Math.max(FACTOR_LIMITS.min, wanted)));
  return {
    direction, action, seconds, original, factor,
    keyboardSeconds: round3(original * factor),  // what one action takes on the keyboard
    limited: Math.abs(wanted - factor) > 0.0005,  // saved value is outside the keyboard range
    revision: timing.revision ?? null
  };
}

// SetMovementTiming wants three profiles with slow >= normal >= fast. The keyboard uses
// one factor, so all three get the same value.
const profilesFor = factor => ({ slow: factor, normal: factor, fast: factor });
const sameFactor = (profiles, factor) => ['slow', 'normal', 'fast'].every(name => profiles?.[name] === factor);

module.exports = { WALKING_ACTIONS, FACTOR_LIMITS, keyboardTiming, profilesFor, sameFactor };
