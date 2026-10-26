module.exports = {
  GetIMUCalibrationSettings: {
    category: 'imu', parameters: [], resultFormat: 'vendor-array'
  },
  GetIMUCalibration: {
    category: "imu",
    parameters: [],
    resultFormat: "vendor-array"
  },
  GetIMUData: {
    category: "imu",
    parameters: [],
    resultFormat: "vendor-array"
  },
  StartIMUCalibration: {
    category: "imu",
    parameters: ["kind", "samples"],
    resultFormat: "vendor-array",
    defaults: { kind: "gyro", samples: 200 },
    notes: "Starts an asynchronous calibration job; saving the result is a separate command."
  },
  CaptureIMUCalibrationPose: {
    category: "imu",
    parameters: ["jobId", "pose"],
    resultFormat: "vendor-array",
    notes: "Pose is x_pos, x_neg, y_pos, y_neg, z_pos, or z_neg."
  },
  GetIMUCalibrationStatus: {
    category: "imu",
    parameters: ["jobId"],
    resultFormat: "vendor-array",
    defaults: { jobId: null }
  },
  SaveIMUCalibration: {
    category: "imu",
    parameters: ["jobId"],
    resultFormat: "vendor-array"
  },
  CancelIMUCalibration: {
    category: "imu",
    parameters: ["jobId"],
    resultFormat: "vendor-array"
  },
  ResetIMUCalibration: {
    category: "imu",
    parameters: [],
    resultFormat: "vendor-array"
  }
};
