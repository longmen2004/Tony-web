module.exports = {
  LoadFunc: {
    category: "modes",
    parameters: ["mode"],
    resultFormat: "vendor-array",
    defaults: { mode: 0 },
    timeoutMs: 15000,
    notes: "Loads a robot function. Some modes also reposition the head servos."
  },
  UnloadFunc: {
    category: "modes",
    parameters: [],
    resultFormat: "vendor-array",
    timeoutMs: 15000
  },
  StartFunc: {
    category: "modes",
    parameters: [],
    resultFormat: "vendor-array",
    timeoutMs: 15000
  },
  StopFunc: {
    category: "modes",
    parameters: [],
    resultFormat: "vendor-array",
    timeoutMs: 15000
  },
  FinishFunc: {
    category: "modes",
    parameters: [],
    resultFormat: "vendor-array",
    timeoutMs: 15000
  },
  Heartbeat: {
    category: "modes",
    parameters: [],
    resultFormat: "vendor-array",
    notes: "Extends the active function's keepalive deadline by 7 seconds. Use while controlling a function, not as a general health check."
  },
  GetRunningFunc: {
    category: "modes",
    parameters: [],
    resultFormat: "vendor-array",
    notes: "Compatibility read of the currently loaded mode ID."
  },
  GetModeSession: {
    category: "modes",
    parameters: [],
    resultFormat: "vendor-array",
    notes: "Authoritative Pi lifecycle: loaded_mode_id, running, phase, last_error, revision and updated_at."
  },
  StartJoystickMode: {
    category: "modes",
    parameters: [],
    resultFormat: "vendor-array",
    timeoutMs: 15000,
    notes: "Starts physical joystick/gamepad mode on the robot directly via RPC."
  },
  StopJoystickMode: {
    category: "modes",
    parameters: [],
    resultFormat: "vendor-array",
    timeoutMs: 15000,
    notes: "Stops physical joystick/gamepad mode on the robot directly via RPC."
  }
};
