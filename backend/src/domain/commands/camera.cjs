module.exports = {
  GetCameraStreamUrl: {
    category: "camera",
    parameters: [],
    resultFormat: "vendor-array",
    notes: "Returns stream and snapshot URLs without opening the camera."
  },
  GetCameraConfig: {
    category: "camera",
    parameters: [],
    resultFormat: "vendor-array"
  },
  SetCameraConfig: {
    category: "camera",
    parameters: ["settings"],
    resultFormat: "vendor-array",
    timeoutMs: 15000,
    notes: "Pass a settings object. Camera configuration changes require the camera to be closed."
  },
  GetCameraStatus: {
    category: "camera",
    parameters: [],
    resultFormat: "vendor-array",
    timeoutMs: 15000
  },
  StartCameraPreview: {
    category: "camera",
    parameters: [],
    resultFormat: "vendor-array",
    timeoutMs: 15000
  },
  StopCameraPreview: {
    category: "camera",
    parameters: [],
    resultFormat: "vendor-array",
    timeoutMs: 15000
  }
};
