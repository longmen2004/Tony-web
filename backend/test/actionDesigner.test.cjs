// Pose Designer V1: gateway catalog and validation of the web-side contract.
// No robot is contacted; the command service tests use a simulated callRobot.
const test = require("node:test");
const assert = require("node:assert/strict");
const commands = require("../src/domain/commands/index.cjs");
const { ACTION_DESIGNER_RULES } = require("../src/domain/commands/actionDesigner.cjs");
const { validateCommand } = require("../src/domain/validateCommand.cjs");
const { createCommandService } = require("../src/services/commandService.cjs");
const { createRobotRepository } = require("../src/repositories/robotRepository.cjs");
const { robot } = require("./fixtures.cjs");

const METHODS = ["GetActionDesignerConfig", "PreviewPose", "SaveUserAction", "ListUserActions", "GetUserAction",
  "RenameUserAction", "DeleteUserAction", "PlayUserAction", "StopUserAction", "StopUserActionAndStand"];
const frame = (extra = {}) => ({ duration_ms: 500, servos: { 1: 500, 2: 388 }, ...extra });

test("all ten Pose Designer methods are registered; queries are read-only", () => {
  for (const method of METHODS) {
    assert.equal(commands[method]?.category, "action-designer", method);
    assert.equal(commands[method].routeOnly, undefined, method + " uses the generic /commands route");
  }
  const readOnly = METHODS.filter(method => commands[method].readOnly);
  assert.deepEqual(readOnly.sort(), ["GetActionDesignerConfig", "GetUserAction", "ListUserActions"]);
  assert.deepEqual(commands.SaveUserAction.failureDetails, ["code"], "duplicate-name refusals keep their code");
});

test("action names never accept paths or unsafe characters", () => {
  assert.doesNotThrow(() => validateCommand("GetUserAction", ["my_first_action"]));
  assert.doesNotThrow(() => validateCommand("GetUserAction", ["Wave-2"]));
  for (const bad of ["", " ", "../secret", "a/b", "a\\b", "my action", "x.d6a", "/home/pi/TonyPi/UserActions/x", "x".repeat(65), 12, null]) {
    for (const method of ["GetUserAction", "DeleteUserAction"]) {
      assert.throws(() => validateCommand(method, [bad]), { code: "INVALID_PARAMS" }, `${method} ${JSON.stringify(bad)}`);
    }
    assert.throws(() => validateCommand("SaveUserAction", [bad, [frame()], false]), { code: "INVALID_PARAMS" });
    assert.throws(() => validateCommand("RenameUserAction", ["ok_name", bad]), { code: "INVALID_PARAMS" });
    assert.throws(() => validateCommand("PlayUserAction", [bad, 1]), { code: "INVALID_PARAMS" });
  }
  assert.throws(() => validateCommand("RenameUserAction", ["same", "same"]), { code: "INVALID_PARAMS" });
});

test("frames: duration_ms 100..30000, servo IDs 1..253, integer pulses 0..1000, no extra keys", () => {
  assert.doesNotThrow(() => validateCommand("PreviewPose", [frame()]));
  assert.doesNotThrow(() => validateCommand("PreviewPose", [frame({ duration_ms: 100 })]));
  assert.doesNotThrow(() => validateCommand("PreviewPose", [frame({ duration_ms: 30000 })]));
  const bad = [
    frame({ duration_ms: 99 }), frame({ duration_ms: 30001 }), frame({ duration_ms: 250.5 }), frame({ duration_ms: "500" }),
    frame({ servos: {} }), frame({ servos: { 0: 500 } }), frame({ servos: { 254: 500 } }), frame({ servos: { "01": 500 } }),
    frame({ servos: { abc: 500 } }), frame({ servos: { 1: 1001 } }), frame({ servos: { 1: -1 } }), frame({ servos: { 1: 500.5 } }),
    frame({ servos: { 1: "500" } }), frame({ servos: [500] }), frame({ path: "/tmp/x" }), [frame()], null
  ];
  for (const value of bad) assert.throws(() => validateCommand("PreviewPose", [value]), { code: "INVALID_PARAMS" }, JSON.stringify(value));
});

test("SaveUserAction needs 1..64 valid frames and a boolean overwrite", () => {
  assert.doesNotThrow(() => validateCommand("SaveUserAction", ["my_first_action", [frame()], false]));
  assert.doesNotThrow(() => validateCommand("SaveUserAction", ["my_first_action", Array(ACTION_DESIGNER_RULES.maxFrames).fill(frame()), true]));
  for (const params of [["a", [], false], ["a", Array(ACTION_DESIGNER_RULES.maxFrames + 1).fill(frame()), false], ["a", [frame({ duration_ms: 50 })], false],
    ["a", [frame()], "true"], ["a", [frame()], 1], ["a", [frame()]], ["a", frame(), false]]) {
    assert.throws(() => validateCommand("SaveUserAction", params), { code: "INVALID_PARAMS" }, JSON.stringify(params).slice(0, 80));
  }
});

test("PlayUserAction plays once only: repeat 1; 0 (loop) and counts are refused", () => {
  assert.deepEqual(validateCommand("PlayUserAction", ["wave"]).params, ["wave", 1]);
  assert.doesNotThrow(() => validateCommand("PlayUserAction", ["wave", 1]));
  for (const repeat of [0, 2, -1, 1.5, "1", true, null]) {
    assert.throws(() => validateCommand("PlayUserAction", ["wave", repeat]), { code: "INVALID_PARAMS" }, String(repeat));
  }
  for (const method of ["GetActionDesignerConfig", "ListUserActions", "StopUserAction", "StopUserActionAndStand"]) {
    assert.throws(() => validateCommand(method, [1]), { code: "INVALID_PARAMS" }, method + " takes no parameters");
  }
});

function service(callRobot) {
  const repository = createRobotRepository();
  repository.saveRobot(robot);
  return createCommandService({ repository, callRobot });
}

test("a Pi without the method answers ROBOT_METHOD_MISSING (unsupported, nothing ran)", async () => {
  const commandsService = service(async () => { const error = new Error("missing"); error.code = "ROBOT_RPC_ERROR"; error.details = { rpcCode: -32601 }; throw error; });
  await assert.rejects(commandsService.sendCommand(robot.id, "GetActionDesignerConfig", []), { code: "ROBOT_METHOD_MISSING", status: 501 });
  await assert.rejects(commandsService.sendCommand(robot.id, "PreviewPose", [frame()]), error => error.code === "ROBOT_METHOD_MISSING" && !error.details.outcomeUnknown);
});

test("a duplicate-name refusal keeps code action_exists; Stop is not blocked by a running preview", async () => {
  let release;
  const calls = [];
  const commandsService = service(async (ip, method) => {
    calls.push(method);
    if (method === "SaveUserAction") return [false, { error: "Action already exists", code: "action_exists" }];
    if (method === "PreviewPose") return new Promise(resolve => { release = () => resolve([true, { accepted: true }]); });
    return [true, { stopped: true }];
  });
  await assert.rejects(commandsService.sendCommand(robot.id, "SaveUserAction", ["wave", [frame()], false]),
    error => error.code === "ROBOT_REJECTED" && error.details.robot.code === "action_exists");
  const preview = commandsService.sendCommand(robot.id, "PreviewPose", [frame()]);
  await new Promise(resolve => setImmediate(resolve));
  await assert.rejects(commandsService.sendCommand(robot.id, "PlayUserAction", ["wave", 1]), { code: "ROBOT_BUSY" });
  assert.deepEqual(await commandsService.sendCommand(robot.id, "StopUserAction", []), { stopped: true });
  assert.deepEqual(await commandsService.sendCommand(robot.id, "StopUserActionAndStand", []), { stopped: true });
  assert.deepEqual(await commandsService.sendCommand(robot.id, "ListUserActions", []), { stopped: true }, "a read is not blocked either");
  release();
  await preview;
  assert.ok(!calls.includes("GetHardwareConfig"), "no servo-hardware preflight for Pose Designer methods");
});
