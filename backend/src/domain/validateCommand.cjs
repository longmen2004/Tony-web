const commands = require("./commands/index.cjs");
const { AppError } = require("./errors.cjs");
const { PC_MOVEMENT_RULES } = require("./commands/pcMovement.cjs");
const { SERVO_STATUS_RULES } = require("./commands/servoStatus.cjs");
const { SERVO_WORKSPACE_RULES } = require("./commands/servoWorkspace.cjs");
const { ACTION_TIMING_RULES } = require("./commands/actionTiming.cjs");
const { ACTION_DESIGNER_RULES } = require("./commands/actionDesigner.cjs");

function check(condition, message) {
  if (!condition) throw new AppError("INVALID_PARAMS", message);
}
function number(value, name, min = -Infinity, max = Infinity) {
  check(typeof value === "number" && Number.isFinite(value) && value >= min && value <= max,
    name + " must be a finite number from " + min + " to " + max);
}
function integer(value, name, min, max) {
  number(value, name, min, max);
  check(Number.isSafeInteger(value), name + " must be an integer");
}
function string(value, name, max = 128, empty = false) {
  check(typeof value === "string" && value.length <= max &&
    (empty || value.trim().length > 0) && !/[\u0000-\u001f]/.test(value),
  name + " must be " + (empty ? "a" : "a nonempty") + " string of at most " + max + " characters");
}
function oneOf(value, allowed, name) {
  check(allowed.includes(value), name + " must be one of: " + allowed.join(", "));
}
function object(value, name) {
  check(value !== null && typeof value === "object" && !Array.isArray(value), name + " must be an object");
}
function component(value, name) {
  string(value, name);
  check(/^[A-Za-z0-9_-]+$/.test(value), name + " can contain letters, numbers, underscores and hyphens");
}

const SERVO_BOARDS = {
  "hiwonder-bus-servo-controller": ["usb", "gpio"],
  "hiwonder-rasadapter": ["gpio"],
  "waveshare-bus-servo-adapter-a": ["usb", "gpio"]
};
function servoBoard(value, transport) {
  oneOf(value, Object.keys(SERVO_BOARDS), "board");
  oneOf(transport, SERVO_BOARDS[value], "transport");
}
function servoBoardSelection(value) {
  object(value, "selection");
  check(Object.keys(value).sort().join(",") === "board,transport",
    "selection must contain exactly board and transport");
  servoBoard(value.board, value.transport);
}

// The Pi's recovery IDs are uuid4().hex: exactly 32 lowercase hexadecimal characters.
function recoveryId(value) {
  check(typeof value === "string" && /^[0-9a-f]{32}$/.test(value), "recovery_id must be the 32-character ID from the robot status");
}

function pcToken(value) {
  check(typeof value === "string" && PC_MOVEMENT_RULES.token.test(value),
    "token must be 8 to 80 letters, numbers, underscores or hyphens");
}

// Movement duration multiplier: a finite number from 0.85 to 3.0 (larger = slower).
function multiplier(value, name) {
  const { min, max } = PC_MOVEMENT_RULES.multiplier;
  check(typeof value === "number" && Number.isFinite(value) && value >= min && value <= max,
    name + " must be a movement duration multiplier from " + min + " to " + max);
}
// { slow, normal, fast }: exactly these three keys, each a multiplier, slow >= normal >= fast.
function timingProfiles(value) {
  object(value, "profiles");
  const keys = Object.keys(value).sort().join(",");
  check(keys === "fast,normal,slow", "profiles must contain exactly slow, normal and fast");
  for (const name of PC_MOVEMENT_RULES.speeds) multiplier(value[name], name);
  check(value.slow >= value.normal && value.normal >= value.fast, "Use slow >= normal >= fast multipliers");
}

// A physical bus servo ID: integer 0..253. 254 is broadcast and always refused.
function busId(value, name) {
  const { min, max } = SERVO_STATUS_RULES.busId;
  check(value !== 254, name + " must not be 254 (broadcast)");
  integer(value, name, min, max);
}
function busIdList(value) {
  check(Array.isArray(value) && value.length >= 1 && value.length <= SERVO_STATUS_RULES.maxIdsPerRead,
    "servo_ids must be a list of 1 to " + SERVO_STATUS_RULES.maxIdsPerRead + " IDs");
  value.forEach(id => busId(id, "servo ID"));
  check(new Set(value).size === value.length, "Servo IDs must be unique");
}
// The isolation confirmation must be the literal boolean true, never a truthy value.
function confirmedSingleServo(value) {
  check(value === true, "single_servo_connected must be true: confirm exactly one bus servo is physically connected");
}
// "Action duration (seconds)": finite, 0.1..120; go_forward (forward) 0.5..3.0.
// Other action-specific limits come from the action files, so the Pi checks those.
function actionSeconds(action, seconds) {
  const { seconds: range, forwardSeconds, aliases } = ACTION_TIMING_RULES;
  number(seconds, "seconds", range.min, range.max);
  if ((aliases[action] || action) === "go_forward") {
    check(seconds >= forwardSeconds.min && seconds <= forwardSeconds.max,
      "go_forward duration must be from " + forwardSeconds.min + " to " + forwardSeconds.max.toFixed(1) + " seconds");
  }
}
function joystickAction(value) {
  const { joystickActions, aliases } = ACTION_TIMING_RULES;
  oneOf(value, [...joystickActions, ...Object.keys(aliases)], "action");
}

// Pose Designer: action names only (never paths) and canonical frames.
function userActionName(value, name) {
  check(typeof value === "string" && ACTION_DESIGNER_RULES.name.test(value),
    name + " must be 1 to 64 letters, numbers, underscores or hyphens (an action name, not a path)");
}
function poseFrame(frame, name) {
  object(frame, name);
  check(Object.keys(frame).every(key => ["duration_ms", "servos"].includes(key)), name + " accepts only duration_ms and servos");
  const { durationMs, pulse, busId: ids } = ACTION_DESIGNER_RULES;
  integer(frame.duration_ms, name + ".duration_ms", durationMs.min, durationMs.max);
  object(frame.servos, name + ".servos");
  const entries = Object.entries(frame.servos);
  check(entries.length >= 1 && entries.length <= ids.max, name + ".servos must contain at least one servo");
  for (const [id, value] of entries) {
    check(/^[1-9][0-9]{0,2}$/.test(id) && Number(id) <= ids.max, name + ".servos keys must be servo IDs " + ids.min + " to " + ids.max);
    integer(value, name + ".servos[" + id + "]", pulse.min, pulse.max);
  }
}
function poseFrames(frames) {
  check(Array.isArray(frames) && frames.length >= 1 && frames.length <= ACTION_DESIGNER_RULES.maxFrames,
    "frames must be a list of 1 to " + ACTION_DESIGNER_RULES.maxFrames + " frames");
  frames.forEach((frame, index) => poseFrame(frame, "frames[" + index + "]"));
}

function validateCamera(settings) {
  object(settings, "settings");
  const allowed = ["backend", "usb_device", "csi_index", "width", "height", "fps"];
  const keys = Object.keys(settings);
  check(keys.length > 0 && keys.every(key => allowed.includes(key)), "Unknown or empty camera settings");
  for (const key of keys) {
    const value = settings[key];
    if (key === "backend") oneOf(value, ["usb", "csi"], key);
    if (key === "width" || key === "height") {
      integer(value, key, 16, 8192);
      check(value % 2 === 0, key + " must be even");
    }
    if (key === "fps") {
      number(value, key, 0, 120);
      check(value > 0, "fps must be greater than zero");
    }
    if (key === "csi_index" && value !== "auto") integer(value, key, 0, 2147483647);
    if (key === "usb_device" && value !== "auto") {
      if (typeof value === "number") integer(value, key, -1, 2147483647);
      else {
        string(value, key, 512);
        check(value.startsWith("/dev/") && !value.split("/").includes(".."), "usb_device must be an index, auto, or a /dev/ path");
      }
    }
  }
}

function validateServoIds(ids, hardware) {
  const count = hardware?.servo_count ?? 253;
  integer(count, "robot servo_count", 1, 253);
  check(ids.length > 0, "At least one servo ID is required");
  ids.forEach(id => integer(id, "servoId", 1, count));
  check(new Set(ids).size === ids.length, "Servo IDs must be unique");
}

function validateServoMove(params, hardware, pwm, enforceLimits = false) {
  const [duration, count, ...pairs] = params;
  integer(duration, "durationMs", 0, 30000);
  integer(count, "count", 1, pwm ? 2 : 253);
  check(pairs.length === count * 2, "count must match the number of servo ID/pulse pairs");
  const ids = pairs.filter((_, index) => index % 2 === 0);
  if (pwm) {
    ids.forEach(id => integer(id, "PWM servoId", 1, 2));
    check(new Set(ids).size === ids.length, "Servo IDs must be unique");
  } else validateServoIds(ids, hardware);
  for (let index = 0; index < pairs.length; index += 2) {
    const id = pairs[index];
    const pulse = pairs[index + 1];
    integer(pulse, "pulse", pwm ? 500 : 0, pwm ? 2500 : 1000);
    if (!pwm && enforceLimits && hardware?.servos?.[id]) {
      const limits = hardware.servos[id];
      const min = limits.limit_min ?? 0;
      const max = limits.limit_max ?? 1000;
      if (!Number.isFinite(min) || !Number.isFinite(max) || min > max) {
        throw new AppError("INVALID_ROBOT_RESPONSE", "Robot returned invalid servo limits", 502);
      }
      check(pulse >= min && pulse <= max, "pulse is outside configured limits for servo " + id);
    }
  }
}

// Servo Workspace (Status -> Positions). IDs are 1..servo_count once the
// robot's hardware is known; configured per-servo limits still apply.
function workspaceChanges(changes, hardware) {
  check(Array.isArray(changes) && changes.length >= 1, "changes must be a non-empty list of {id, pulse}");
  changes.forEach((change, index) => {
    object(change, "changes[" + index + "]");
    check(Object.keys(change).sort().join(",") === "id,pulse", "changes[" + index + "] must contain exactly id and pulse");
  });
  const { pulse } = SERVO_WORKSPACE_RULES;
  // Same checks as SetBusServoPulse plus configured per-servo workspace limits.
  validateServoMove([0, changes.length, ...changes.flatMap(change => [change.id, change.pulse])], hardware, false, true);
  changes.forEach(change => integer(change.pulse, "pulse", pulse.min, pulse.max));
}
function workspaceDuration(value, range) {
  integer(value, "duration_ms", range.min, range.max);
}
function workspaceIds(ids, hardware) {
  check(Array.isArray(ids), "servo_ids must be a list of servo IDs");
  validateServoIds(ids, hardware);
}

const HARDWARE_METHODS = ["SetServoPulses", "ReleaseServoTorque"];
function needsHardware(method) {
  return commands[method]?.category === "servos" || commands[method]?.category === "imu" || HARDWARE_METHODS.includes(method);
}

function validateCommand(method, input = [], hardware) {
  if (typeof method !== "string" || !Object.hasOwn(commands, method)) {
    throw new AppError("UNKNOWN_COMMAND", "Unknown command: " + (typeof method === "string" ? method.slice(0, 128) : "(invalid method)"));
  }
  check(Array.isArray(input), "Params must be an array");
  const definition = commands[method];
  const names = definition.parameters;
  const rest = names.findIndex(name => name.startsWith("..."));
  const defaults = definition.defaults || {};
  const minimum = names.filter(name => !Object.hasOwn(defaults, name)).length;
  check(input.length >= minimum && (rest >= 0 || input.length <= names.length),
    "Wrong number of parameters for " + method);
  const params = [...input];
  for (let index = params.length; index < names.length; index += 1) {
    if (Object.hasOwn(defaults, names[index])) params.push(defaults[names[index]]);
  }
  if (hardware) {
    object(hardware.hardware, "robot hardware");
    if (definition.unsupportedBackends?.includes(hardware.hardware.bus?.backend)) {
      throw new AppError("UNSUPPORTED_HARDWARE", method + " is unsupported by this robot's bus backend", 501);
    }
    if (definition.category === "imu" && hardware.hardware.imu?.backend !== "mpu6050_i2c") {
      throw new AppError("UNSUPPORTED_HARDWARE", "This IMU API requires mpu6050_i2c", 501);
    }
  }
  const [first, second] = params;
  switch (method) {
    case "echo":
      check(typeof first === "string" && first.length <= 4096, "text must be a string of at most 4096 characters");
      break;
    case "add":
      number(first, "a");
      number(second, "b");
      break;
    case "RunAction":
      component(first, "actionName");
      integer(second, "times", 0, Number.MAX_SAFE_INTEGER);
      break;
    case "RunActionFrom":
      component(first, "library");
      component(second, "actionName");
      integer(params[2], "times", 0, Number.MAX_SAFE_INTEGER);
      break;
    case "StopActionGroup": oneOf(first, ["stopActionGroup"], "command"); break;
    case "StopBusServo": oneOf(first, ["stopAction"], "command"); break;
    case "UnloadBusServo": oneOf(first, ["servoPowerDown"], "command"); break;
    case "LoadBusServo": oneOf(first, ["servoPowerUp"], "command"); break;
    case "GetBusServosPulse": oneOf(first, ["angularReadback"], "command"); break;
    case "GetBusServosDeviation": oneOf(first, ["readDeviation"], "command"); break;
    case "SaveBusServosDeviation": oneOf(first, ["downloadDeviation"], "command"); break;
    case "SingAndDance": integer(first, "number", 0, 4); break;
    case "StandLegsOnly": integer(first, "duration_ms", 100, 30000); break;
    case "SetAutoStandUp":
    case "SetCarryMode": check(typeof first === "boolean", "enabled must be boolean"); break;
    case "ApproveRecovery":
    case "DeclineRecovery": recoveryId(first); break;
    case "SetPWMServo":
    case "set_pwm_servo": validateServoMove(params, hardware, true); break;
    case "SetBusServoPulse": validateServoMove(params, hardware, false); break;
    case "UnloadBusServoIDs":
    case "HoldBusServoIDs": validateServoIds(params, hardware); break;
    case "SetBusServoDeviation":
      validateServoIds([first], hardware);
      integer(second, "deviation", -125, 125);
      break;
    case "StartPCMovement":
      oneOf(first, PC_MOVEMENT_RULES.directions, "direction");
      oneOf(second, PC_MOVEMENT_RULES.speeds, "speed");
      pcToken(params[2]);
      break;
    case "RenewPCMovement": pcToken(first); break;
    case "StopPCMovement": if (first !== null) pcToken(first); break;
    case "KeepMoving":
      oneOf(first, PC_MOVEMENT_RULES.continuousDirections, "direction");
      number(second, "speed", PC_MOVEMENT_RULES.continuousSpeed.min, PC_MOVEMENT_RULES.continuousSpeed.max);
      break;
    case "KeepForward":
    case "KeepBackward":
    case "KeepMoveLeft":
    case "KeepMoveRight":
    case "KeepTurnLeft":
    case "KeepTurnRight":
      number(first, "speed", PC_MOVEMENT_RULES.continuousSpeed.min, PC_MOVEMENT_RULES.continuousSpeed.max);
      break;
    case "RunActionWithSpeed":
      component(first, "action");
      multiplier(second, "duration_multiplier");
      integer(params[2], "repeats", 1, 20);
      component(params[3], "library");
      break;
    case "SetMovementTiming": timingProfiles(first); break;
    case "SetHeadCalibration":
      integer(first, "tilt", 500, 2500);
      integer(second, "pan", 500, 2500);
      break;
    case "CenterHead": integer(first, "duration_ms", 100, 5000); break;
    case "LoadFunc": integer(first, "mode", 0, 18); break;
    case "SetServoCount": integer(first, "count", 1, 253); break;
    case "SetBoardCommunication": oneOf(first, ["usb", "gpio"], "channel"); break;
    case "TestServoBoardConnection": servoBoard(first, second); break;
    case "SetServoBoardConfig": servoBoardSelection(first); break;
    case "GetBusServosStatus": busIdList(first); break;
    case "GetServoWorkspaceStatus":
      // No parameter (or null) means every configured ID: the Pi gets zero parameters.
      if (first === null) params.length = 0;
      else workspaceIds(first, hardware);
      break;
    case "SetServoPulses":
      workspaceChanges(first, hardware);
      workspaceDuration(second, SERVO_WORKSPACE_RULES.durationMs);
      break;
    case "ReleaseServoTorque": workspaceIds(first, hardware); break;
    case "MoveToAssemblyPose": workspaceDuration(first, SERVO_WORKSPACE_RULES.assemblyDurationMs); break;
    case "GetSingleBusServoStatus": confirmedSingleServo(first); break;
    case "SetBusServoID":
      busId(first, "old_id");
      busId(second, "new_id");
      confirmedSingleServo(params[2]);
      break;
    case "ActionForDuration":
      component(first, "action");
      actionSeconds(first, second);
      break;
    case "SetJoystickActionDuration":
      joystickAction(first);
      actionSeconds(first, second);
      break;
    case "GetJoystickCustomActions": break;
    case "SetJoystickCustomAction": {
      const VALID_SLOTS = new Set([
        "SELECT+CROSS", "SELECT+CIRCLE", "SELECT+SQUARE", "SELECT+TRIANGLE",
        "SELECT+L1", "SELECT+L2", "SELECT+R1", "SELECT+R2",
        "CROSS", "CIRCLE", "SQUARE", "TRIANGLE", "L1", "L2", "R1", "R2",
        "PSB_CROSS", "PSB_CIRCLE", "PSB_SQUARE", "PSB_TRIANGLE", "PSB_L1", "PSB_L2", "PSB_R1", "PSB_R2"
      ]);
      check(typeof first === "string" && VALID_SLOTS.has(first.trim().toUpperCase()), "slot must be a valid SELECT+button slot");
      check(typeof second === "string", "action_name must be a string");
      if (second !== "") check(ACTION_DESIGNER_RULES.name.test(second), "action_name must be 1..64 safe characters or empty string");
      break;
    }
    case "SetJoystickCustomActions": {
      const VALID_SLOTS = new Set([
        "SELECT+CROSS", "SELECT+CIRCLE", "SELECT+SQUARE", "SELECT+TRIANGLE",
        "SELECT+L1", "SELECT+L2", "SELECT+R1", "SELECT+R2",
        "CROSS", "CIRCLE", "SQUARE", "TRIANGLE", "L1", "L2", "R1", "R2",
        "PSB_CROSS", "PSB_CIRCLE", "PSB_SQUARE", "PSB_TRIANGLE", "PSB_L1", "PSB_L2", "PSB_R1", "PSB_R2"
      ]);
      object(first, "bindings");
      const entries = Object.entries(first);
      check(entries.length > 0 && entries.length <= 8, "bindings must contain 1..8 slot entries");
      for (const [slot, name] of entries) {
        check(VALID_SLOTS.has(slot.trim().toUpperCase()), "Unknown joystick custom action slot: " + slot);
        check(typeof name === "string", "action_name for " + slot + " must be a string");
        if (name !== "") check(ACTION_DESIGNER_RULES.name.test(name), "action_name for " + slot + " must be 1..64 safe characters or empty string");
      }
      break;
    }
    case "SetCameraConfig": validateCamera(first); break;
    case "PreviewPose": poseFrame(first, "frame"); break;
    case "SaveUserAction":
      userActionName(first, "name");
      poseFrames(second);
      check(typeof params[2] === "boolean", "overwrite must be true or false");
      break;
    case "GetUserAction":
    case "DeleteUserAction": userActionName(first, "name"); break;
    case "RenameUserAction":
      userActionName(first, "old_name");
      userActionName(second, "new_name");
      check(first !== second, "new_name must differ from old_name");
      break;
    case "PlayUserAction":
      userActionName(first, "name");
      integer(second, "repeat", ACTION_DESIGNER_RULES.repeat.min, ACTION_DESIGNER_RULES.repeat.max);
      break;
    case "StartIMUCalibration":
      oneOf(first, ["gyro", "accel6"], "kind");
      integer(second, "samples", 100, 1000);
      break;
    case "CaptureIMUCalibrationPose":
      string(first, "jobId");
      oneOf(second, ["x_pos", "x_neg", "y_pos", "y_neg", "z_pos", "z_neg"], "pose");
      break;
    case "GetIMUCalibrationStatus":
      if (first !== null) string(first, "jobId");
      break;
    case "SaveIMUCalibration":
    case "CancelIMUCalibration": string(first, "jobId"); break;
    case "SetLABValue":
      object(first, "labValue");
      check(Object.keys(first).every(key => ["color", "min", "max"].includes(key)), "Unknown LAB setting");
      string(first.color, "color", 64);
      for (const key of ["min", "max"]) {
        check(Array.isArray(first[key]) && first[key].length === 3, key + " must contain three LAB values");
        first[key].forEach(value => integer(value, key, 0, 255));
      }
      check(first.min.every((value, index) => value <= first.max[index]), "LAB min must not exceed max");
      break;
    case "SaveLABValue": string(first, "color", 64, true); break;
    case "SetPoint":
      oneOf(first, [2, 4, 5], "mode");
      check(Array.isArray(second) && second.length === 2, "point must be [x, y]");
      second.forEach(value => number(value, "normalized coordinate", 0, 1));
      break;
    case "SetThreshold":
      oneOf(first, [2, 4, 5], "mode");
      number(second, "threshold", 0, 1);
      break;
    case "GetRGBValue": oneOf(first, [2, 4, 5], "mode"); break;
    case "StartJointCalibration": break;
    case "PreviewJointPulse":
    case "SaveJointReference":
      string(first, "joint_name", 64);
      integer(second, "pulse", 0, 1000);
      break;
    case "TestJointDirection":
      string(first, "joint_name", 64);
      integer(second, "delta", -100, 100);
      if (second === 0) throw new AppError("INVALID_PARAMS", "delta must be non-zero");
      break;
    case "SaveJointDirection":
      string(first, "joint_name", 64);
      oneOf(second, [1, -1], "sign");
      break;
    case "FinishJointCalibration":
      check(typeof first === "boolean", "apply must be a boolean");
      integer(second, "durationMs", 100, 10000);
      break;
    case "PreviewStandPitchCorrection":
      integer(first, "durationMs", 100, 30000);
      break;
    case "SetAPIKey":
    case "SetLLMKey":
    case "SetVLLMKey": string(first, "apiKey", 8192); break;
    default:
      // Every remaining registered command takes no parameters.
      check(names.length === 0, "No parameter validator defined for " + method);
  }
  return { definition, params };
}

module.exports = { timingProfiles, validateCommand, needsHardware };
