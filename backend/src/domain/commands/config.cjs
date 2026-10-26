module.exports = {
  GetHardwareConfig: {
    category: "config",
    parameters: [],
    resultFormat: "raw"
  },
  GetServoCount: {
    category: "config",
    parameters: [],
    resultFormat: "vendor-array"
  },
  SetServoCount: {
    category: "config",
    parameters: ["count"],
    resultFormat: "vendor-array",
    notes: "Saves the bus servo count and changes the IDs included in later bulk servo commands."
  }
};
