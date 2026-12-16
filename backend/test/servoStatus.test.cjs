// Servo status, single-servo ID setup, board connection and action-duration commands.
// Everything is simulated: no request leaves the test process.
const test = require("node:test");
const assert = require("node:assert/strict");
const commands = require("../src/domain/commands/index.cjs");
const { validateCommand } = require("../src/domain/validateCommand.cjs");
const { normalizeRobotResult } = require("../src/domain/robotResult.cjs");
const { createRobotRepository } = require("../src/repositories/robotRepository.cjs");
const { createCommandService } = require("../src/services/commandService.cjs");
const { createServoStatusService } = require("../src/services/servoStatusService.cjs");
const { createManualMovementService } = require("../src/services/manualMovementService.cjs");
const { createApplication } = require("../src/app.cjs");
const { loadConfig } = require("../src/config.cjs");
const { AppError } = require("../src/domain/errors.cjs");
const { robot, hardware } = require("./fixtures.cjs");

const USB = { active: { channel: "usb", transport: "usb_hid", port: "/dev/hiwonder-bus" }, configured: { channel: "usb", transport: "usb_hid" }, restart_required: false };
const GPIO = { active: { channel: "gpio", transport: "uart", port: "/dev/ttyAMA0", baudrate: 9600 }, configured: { channel: "gpio", transport: "uart" }, restart_required: false };

// A command service talking to a fake robot. handler(method, params) returns the vendor array.
function harness(handler) {
  const repository = createRobotRepository();
  repository.saveRobot(robot);
  const calls = [];
  const commandService = createCommandService({ repository, callRobot: async (ip, method, params) => {
    calls.push([method, params]);
    if (method === "GetHardwareConfig") return hardware;
    return handler(method, params);
  } });
  return { calls, commandService, service: createServoStatusService({ commandService }) };
}
const ok = (method, payload) => [true, payload, method];
const reading = (id, position) => ({ id, responding: true, position_ticks: position, sampled_at: 1 });
const timeout = id => ({ id, responding: false, position_ticks: null, error: "timeout; no position reply from this ID", sampled_at: 1 });
const skipped = id => ({ id, responding: false, position_ticks: null, error: "batch_deadline_exceeded; retry this ID separately", sampled_at: 1 });

// ---------- Registry and validation ----------

test("new methods are registered once, with read/write and route-only flags", () => {
  for (const method of ["GetBoardCommunication", "GetServoBoardConfig", "GetBusServosStatus", "GetSingleBusServoStatus", "GetJoystickMovementTiming"]) assert.equal(commands[method].readOnly, true, method);
  for (const method of ["SetBoardCommunication", "TestServoBoardConnection", "SetServoBoardConfig", "SetBusServoID", "ActionForDuration", "SetJoystickActionDuration"]) assert.equal(commands[method].readOnly, false, method);
  assert.equal(commands.GetBusServosStatus.routeOnly, "servo-status");
  assert.equal(commands.GetSingleBusServoStatus.routeOnly, "servo-setup");
  assert.equal(commands.SetBusServoID.routeOnly, "servo-setup");
  assert.equal(commands.ActionForDuration.routeOnly, "manual-movement");
  // No invented Manual PC duration endpoint and no multi-servo temperature request.
  for (const missing of ["GetPCMovementTiming", "SetPCActionDuration", "GetBusServosTemperature"]) assert.equal(commands[missing], undefined, missing);
});

test("bus IDs are 0..253, never 254, and the isolation confirmation must be literally true", () => {
  assert.doesNotThrow(() => validateCommand("SetBusServoID", [0, 253, true]));
  for (const bad of [[17, 254, true], [254, 1, true], [-1, 1, true], [1.5, 2, true], ["1", 2, true], [1, 2, false], [1, 2, "true"], [1, 2, 1], [1, 2]]) {
    assert.throws(() => validateCommand("SetBusServoID", bad), { code: "INVALID_PARAMS" }, JSON.stringify(bad));
  }
  assert.doesNotThrow(() => validateCommand("GetSingleBusServoStatus", [true]));
  for (const bad of [[], [false], [1], ["yes"]]) assert.throws(() => validateCommand("GetSingleBusServoStatus", bad), { code: "INVALID_PARAMS" });
  assert.doesNotThrow(() => validateCommand("GetBusServosStatus", [Array.from({ length: 32 }, (_, i) => i)]));
  for (const bad of [[[]], [[1, 1]], [[254]], [Array.from({ length: 33 }, (_, i) => i)], [1], [["1"]]]) {
    assert.throws(() => validateCommand("GetBusServosStatus", bad), { code: "INVALID_PARAMS" }, JSON.stringify(bad));
  }
  assert.doesNotThrow(() => validateCommand("SetBoardCommunication", ["usb"]));
  for (const bad of [["uart"], ["USB"], [""], [true]]) assert.throws(() => validateCommand("SetBoardCommunication", bad), { code: "INVALID_PARAMS" });
  assert.doesNotThrow(() => validateCommand("TestServoBoardConnection", ["hiwonder-rasadapter", "gpio"]));
  assert.doesNotThrow(() => validateCommand("SetServoBoardConfig", [{ board: "hiwonder-bus-servo-controller", transport: "usb" }]));
  for (const bad of [
    ["hiwonder-rasadapter", "usb"], ["unknown", "gpio"],
    [{ board: "hiwonder-rasadapter", transport: "usb" }],
    [{ board: "hiwonder-rasadapter", transport: "gpio", baudrate: 9600 }]
  ]) {
    const method = Array.isArray(bad[0]) || typeof bad[0] === "object" ? "SetServoBoardConfig" : "TestServoBoardConnection";
    assert.throws(() => validateCommand(method, bad), { code: "INVALID_PARAMS" });
  }
});

test("action durations: go_forward 0.5..3.0 inclusive; other actions use their own limits on the Pi", () => {
  for (const name of ["go_forward", "forward"]) {
    for (const value of [0.5, 1, 3]) assert.doesNotThrow(() => validateCommand("ActionForDuration", [name, value]), `${name} ${value}`);
    for (const value of [0.49, 3.01, true, "1", NaN, Infinity]) assert.throws(() => validateCommand("ActionForDuration", [name, value]), { code: "INVALID_PARAMS" }, `${name} ${value}`);
  }
  // Forward's limits are NOT applied to other actions (their limits come from action files).
  assert.doesNotThrow(() => validateCommand("ActionForDuration", ["left_move", 3.9]));
  assert.doesNotThrow(() => validateCommand("ActionForDuration", ["go_forward_one_step", 3.6]));
  for (const bad of [["../stand", 1], ["left_move", 0.05], ["left_move", 121]]) assert.throws(() => validateCommand("ActionForDuration", bad), { code: "INVALID_PARAMS" });
  assert.doesNotThrow(() => validateCommand("SetJoystickActionDuration", ["right_move", 3.9]));
  assert.doesNotThrow(() => validateCommand("SetJoystickActionDuration", ["shift_right", 1.3]));
  for (const bad of [["wave", 1], ["go_forward", 0.4], ["forward", 3.5], ["turn_left", false]]) {
    assert.throws(() => validateCommand("SetJoystickActionDuration", bad), { code: "INVALID_PARAMS" }, JSON.stringify(bad));
  }
});

test("an uncertain ID write keeps its code and write_attempted; other failures stay generic", () => {
  const payload = { error: "ID write outcome uncertain: timeout", code: "id_change_not_verified", write_attempted: true, verified: false, observed_id: null, instruction: "x".repeat(400) };
  assert.throws(() => normalizeRobotResult("SetBusServoID", [false, payload, "SetBusServoID"], commands.SetBusServoID), error => {
    assert.equal(error.code, "ROBOT_REJECTED");
    assert.deepEqual(error.details.robot, { code: "id_change_not_verified", write_attempted: true, verified: false, observed_id: null });
    return true;
  });
  assert.throws(() => normalizeRobotResult("SetBoardCommunication", [false, payload], commands.SetBoardCommunication), error => error.details.robot === undefined);
});

test("a method the robot does not have is reported as unsupported, not as an unknown outcome", async () => {
  const repository = createRobotRepository();
  repository.saveRobot(robot);
  const service = createCommandService({ repository, callRobot: async () => { throw new AppError("ROBOT_RPC_ERROR", "Robot JSON-RPC request failed", 502, { rpcCode: -32601 }); } });
  await assert.rejects(service.sendCommand(robot.id, "SetJoystickActionDuration", ["go_forward", 1]), error => {
    assert.equal(error.code, "ROBOT_METHOD_MISSING");
    assert.equal(error.status, 501);
    assert.equal(error.details.outcomeUnknown, undefined);
    return true;
  });
});

// ---------- Position readback ----------

test("positions are read in batches with one result per ID; partial timeouts do not fail the robot", async () => {
  const { service, calls } = harness((method, [ids]) => ok(method, { servos: ids.map(id => id === 3 ? timeout(id) : reading(id, 500 + id)), simultaneous: false }));
  const ids = Array.from({ length: 20 }, (_, i) => i + 1);
  const result = await service.readPositions(robot.id, ids);
  assert.deepEqual(calls.map(([method, params]) => [method, params[0].length]), [["GetBusServosStatus", 16], ["GetBusServosStatus", 4]]);
  assert.equal(result.servos.length, 20);
  assert.deepEqual(result.servos[0], { id: 1, state: "ok", position: 501, error: null, sampledAt: 1 });
  assert.equal(result.servos[2].state, "no_response");
  assert.equal(result.servos[2].position, null);
  assert.equal(result.servos.filter(s => s.state === "ok").length, 19);
});

test("IDs skipped by the Pi's batch deadline are re-read in small batches, at most twice", async () => {
  let round = 0;
  const { service, calls } = harness((method, [ids]) => {
    round++;
    // First batch: IDs 13..16 skipped. Re-reads keep skipping ID 16 only.
    return ok(method, { servos: ids.map(id => (round === 1 && id >= 13) || id === 16 ? skipped(id) : reading(id, 400)) });
  });
  const result = await service.readPositions(robot.id, Array.from({ length: 16 }, (_, i) => i + 1));
  assert.deepEqual(calls.map(([, params]) => params[0]), [Array.from({ length: 16 }, (_, i) => i + 1), [13, 14, 15, 16], [16]]);
  assert.equal(result.servos.find(s => s.id === 14).state, "ok");
  assert.equal(result.servos.find(s => s.id === 16).state, "skipped");
  assert.equal(result.retried, 5);
});

test("a failed first request reports the robot's reason; a later failure keeps earlier readings", async () => {
  const refused = harness(method => [false, { error: "Stop/unload the active mode before servo diagnostics" }, method]);
  await assert.rejects(refused.service.readPositions(robot.id, [1, 2]), error => error.code === "ROBOT_REJECTED" && /active mode/.test(error.details.reason));
  let count = 0;
  const later = harness((method, [ids]) => { if (++count === 2) throw new AppError("ROBOT_TIMEOUT", "Robot API request timed out", 504); return ok(method, { servos: ids.map(id => reading(id, 300)) }); });
  const result = await later.service.readPositions(robot.id, Array.from({ length: 20 }, (_, i) => i + 1));
  assert.equal(result.servos[0].state, "ok");
  assert.equal(result.servos[19].state, "not_read");
  assert.match(result.servos[19].error, /timed out/);
  const missing = harness((method, [ids]) => ok(method, { servos: ids.filter(id => id !== 2).map(id => reading(id, 300)) }));
  assert.equal((await missing.service.readPositions(robot.id, [1, 2])).servos[1].state, "error", "an ID the Pi did not report is not invented");
  for (const bad of [[], [1, 1], [254], ["1"], null]) await assert.rejects(missing.service.readPositions(robot.id, bad), { code: "INVALID_PARAMS" });
});

test("reads never overlap: the same request joins, a different one or a setup waits its turn", async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const { service, calls } = harness(async (method, params) => {
    if (method === "GetBusServosStatus") { await gate; return ok(method, { servos: params[0].map(id => reading(id, 1)) }); }
    return ok(method, USB);
  });
  const first = service.readPositions(robot.id, [1, 2]);
  const joined = service.readPositions(robot.id, [1, 2]);
  await assert.rejects(service.readPositions(robot.id, [1, 2, 3]), { code: "ROBOT_BUSY" });
  await assert.rejects(service.diagnose(robot.id, { confirmSingleServo: true }), { code: "ROBOT_BUSY" });
  release();
  const [a, b] = await Promise.all([first, joined]);
  assert.equal(a, b, "the second caller received the same reading");
  assert.equal(calls.filter(([method]) => method === "GetBusServosStatus").length, 1);
  assert.ok(!calls.some(([method]) => method === "GetSingleBusServoStatus"));
});

// ---------- Isolated single-servo setup ----------

test("the diagnostic needs the confirmation and an ACTIVE USB connection before the Pi is asked", async () => {
  const diag = { id: 17, responding: true, position_ticks: 505, temperature_c: 40, voltage_mv: 12000 };
  const usb = harness(method => method === "GetBoardCommunication" ? ok(method, USB) : ok(method, diag));
  await assert.rejects(usb.service.diagnose(robot.id, { confirmSingleServo: false }), { code: "CONFIRMATION_REQUIRED" });
  await assert.rejects(usb.service.diagnose(robot.id, {}), { code: "CONFIRMATION_REQUIRED" });
  assert.equal(usb.calls.length, 0, "nothing sent without confirmation");
  const result = await usb.service.diagnose(robot.id, { confirmSingleServo: true });
  assert.equal(result.servo.id, 17);
  assert.deepEqual(usb.calls.map(([method, params]) => [method, params]), [["GetBoardCommunication", []], ["GetSingleBusServoStatus", [true]]]);

  const gpio = harness(method => method === "GetBoardCommunication" ? ok(method, GPIO) : ok(method, diag));
  const overGpio = await gpio.service.diagnose(robot.id, { confirmSingleServo: true });
  assert.equal(overGpio.board.channel, "gpio");
  assert.ok(gpio.calls.some(([method]) => method === "GetSingleBusServoStatus"), "allowed on GPIO after confirmation");
  await assert.rejects(gpio.service.diagnose(robot.id, {}), { code: "CONFIRMATION_REQUIRED" });

  const other = harness(method => method === "GetBoardCommunication" ? ok(method, { active: { channel: "bluetooth" } }) : ok(method, diag));
  await assert.rejects(other.service.diagnose(robot.id, { confirmSingleServo: true }), { code: "BOARD_LINK_UNSUPPORTED" });
  assert.ok(!other.calls.some(([method]) => method === "GetSingleBusServoStatus"), "never on an unknown link");

  // A present device node is not communication: an invalid/no reply never unlocks editing.
  const silent = harness(method => method === "GetBoardCommunication" ? ok(method, USB) : ok(method, { id: null, responding: false }));
  await assert.rejects(silent.service.diagnose(robot.id, { confirmSingleServo: true }), { code: "INVALID_ROBOT_RESPONSE" });
});

test("Set ID is sent once: verified, refused and uncertain results are told apart and never retried", async () => {
  const verified = harness(method => method === "GetBoardCommunication" ? ok(method, USB) : ok(method, { old_id: 17, new_id: 18, observed_id: 18, changed: true, verified: true, settings_preserved: true }));
  assert.equal((await verified.service.setId(robot.id, { oldId: 17, newId: 18, confirmSingleServo: true })).observed_id, 18);
  assert.deepEqual(verified.calls.find(([method]) => method === "SetBusServoID")[1], [17, 18, true]);

  const uncertain = harness(method => method === "GetBoardCommunication" ? ok(method, USB)
    : [false, { error: "ID write outcome uncertain: timeout", code: "id_change_not_verified", write_attempted: true, verified: false, observed_id: null }, method]);
  await assert.rejects(uncertain.service.setId(robot.id, { oldId: 17, newId: 18, confirmSingleServo: true }), error => {
    assert.equal(error.code, "ID_WRITE_UNCERTAIN");
    assert.equal(error.details.outcomeUnknown, true);
    return true;
  });
  assert.equal(uncertain.calls.filter(([method]) => method === "SetBusServoID").length, 1, "no automatic retry");

  const lost = harness(method => { if (method === "GetBoardCommunication") return ok(method, USB); throw new AppError("ROBOT_TIMEOUT", "Robot API request timed out", 504); });
  await assert.rejects(lost.service.setId(robot.id, { oldId: 17, newId: 18, confirmSingleServo: true }), error => error.details.outcomeUnknown === true);
  assert.equal(lost.calls.filter(([method]) => method === "SetBusServoID").length, 1);

  const refused = harness(method => method === "GetBoardCommunication" ? ok(method, USB) : [false, { error: "Connected servo ID is 5, not expected ID 17; no settings written" }, method]);
  await assert.rejects(refused.service.setId(robot.id, { oldId: 17, newId: 18, confirmSingleServo: true }), error => error.code === "ROBOT_REJECTED" && /not expected/.test(error.details.reason));

  const none = harness(() => ok("x", USB));
  for (const body of [{ oldId: 17, newId: 254, confirmSingleServo: true }, { oldId: 17, newId: 18, confirmSingleServo: "true" }, { oldId: 17, newId: 18 }]) {
    await assert.rejects(none.service.setId(robot.id, body));
  }
  assert.equal(none.calls.length, 0, "invalid requests never reach the robot");
  await assert.rejects(none.service.setup(robot.id, { action: "set-id", oldId: 1, newId: 2, confirmSingleServo: true, extra: 1 }), { code: "INVALID_PARAMS" });
});

// ---------- Run one action (ActionForDuration) ----------

test("Run once sends ActionForDuration once, stops with any-token Stop and never retries a timeout", async () => {
  const calls = [];
  let fail = false;
  const commandService = { sendCommand: async (id, method, params) => {
    calls.push([method, params]);
    if (method === "ActionForDuration" && fail) throw Object.assign(new AppError("ROBOT_TIMEOUT", "Robot API request timed out", 504), { details: { outcomeUnknown: true } });
    return { active: true, duration_semantics: "single_action" };
  } };
  const movement = createManualMovementService({ commandService, wait: async () => {} });
  const reply = await movement.handle(robot.id, { action: "duration", token: "run-once-1", actionName: "go_forward", seconds: 1.5 });
  assert.equal(reply.scheduled, true);
  await movement.handle(robot.id, { action: "stop", token: "run-once-1" });
  assert.deepEqual(calls, [["ActionForDuration", ["go_forward", 1.5]], ["StopPCMovement", []]], "no stand appended, Pi stands itself");
  calls.length = 0; fail = true;
  await assert.rejects(movement.handle(robot.id, { action: "duration", token: "run-once-2", actionName: "go_forward", seconds: 1 }), { code: "ROBOT_TIMEOUT" });
  assert.equal(calls.filter(([method]) => method === "ActionForDuration").length, 1);
  calls.length = 0;
  await assert.rejects(movement.handle(robot.id, { action: "duration", token: "run-once-3", actionName: "go_forward", seconds: 3.5 }), { code: "INVALID_PARAMS" });
  assert.equal(calls.length, 0);
});

// ---------- HTTP routes ----------

test("HTTP: route-only methods are refused on /commands; their own routes check first", async t => {
  const calls = [];
  const app = createApplication({
    config: loadConfig({ PORT: "0", SCAN_INTERVAL_MS: "0" }),
    discover: async () => [robot],
    callRobot: async (ip, method, params) => {
      calls.push(method);
      if (method === "GetHardwareConfig") return hardware;
      if (method === "GetBoardCommunication") return ok(method, USB);
      if (method === "GetBusServosStatus") return ok(method, { servos: params[0].map(id => reading(id, 500)) });
      if (method === "GetSingleBusServoStatus") return ok(method, { id: 17, responding: true, position_ticks: 500 });
      return ok(method, { active: true });
    }
  });
  const address = await app.start();
  t.after(() => app.close());
  const base = "http://127.0.0.1:" + address.port;
  const post = (path, body) => fetch(base + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  await fetch(base + "/api/discover", { method: "POST" });
  const robotPath = "/api/robots/" + robot.id;
  for (const [method, params] of [["SetBusServoID", [17, 18, true]], ["GetSingleBusServoStatus", [true]], ["GetBusServosStatus", [[1]]], ["ActionForDuration", ["go_forward", 1]]]) {
    const response = await post(robotPath + "/commands", { method, params });
    assert.equal(response.status, 400, method);
    assert.equal((await response.json()).error.code, "USE_DEDICATED_ROUTE");
  }
  assert.deepEqual(calls, [], "nothing reached the robot");
  const positions = await post(robotPath + "/servo-status", { ids: [1, 2, 3] });
  assert.equal(positions.status, 200);
  assert.equal((await positions.json()).servos.length, 3);
  assert.equal((await post(robotPath + "/servo-status", { ids: [1], extra: true })).status, 400);
  const unconfirmed = await post(robotPath + "/servo-setup", { action: "diagnose" });
  assert.equal(unconfirmed.status, 400);
  assert.equal((await unconfirmed.json()).error.code, "CONFIRMATION_REQUIRED");
  const diag = await post(robotPath + "/servo-setup", { action: "diagnose", confirmSingleServo: true });
  assert.equal(diag.status, 200);
  assert.equal((await diag.json()).servo.id, 17);
  const run = await post(robotPath + "/manual-movement", { action: "duration", token: "http-run-1", actionName: "go_forward", seconds: 2 });
  assert.equal(run.status, 200);
  assert.equal((await post(robotPath + "/manual-movement", { action: "duration", token: "http-run-2", actionName: "go_forward", seconds: 0.4 })).status, 400);
  assert.equal(calls.filter(method => method === "ActionForDuration").length, 1);
});

// A write pressed while the live readback is still mid-read waits for the read
// instead of failing with ROBOT_BUSY (and sends nothing until the read is done).
test("a servo workspace pulse write waits for a running status read", async () => {
  let releaseRead;
  const gate = new Promise(resolve => { releaseRead = resolve; });
  const { calls, service } = harness(async method => {
    if (method === "GetBusServosStatus") { await gate; return ok(method, { servos: [reading(1, 500)] }); }
    if (method === "SetServoPulses") return ok(method, { accepted: [{ id: 1, pulse: 496 }], sent_ids: [1], duration_ms: 500 });
    throw new Error("unexpected " + method);
  });
  const read = service.readPositions(robot.id, [1]);
  await new Promise(resolve => setTimeout(resolve, 20));
  const write = service.setPulses(robot.id, { changes: [{ id: 1, pulse: 496 }], durationMs: 500 });
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.ok(!calls.some(([method]) => method === "SetServoPulses"), "nothing is sent while the read runs");
  releaseRead();
  await read;
  const result = await write;
  assert.deepEqual(result.sent_ids, [1]);
  assert.ok(calls.some(([method]) => method === "SetServoPulses"));
});
