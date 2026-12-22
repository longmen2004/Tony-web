module.exports = {
  StartStandPitchCalibration: {
    category: "stand-pitch-calibration",
    parameters: [],
    resultFormat: "vendor-array",
    timeoutMs: 15000,
    notes: "Starts a stand pitch calibration session on the robot."
  },
  MeasureStandPitch: {
    category: "stand-pitch-calibration",
    parameters: [],
    resultFormat: "vendor-array",
    timeoutMs: 15000,
    notes: "Reads IMU pitch angle and calculates standing pitch correction offsets."
  },
  PreviewStandPitchCorrection: {
    category: "stand-pitch-calibration",
    parameters: ["durationMs"],
    defaults: { durationMs: 3000 },
    resultFormat: "vendor-array",
    timeoutMs: 15000,
    notes: "Applies the calculated stand pitch correction as a preview over durationMs without saving."
  },
  SaveStandPitchCalibration: {
    category: "stand-pitch-calibration",
    parameters: [],
    resultFormat: "vendor-array",
    timeoutMs: 15000,
    notes: "Saves the stand pitch correction to disk and updates the standing pose."
  },
  CancelStandPitchCalibration: {
    category: "stand-pitch-calibration",
    parameters: [],
    resultFormat: "vendor-array",
    timeoutMs: 15000,
    notes: "Cancels the active stand pitch calibration session without saving."
  }
};
