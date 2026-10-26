// Per-action durations ("Action duration (seconds)": longer = slower).
// Pi contracts: pi_pc_movement/ACTION_FOR_DURATION_API.md and
// pi_pc_movement/JOYSTICK_MOVEMENT_TIMING_API.md.
//
// The Pi has no per-action duration endpoint for Manual PC (held W/A/S/D). The gateway
// therefore turns these saved durations into the Pi's keyboard timing factor
// (SetMovementTiming) before each new key press: see services/keyboardTiming.cjs.

// Gait actions with saved joystick durations, and the direction aliases the Pi accepts.
const JOYSTICK_ACTIONS = ["go_forward", "back_fast", "turn_left", "turn_right", "left_move", "right_move"];
const ACTION_ALIASES = {
  forward: "go_forward", backward: "back_fast", rotate_left: "turn_left",
  rotate_right: "turn_right", shift_left: "left_move", shift_right: "right_move"
};
// Every duration: finite 0.1..120 s. go_forward (alias forward): 0.5..3.0 s inclusive.
// Other actions: 0.85..3 x the action's original duration, checked by the Pi.
const SECONDS = { min: 0.1, max: 120 };
const FORWARD_SECONDS = { min: 0.5, max: 3 };

module.exports = {
  ActionForDuration: {
    category: "motion",
    parameters: ["action", "seconds"],
    resultFormat: "vendor-array",
    timeoutMs: 10000,
    routeOnly: "manual-movement",
    notes: "Plays the named action ONCE, scaled so its frames sum to the requested seconds. Gait start/end use the same factor but are outside that time; stand_slow then runs at its own timing. Needs Mode 1 Manual PC started. Acknowledgement = scheduled: poll GetPCMovementStatus until active:false (stop_reason action_completed)."
  },
  GetJoystickMovementTiming: {
    category: "motion",
    parameters: [],
    resultFormat: "vendor-array",
    notes: "Saved per-action joystick durations with minimum/maximum/original seconds, revision and runtime. runtime:null = no fresh report from the joystick process; applied_revision/applied_actions show what the current held movement loaded."
  },
  SetJoystickActionDuration: {
    category: "motion",
    parameters: ["action", "seconds"],
    resultFormat: "vendor-array",
    notes: "Saves one gait action's duration for the physical gamepad. Applies when the NEXT held movement starts; a running movement keeps its timing. Does not move the robot."
  }
};

Object.defineProperty(module.exports, "ACTION_TIMING_RULES", {
  value: { joystickActions: JOYSTICK_ACTIONS, aliases: ACTION_ALIASES, seconds: SECONDS, forwardSeconds: FORWARD_SECONDS },
  enumerable: false
});
