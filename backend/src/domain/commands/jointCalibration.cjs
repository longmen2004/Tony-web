module.exports = {
  StartJointCalibration: {
    category: "joint-calibration",
    parameters: [],
    resultFormat: "vendor-array",
    notes: "Starts an interactive joint calibration session on the robot and returns joint definitions."
  },
  PreviewJointPulse: {
    category: "joint-calibration",
    parameters: ["jointName", "pulse"],
    resultFormat: "vendor-array",
    notes: "Moves one joint (non-empty joint_name string) to a preview pulse (0-1000) without saving."
  },
  SaveJointReference: {
    category: "joint-calibration",
    parameters: ["jointName", "pulse"],
    resultFormat: "vendor-array",
    notes: "Saves the reference pulse (0-1000) for one joint (non-empty joint_name string)."
  },
  TestJointDirection: {
    category: "joint-calibration",
    parameters: ["jointName", "delta"],
    defaults: { delta: 10 },
    resultFormat: "vendor-array",
    notes: "Moves one joint by a small delta (e.g. +10) to verify physical direction."
  },
  SaveJointDirection: {
    category: "joint-calibration",
    parameters: ["jointName", "sign"],
    resultFormat: "vendor-array",
    notes: "Saves the direction sign (+1 or -1) for one joint (non-empty joint_name string)."
  },
  FinishJointCalibration: {
    category: "joint-calibration",
    parameters: ["apply", "durationMs"],
    defaults: { apply: true, durationMs: 3000 },
    resultFormat: "vendor-array",
    notes: "Finishes joint calibration, optionally applying and moving to the calibrated pose over durationMs."
  }
};
