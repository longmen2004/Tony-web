// PC walking API installed on the Raspberry Pi (/home/pi/TonyPi/pc_movement.py).
// The Pi plays the whole gait itself: start transition, repeated cycles, end
// transition, then stand_slow. The website only says which way and how fast,
// and keeps the lease alive. Speed profiles are timing multipliers, not measured speeds.
const PC_DIRECTIONS = ['forward', 'backward', 'rotate_left', 'rotate_right', 'shift_left', 'shift_right'];
const PC_SPEEDS = ['slow', 'normal', 'fast'];
// 8-80 letters, digits, "_" or "-". A fresh token is generated for every key press.
const PC_TOKEN = /^[A-Za-z0-9_-]{8,80}$/;
// Movement duration multiplier: every frame lasts this many times its stored duration.
const MULTIPLIER = { min: 0.85, max: 3 };

module.exports = {
  StartPCMovement: {
    category: "motion",
    parameters: ["direction", "speed", "token"],
    resultFormat: "vendor-array",
    notes: "Starts (or, with the same active token, changes) continuous walking. Lease expires 1800 ms after the last Start/Renew."
  },
  RenewPCMovement: {
    category: "motion",
    parameters: ["token"],
    resultFormat: "vendor-array",
    notes: "Extends the movement lease. Send every 400 ms while the key is held."
  },
  StopPCMovement: {
    category: "motion",
    parameters: ["token"],
    defaults: { token: null },
    resultFormat: "vendor-array",
    notes: "Requests a graceful stop (finish segment, end gait, stand_slow). Omit the token to stop any session. Acknowledgement means requested, not finished."
  },
  GetPCMovementStatus: {
    category: "motion",
    parameters: [],
    resultFormat: "vendor-array",
    notes: "Returns active, phase, direction, speed, error, lease_ms and profiles. Covers both held walking and RunActionWithSpeed playback."
  },
  RunActionWithSpeed: {
    category: "motion",
    parameters: ["action", "duration_multiplier", "repeats", "library"],
    defaults: { duration_multiplier: 1, repeats: 1, library: "ActionGroups" },
    resultFormat: "vendor-array",
    notes: "Plays one action file (repeats 1-20) with every frame duration multiplied (0.85-3.0; larger = slower), then stand_slow on the Pi. Acknowledgement is not completion: poll GetPCMovementStatus."
  },
  GetMovementTiming: {
    category: "motion",
    parameters: [],
    resultFormat: "vendor-array",
    notes: "Returns { profiles: { slow, normal, fast }, minimum, maximum, unit }."
  },
  SetMovementTiming: {
    category: "motion",
    parameters: ["profiles"],
    resultFormat: "vendor-array",
    notes: "Saves { slow, normal, fast } duration multipliers (0.85-3.0, slow >= normal >= fast). Rejected by the Pi while movement is active."
  },
  GetHeadCalibration: {
    category: "head",
    parameters: [],
    resultFormat: "vendor-array",
    notes: "Returns the saved head centers { servo1: tilt, servo2: pan } in microseconds."
  },
  SetHeadCalibration: {
    category: "head",
    parameters: ["tilt", "pan"],
    resultFormat: "vendor-array",
    notes: "Saves new head centers (integer 500-2500 µs). Does not move the head. Not used by the website yet."
  },
  CenterHead: {
    category: "head",
    parameters: ["duration_ms"],
    defaults: { duration_ms: 500 },
    resultFormat: "vendor-array",
    notes: "Moves the head to its saved center over 100-5000 ms. Returns { targets, duration_ms }."
  }
};

// Shared with validation and the movement service so the lists exist only once.
Object.defineProperty(module.exports, 'PC_MOVEMENT_RULES', {
  value: { directions: PC_DIRECTIONS, speeds: PC_SPEEDS, token: PC_TOKEN, multiplier: MULTIPLIER },
  enumerable: false
});
