module.exports = {
  SetPWMServo: {
    category: "servos",
    parameters: ["durationMs", "count", "...servoIdPulsePairs"],
    resultFormat: "vendor-array",
    notes: "Flat params: [durationMs, count, id, pulse, ...]. Channels 1 or 2; channel 2 includes its configured trim."
  },
  set_pwm_servo: {
    category: "servos",
    parameters: ["durationMs", "count", "...servoIdPulsePairs"],
    resultFormat: "vendor-array",
    notes: "Flat params: [durationMs, count, id, pulse, ...]. Channels 1 or 2; this method does not add channel 2 trim."
  },
  SetBusServoPulse: {
    category: "servos",
    parameters: ["durationMs", "count", "...servoIdPulsePairs"],
    resultFormat: "vendor-array",
    notes: "Flat params: [durationMs, count, id, pulse, ...]. Use the robot's configured servo IDs and position limits."
  },
  GetBusServosPulse: {
    category: "servos",
    parameters: ["command"],
    resultFormat: "vendor-array",
    timeoutMs: 10000,
    exampleParams: ["angularReadback"]
  },
  UnloadBusServo: {
    category: "servos",
    parameters: ["command"],
    resultFormat: "vendor-array",
    exampleParams: ["servoPowerDown"],
    notes: "Releases holding force on all bus servos. Support the robot before calling."
  },
  UnloadBusServoIDs: {
    category: "servos",
    parameters: ["...servoIds"],
    resultFormat: "vendor-array",
    notes: "Flat IDs, such as [1, 2]. Releases holding force on the selected servos; support the robot."
  },
  HoldBusServoIDs: {
    category: "servos",
    parameters: ["...servoIds"],
    resultFormat: "vendor-array",
    notes: "Reads all selected positions, then sends them as hold targets. A successful reply reports transmission, not physical torque feedback."
  },
  LoadBusServo: {
    category: "servos",
    parameters: ["command"],
    resultFormat: "vendor-array",
    exampleParams: ["servoPowerUp"],
    notes: "Asks all bus servos to hold their sampled positions. Keep the robot supported and still."
  },
  StopBusServo: {
    category: "servos",
    parameters: ["command"],
    resultFormat: "vendor-array",
    exampleParams: ["stopAction"],
    notes: "Calls the action player's cooperative stop; this is not an immediate hardware emergency stop."
  },
  SetBusServoDeviation: {
    category: "servos",
    parameters: ["servoId", "deviation"],
    resultFormat: "vendor-array",
    unsupportedBackends: ["bus_servo_controller"]
  },
  GetBusServosDeviation: {
    category: "servos",
    parameters: ["command"],
    resultFormat: "vendor-array",
    exampleParams: ["readDeviation"],
    unsupportedBackends: ["bus_servo_controller"]
  },
  SaveBusServosDeviation: {
    category: "servos",
    parameters: ["command"],
    resultFormat: "vendor-array",
    exampleParams: ["downloadDeviation"],
    unsupportedBackends: ["bus_servo_controller"]
  }
};
