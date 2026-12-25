module.exports = {
  RunAction: {
    category: "motion",
    parameters: ["actionName", "times"],
    resultFormat: "vendor-array",
    notes: "times=0 repeats continuously. A successful reply does not confirm completion; the current handler can ignore a request when already busy."
  },

  RunActionFrom: {
    category: "motion",
    parameters: ["library", "actionName", "times"],
    resultFormat: "vendor-array"
  },

  StopActionGroup: {
    category: "motion",
    parameters: ["command"],
    resultFormat: "vendor-array",
    exampleParams: ["stopActionGroup"],
    notes: "Cooperative stop of the action group player."
  },

  StandUp: {
    category: "motion",
    parameters: [],
    resultFormat: "vendor-array"
  },

  StandLegsOnly: {
    category: "motion",
    parameters: ["durationMs"],
    resultFormat: "vendor-array",
    defaults: { durationMs: 2000 },
    timeoutMs: 15000,
    notes: "Moves only the leg servos to standing pose over durationMs (ms) without changing arm poses."
  },

  SetCarryMode: {
    category: "motion",
    parameters: ["enabled"],
    resultFormat: "vendor-array",
    timeoutMs: 15000,
    notes: "Enables or disables Carry Mode (legs-only 10-servo walking so arms stay locked holding an object)."
  },

  GetCarryModeStatus: {
    category: "motion",
    parameters: [],
    resultFormat: "vendor-array",
    notes: "Returns { enabled, legs_only_walking, leg_servo_ids, arm_servo_ids }."
  },

  SingAndDance: {
    category: "motion",
    parameters: ["number"],
    resultFormat: "vendor-array"
  },

  SetAutoStandUp: {
    category: "motion",
    parameters: ["enabled"],
    resultFormat: "vendor-array"
  },

  GetAutoStandUpStatus: {
    category: "motion",
    parameters: [],
    resultFormat: "vendor-array",
    notes: "On the approval-capable Pi this returns the same expanded state as GetRecoveryStatus."
  },

  // Mode 1 fall recovery with explicit approval. Contract written by the Pi side in
  // pi_pc_movement/MODE1_RECOVERY_APPROVAL.md. Not yet verified against the live robot.
  GetRecoveryStatus: {
    category: "motion",
    parameters: [],
    resultFormat: "vendor-array",
    notes: "phase, recovery_id, attempt, max_attempts, awaiting_approval, recovering, controls_held, requires_fresh_input, last_error, last_decision, supported_modes."
  },
  ApproveRecovery: {
    category: "motion",
    parameters: ["recovery_id"],
    resultFormat: "vendor-array",
    notes: "Continue Control after a successful Mode 1 recovery. The Pi rechecks upright posture and sends no motor command. Stale or duplicate IDs are rejected. After a timeout never resend: read the status and compare last_decision with the ID."
  },
  DeclineRecovery: {
    category: "motion",
    parameters: ["recovery_id"],
    resultFormat: "vendor-array",
    notes: "Stay stopped: invalidates the pending approval and marks Control stopped. A later Start is a new session."
  }
};
