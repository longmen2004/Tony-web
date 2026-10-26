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
    notes: "Placeholder in the current robot API: always reports mode 0."
  }
};
