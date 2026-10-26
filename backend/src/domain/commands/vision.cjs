module.exports = {
  SetLABValue: {
    category: "vision",
    parameters: ["labValue"],
    resultFormat: "vendor-array",
    notes: "Pass one object: { color, min: [L, A, B], max: [L, A, B] }."
  },
  GetLABValue: {
    category: "vision",
    parameters: [],
    resultFormat: "vendor-array"
  },
  SaveLABValue: {
    category: "vision",
    parameters: ["color"],
    resultFormat: "vendor-array",
    defaults: { color: "" },
    notes: "The current handler saves all LAB values regardless of the color argument."
  },
  HaveLABAdjust: {
    category: "vision",
    parameters: [],
    resultFormat: "vendor-array",
    notes: "The current robot API always returns true; this is not a live readiness check."
  },
  SetPoint: {
    category: "vision",
    parameters: ["mode", "point"],
    resultFormat: "vendor-array",
    notes: "Mode must be 2, 4, or 5; point is normalized [x, y], with both values from 0 to 1. The current mode 4 handler returns no result and can report a timeout after applying the point."
  },
  SetThreshold: {
    category: "vision",
    parameters: ["mode", "threshold"],
    resultFormat: "vendor-array",
    notes: "Mode must be 2, 4, or 5. The current mode 4 handler returns no result and can report a timeout after applying the threshold."
  },
  GetRGBValue: {
    category: "vision",
    parameters: ["mode"],
    resultFormat: "vendor-array",
    notes: "Mode must be 2, 4, or 5; returns the picked RGB color, or an empty list if none is available."
  }
};
