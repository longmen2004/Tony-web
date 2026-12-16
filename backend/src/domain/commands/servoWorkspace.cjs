// Servo Workspace on the Pi (Status -> Positions): direct pulse writes, torque
// release and the two whole-robot poses. All five are `routeOnly`: the generic
// /commands route refuses them, so they are only sent by the V2 command gateway
// (/api/v2/robots/:id/servos/positions, /servos/torque, /servos/pose-moves),
// which adds the confirmations, the walking interlock and the command record.
//
// The Pi itself rejects every mutation while an active mode, PC movement,
// action, recovery, IMU calibration or other body owner makes a direct servo
// move unsafe, and stops joystick.service before an accepted move.

const PULSE = { min: 0, max: 1000 };             // bus servo ticks
const DURATION_MS = { min: 20, max: 30000, default: 500 };
const ASSEMBLY_DURATION_MS = { min: 100, max: 5000, default: 1500 };
const POSES = ["initial", "assembly"];

module.exports = {
  GetServoWorkspaceStatus: {
    category: "servo-workspace",
    parameters: ["servo_ids"],
    defaults: { servo_ids: null },
    resultFormat: "vendor-array",
    timeoutMs: 8000,
    routeOnly: "servo-workspace",
    notes: "Measured pulse per configured ID (or the listed IDs) with servo_count, pulse_unit ticks and pulse_range 0..1000. The Status page still reads positions through GetBusServosStatus."
  },
  SetServoPulses: {
    category: "servo-workspace",
    parameters: ["changes", "duration_ms"],
    defaults: { duration_ms: DURATION_MS.default },
    resultFormat: "vendor-array",
    timeoutMs: 10000,
    routeOnly: "servo-workspace",
    notes: "One write of 1..servo_count unique {id, pulse} changes (0..1000 ticks) over 20..30000 ms. Replies accepted, sent_ids, duration_ms."
  },
  ReleaseServoTorque: {
    category: "servo-workspace",
    parameters: ["servo_ids"],
    resultFormat: "vendor-array",
    timeoutMs: 10000,
    routeOnly: "servo-workspace",
    notes: "Unloads the listed unique IDs. The controller does not report torque state: acknowledged is false."
  },
  ResetServoPose: {
    category: "servo-workspace",
    parameters: [],
    resultFormat: "vendor-array",
    timeoutMs: 15000,
    routeOnly: "servo-workspace",
    notes: "Starts body stand_slow and moves both PWM head servos to their saved calibrated centers."
  },
  MoveToAssemblyPose: {
    category: "servo-workspace",
    parameters: ["duration_ms"],
    defaults: { duration_ms: ASSEMBLY_DURATION_MS.default },
    resultFormat: "vendor-array",
    timeoutMs: 15000,
    routeOnly: "servo-workspace",
    notes: "Moves every configured bus servo to pulse 500 and both PWM head servos to raw 1500 us over 100..5000 ms. The robot must be supported."
  }
};

Object.defineProperty(module.exports, "SERVO_WORKSPACE_RULES", {
  value: { pulse: PULSE, durationMs: DURATION_MS, assemblyDurationMs: ASSEMBLY_DURATION_MS, poses: POSES },
  enumerable: false
});
