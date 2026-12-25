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
  },
  GetJoystickCustomActions: {
    category: "modes",
    readOnly: true,
    parameters: [],
    resultFormat: "vendor-array",
    timeoutMs: 15000,
    notes: "Reads the 8 SELECT+button custom action bindings persisted on the robot (joystick_custom_actions.json)."
  },
  SetJoystickCustomAction: {
    category: "modes",
    parameters: ["slot", "action_name"],
    resultFormat: "vendor-array",
    timeoutMs: 15000,
    notes: "Binds one SELECT+button slot to a custom action name (or empty string to clear). Applied live by joystick.service."
  },
  SetJoystickCustomActions: {
    category: "modes",
    parameters: ["bindings"],
    resultFormat: "vendor-array",
    timeoutMs: 15000,
    notes: "Batch-updates multiple SELECT+button bindings from a {slot: action_name} object."
  }
};
