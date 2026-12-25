const test = require("node:test");
const assert = require("node:assert/strict");
const commands = require("../src/domain/commands/index.cjs");
const { validateCommand } = require("../src/domain/validateCommand.cjs");
const { normalizeRobotResult } = require("../src/domain/robotResult.cjs");
const { hardware, validParams } = require("./fixtures.cjs");

test("catalog covers the 128 robot API contract examples exactly", () => {
  assert.equal(Object.keys(commands).length, 128);
  assert.deepEqual(Object.keys(commands).sort(), Object.keys(validParams).sort());
  const counts = {};
  for (const definition of Object.values(commands)) {
    counts[definition.category] = (counts[definition.category] || 0) + 1;
    assert.equal(typeof definition.readOnly, "boolean");
  }
  assert.deepEqual(counts, { motion: 34, head: 3, servos: 12, "servo-status": 3, "servo-workspace": 5, modes: 13, camera: 6, imu: 9, vision: 7, config: 8, ai: 4, system: 3, "action-designer": 10, "joint-calibration": 6, "stand-pitch-calibration": 5 });
});

for (const [method, params] of Object.entries(validParams)) {
  test("valid input: " + method, () => {
    const compatible = structuredClone(hardware);
    if (commands[method].unsupportedBackends) compatible.hardware.bus.backend = "legacy";
    assert.doesNotThrow(() => validateCommand(method, params, compatible));
    const missing = params.length ? [] : [123];
    if (!commands[method].defaults) assert.throws(() => validateCommand(method, missing));
  });
}

test("recovery approval needs the exact 32-character recovery_id from the robot", () => {
  const id = "0123456789abcdef0123456789abcdef";
  for (const method of ["ApproveRecovery", "DeclineRecovery"]) {
    assert.doesNotThrow(() => validateCommand(method, [id]));
    for (const bad of [[], [""], [null], [123], [id.slice(1)], [id + "0"], [id.toUpperCase()], ["../" + id.slice(3)], [id, "extra"]]) {
      assert.throws(() => validateCommand(method, bad), { code: "INVALID_PARAMS" }, `${method} ${JSON.stringify(bad)}`);
    }
  }
  assert.equal(commands.ApproveRecovery.readOnly, false, "approval is a write");
  assert.equal(commands.GetRecoveryStatus.readOnly, true);
});

test("PC movement parameters are validated before reaching the robot", () => {
  for (const direction of ["forward", "backward", "rotate_left", "rotate_right", "shift_left", "shift_right"]) {
    for (const speed of ["slow", "normal", "fast"]) assert.doesNotThrow(() => validateCommand("StartPCMovement", [direction, speed, "abcd-1234"]));
  }
  for (const params of [["left", "normal", "abcd-1234"], ["forward", "medium", "abcd-1234"], ["forward", "normal", "short"],
    ["forward", "normal", "has space here"], ["forward", "normal", "x".repeat(81)], ["forward", "normal"]]) {
    assert.throws(() => validateCommand("StartPCMovement", params), { code: "INVALID_PARAMS" });
  }
  assert.throws(() => validateCommand("RenewPCMovement", []), { code: "INVALID_PARAMS" });
  assert.throws(() => validateCommand("RenewPCMovement", ["bad token!"]), { code: "INVALID_PARAMS" });
  assert.deepEqual(validateCommand("StopPCMovement", []).params, [null]); // stop any session
  assert.throws(() => validateCommand("StopPCMovement", ["bad"]), { code: "INVALID_PARAMS" });
  assert.throws(() => validateCommand("GetPCMovementStatus", [1]), { code: "INVALID_PARAMS" });
  assert.equal(commands.GetPCMovementStatus.readOnly, true);
});

test("speed-aware actions, timing profiles and head calibration are validated", () => {
  // Movement duration multiplier: 0.85..3.0, finite numbers only.
  for (const value of [0.85, 1, 2.5, 3]) assert.doesNotThrow(() => validateCommand("RunActionWithSpeed", ["back_one_step", value, 1, "ActionGroups"]));
  for (const value of [0.84, 3.01, Infinity, NaN, "1", true, null]) {
    assert.throws(() => validateCommand("RunActionWithSpeed", ["back_one_step", value, 1, "ActionGroups"]), { code: "INVALID_PARAMS" }, String(value));
  }
  assert.deepEqual(validateCommand("RunActionWithSpeed", ["wave"]).params, ["wave", 1, 1, "ActionGroups"]);
  for (const repeats of [0, 21, 1.5]) assert.throws(() => validateCommand("RunActionWithSpeed", ["wave", 1, repeats, "ActionGroups"]), { code: "INVALID_PARAMS" });
  assert.throws(() => validateCommand("RunActionWithSpeed", ["../wave", 1, 1, "ActionGroups"]), { code: "INVALID_PARAMS" });
  // Profiles: all three, in range, slow >= normal >= fast.
  assert.doesNotThrow(() => validateCommand("SetMovementTiming", [{ slow: 1, normal: 1, fast: 1 }]));
  for (const profiles of [{ slow: 2, normal: 1 }, { slow: 2, normal: 1, fast: 0.85, turbo: 0.9 }, { slow: 1, normal: 2, fast: 0.9 },
    { slow: 2, normal: 0.9, fast: 1 }, { slow: 3.5, normal: 1, fast: 0.9 }, { slow: 2, normal: 1, fast: 0.5 }, { slow: "2", normal: 1, fast: 0.9 }, [2, 1, 0.9]]) {
    assert.throws(() => validateCommand("SetMovementTiming", [profiles]), { code: "INVALID_PARAMS" }, JSON.stringify(profiles));
  }
  assert.throws(() => validateCommand("SetHeadCalibration", [499, 1457]), { code: "INVALID_PARAMS" });
  assert.throws(() => validateCommand("SetHeadCalibration", [933.5, 1457]), { code: "INVALID_PARAMS" });
  assert.deepEqual(validateCommand("CenterHead", []).params, [500]);
  for (const ms of [99, 5001, 250.5]) assert.throws(() => validateCommand("CenterHead", [ms]), { code: "INVALID_PARAMS" });
  assert.equal(commands.GetMovementTiming.readOnly, true);
  assert.equal(commands.GetHeadCalibration.readOnly, true);
});

test("optional defaults are filled without changing the caller's array", () => {
  const input = [];
  assert.deepEqual(validateCommand("StartIMUCalibration", input).params, ["gyro", 200]);
  assert.deepEqual(validateCommand("StartIMUCalibration", ["accel6"]).params, ["accel6", 200]);
  assert.deepEqual(validateCommand("GetIMUCalibrationStatus", []).params, [null]);
  assert.deepEqual(validateCommand("SaveLABValue", []).params, [""]);
  assert.deepEqual(input, []);
});

const invalidCases = [
  ["NotACommand", []], ["toString", []], [{ toString: {} }, []], ["add", null], ["add", [10]],
  ["add", [10, "20"]], ["add", [NaN, 2]], ["echo", [{}]],
  ["SetAutoStandUp", [1]], ["RunAction", ["../escape", 1]], ["RunAction", ["stand", -1]],
  ["RunActionFrom", ["../bad", "stand", 1]], ["SingAndDance", [5]],
  ["StopActionGroup", ["stopAction"]], ["LoadFunc", [19]],
  ["SetBusServoPulse", [500, 2, 1, 500]], ["SetBusServoPulse", [500, 1, 1, 1001]],
  ["SetBusServoPulse", [500, 1, 17, 500]], ["SetBusServoPulse", [500, 2, 1, 500, 1, 600]],
  ["SetPWMServo", [500, 1, 3, 1500]], ["set_pwm_servo", [500, 1, 1, 3000]],
  ["HoldBusServoIDs", []], ["HoldBusServoIDs", [0]], ["HoldBusServoIDs", [17]],
  ["SetServoCount", [true]], ["SetServoCount", [254]],
  ["SetCameraConfig", [{}]], ["SetCameraConfig", [{ arbitrary: true }]],
  ["SetCameraConfig", [{ width: 641 }]], ["SetCameraConfig", [{ fps: 0 }]],
  ["SetCameraConfig", [{ usb_device: "/dev/../etc/passwd" }]],
  ["StartIMUCalibration", ["bad", 200]], ["StartIMUCalibration", ["gyro", 99]],
  ["CaptureIMUCalibrationPose", ["job", "invalid"]],
  ["SetPoint", [5, [320, 240]]], ["SetPoint", [6, [0.5, 0.5]]],
  ["SetThreshold", [5, 1.1]], ["SetAPIKey", ["secret\ninjection"]],
  ["SetLABValue", [{ color: "red", min: [255, 0, 0], max: [0, 255, 255] }]]
];
for (const [index, [method, params]] of invalidCases.entries()) {
  test("reject invalid input " + index + ": " + (typeof method === "string" ? method : "invalid method"), () => {
    assert.throws(() => validateCommand(method, params, hardware), error => error.code === "INVALID_PARAMS" || error.code === "UNKNOWN_COMMAND");
  });
}

test("registered but unsupported calibration methods fail before execution", () => {
  for (const method of ["SetBusServoDeviation", "GetBusServosDeviation", "SaveBusServosDeviation"]) {
    assert.throws(() => validateCommand(method, validParams[method], hardware), { code: "UNSUPPORTED_HARDWARE" });
  }
  const incompatible = structuredClone(hardware);
  incompatible.hardware.imu.backend = "legacy";
  assert.throws(() => validateCommand("GetIMUData", [], incompatible), { code: "UNSUPPORTED_HARDWARE" });
});

test("vendor failure and raw results are interpreted correctly", () => {
  assert.equal(normalizeRobotResult("add", 30, commands.add), 30);
  assert.equal(normalizeRobotResult("NetWorkTest", [true, false, "NetWorkTest"], commands.NetWorkTest), false);
  assert.deepEqual(normalizeRobotResult("LoadFunc", [true, []], commands.LoadFunc), []);
  assert.deepEqual(normalizeRobotResult("SetPoint", [true, [], "set_point"], commands.SetPoint), []);
  assert.throws(() => normalizeRobotResult("LoadFunc", [false, "E04"], commands.LoadFunc), { code: "ROBOT_REJECTED" });
  assert.throws(() => normalizeRobotResult("LoadFunc", { ok: true }, commands.LoadFunc), { code: "INVALID_ROBOT_RESPONSE" });
  assert.throws(() => normalizeRobotResult("add", "30", commands.add), { code: "INVALID_ROBOT_RESPONSE" });
});
