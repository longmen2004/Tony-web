// Pose Designer V1 (Actions & dance → Pose Designer). Web-side contract only.
//
// These methods are expected in the Pi's RPCServer. They are NOT verified against a live
// robot yet: when the Pi does not have one, the gateway answers ROBOT_METHOD_MISSING
// (JSON-RPC -32601) and the page shows "unsupported".
//
// The browser sends action NAMES only (letters, numbers, underscores, hyphens). The Pi
// decides where files live (/home/pi/TonyPi/UserActions); no path is ever accepted here.
//
// Canonical project / frame shape (also what GetUserAction returns):
//   { schema_version: 1, name: "my_first_action",
//     frames: [ { duration_ms: 500, servos: { "1": 500, "2": 388 } } ] }
// duration_ms is the transition time INTO that frame.

const ACTION_DESIGNER_RULES = {
  name: /^[A-Za-z0-9_-]{1,64}$/,
  durationMs: { min: 100, max: 30000 },
  // The gateway's request body limit (16 KiB) allows about 64 full 16-servo frames.
  maxFrames: 64,
  pulse: { min: 0, max: 1000 },
  busId: { min: 1, max: 253 },
  // V1 plays once only. No infinite loop (repeat 0) and no repeat count.
  repeat: { min: 1, max: 1 }
};

module.exports = {
  GetActionDesignerConfig: {
    category: "action-designer",
    parameters: [],
    resultFormat: "vendor-array",
    notes: "Pose Designer configuration: servos [{id, name, group, min, max}], optional groups {left_leg, right_leg, left_arm, right_arm: [ids]}, duration_ms {min, max}, max_frames. Limits come from the Pi."
  },
  PreviewPose: {
    category: "action-designer",
    parameters: ["frame"],
    resultFormat: "vendor-array",
    timeoutMs: 35000,
    notes: "Moves the robot to one frame {duration_ms, servos:{id: pulse}} over duration_ms. The Pi checks its own limits."
  },
  SaveUserAction: {
    category: "action-designer",
    parameters: ["name", "frames", "overwrite"],
    resultFormat: "vendor-array",
    timeoutMs: 25000,
    failureDetails: ["code"],
    notes: "Saves frames under an action name. overwrite=false must refuse an existing name (expected code action_exists). The Pi chooses the file path."
  },
  ListUserActions: {
    category: "action-designer",
    parameters: [],
    resultFormat: "vendor-array",
    timeoutMs: 15000,
    notes: "Saved user actions: {actions:[{name, frames?, modified?}]} or a list of names."
  },
  GetUserAction: {
    category: "action-designer",
    parameters: ["name"],
    resultFormat: "vendor-array",
    timeoutMs: 15000,
    failureDetails: ["code"],
    notes: "One saved action in the canonical shape {schema_version, name, frames}."
  },
  RenameUserAction: {
    category: "action-designer",
    parameters: ["old_name", "new_name"],
    resultFormat: "vendor-array",
    timeoutMs: 15000,
    failureDetails: ["code"]
  },
  DeleteUserAction: {
    category: "action-designer",
    parameters: ["name"],
    resultFormat: "vendor-array",
    timeoutMs: 15000,
    failureDetails: ["code"]
  },
  PlayUserAction: {
    category: "action-designer",
    parameters: ["name", "repeat"],
    resultFormat: "vendor-array",
    defaults: { repeat: 1 },
    notes: "Plays a saved user action. V1 accepts repeat=1 only (no loop). Acceptance is not completion feedback."
  },
  StopUserAction: {
    category: "action-designer",
    parameters: [],
    resultFormat: "vendor-array",
    notes: "Cooperative stop of a user action or preview; the robot keeps its current pose."
  },
  StopUserActionAndStand: {
    category: "action-designer",
    parameters: [],
    resultFormat: "vendor-array",
    notes: "Stops a user action or preview, then the Pi plays its standing pose."
  }
};

Object.defineProperty(module.exports, "ACTION_DESIGNER_RULES", { value: ACTION_DESIGNER_RULES, enumerable: false });
