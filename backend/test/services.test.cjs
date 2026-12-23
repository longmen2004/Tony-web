const test = require("node:test");
const assert = require("node:assert/strict");
const { createRobotRepository } = require("../src/repositories/robotRepository.cjs");
const { createRobotService } = require("../src/services/robotService.cjs");
const { createCommandService } = require("../src/services/commandService.cjs");
const { AppError } = require("../src/domain/errors.cjs");
const { robot, hardware } = require("./fixtures.cjs");

test("repository deduplicates replies, ages addresses, and blocks identity collisions", () => {
  let time = 10000;
  const repository = createRobotRepository({ now: () => time, ttlMs: 1000 });
  repository.saveRobot(robot);
  repository.saveRobot(robot);
  assert.equal(repository.getAllRobots().length, 1);
  assert.equal(repository.requireRobot(robot.id).ip, robot.ip);
  repository.setHealth(robot.id, { reachable: true });
  repository.saveRobot({ ...robot, ip: "192.168.0.206" });
  assert.equal(repository.getRobot(robot.id).apiHealth, null);
  assert.equal(repository.getRobot(robot.id).status, "conflict");
  assert.throws(() => repository.requireRobot(robot.id), { code: "IDENTITY_CONFLICT" });
  time += 1001;
  repository.saveRobot({ ...robot, ip: "192.168.0.206" });
  assert.equal(repository.requireRobot(robot.id).ip, "192.168.0.206");
  repository.saveRobot({ ...robot, id: "OTHER_ROBOT", ip: "192.168.0.206" });
  assert.equal(repository.getRobot(robot.id).status, "conflict");
  time += 1001;
  assert.equal(repository.getRobot(robot.id).status, "stale");
  assert.throws(() => repository.requireRobot(robot.id), { code: "ROBOT_STALE" });
});

test("overlapping discovery calls share one scan and failures can recover", async () => {
  const repository = createRobotRepository();
  let finish;
  let scans = 0;
  const service = createRobotService({ repository, discover: () => {
    scans += 1;
    return new Promise(resolve => { finish = resolve; });
  } });
  const first = service.discoverAndSaveRobots();
  const second = service.discoverAndSaveRobots();
  assert.equal(first, second);
  await Promise.resolve();
  finish([robot]);
  assert.equal((await first).length, 1);
  assert.equal(scans, 1);
  assert.equal(service.getState().scanning, false);
  let failing = true;
  const recovering = createRobotService({ repository, discover: async () => {
    if (failing) throw new Error("network failed");
    return [robot];
  } });
  await assert.rejects(recovering.discoverAndSaveRobots(), /network failed/);
  failing = false;
  await recovering.discoverAndSaveRobots();
  assert.equal(recovering.getState().lastError, null);
});

test("broadcast and targeted discovery never share results; identical targets still deduplicate", async () => {
  const repository = createRobotRepository();
  const finishes = new Map();
  const scans = [];
  const service = createRobotService({ repository, discover: scan => {
    const key = scan.address || 'broadcast';
    scans.push(key);
    return new Promise(resolve => finishes.set(key, resolve));
  } });
  const broadcast = service.discoverAndSaveRobots();
  const target = service.discoverAndSaveRobots({ address: '192.168.0.205' });
  const duplicateTarget = service.discoverAndSaveRobots({ address: '192.168.0.205' });
  await Promise.resolve();
  assert.notEqual(broadcast, target);
  assert.equal(target, duplicateTarget);
  assert.deepEqual(scans.sort(), ['192.168.0.205', 'broadcast']);
  assert.deepEqual(service.getState().activeScans.sort(), ['address:192.168.0.205', 'broadcast']);
  finishes.get('broadcast')([]);
  finishes.get('192.168.0.205')([robot]);
  await Promise.all([broadcast, target]);
  assert.equal(service.getState().scanning, false);
  assert.deepEqual(service.getState().activeScans, []);
});

test("validation, stale identities and unsupported hardware prevent command forwarding", async () => {
  let time = 0;
  const repository = createRobotRepository({ now: () => time, ttlMs: 1000 });
  repository.saveRobot(robot);
  const calls = [];
  const service = createCommandService({ repository, callRobot: async (ip, method) => {
    calls.push(method);
    return hardware;
  } });
  await assert.rejects(service.sendCommand(robot.id, "add", [10, "20"]), { code: "INVALID_PARAMS" });
  assert.deepEqual(calls, []);
  await assert.rejects(service.sendCommand(robot.id, "SetBusServosDeviation"), { code: "UNKNOWN_COMMAND" });
  await assert.rejects(service.sendCommand(robot.id, "SetBusServoDeviation", [1, 0]), { code: "UNSUPPORTED_HARDWARE" });
  assert.deepEqual(calls, ["GetHardwareConfig"]);
  await assert.rejects(service.sendCommand(robot.id, "SetBusServoPulse", [500, 1, 1, 1001]), { code: "INVALID_PARAMS" });
  assert.ok(!calls.includes("SetBusServoPulse"));
  time = 1001;
  await assert.rejects(service.sendCommand(robot.id, "echo", ["hi"]), { code: "ROBOT_STALE" });
});

test("configured timeouts apply and transport failures are not retried", async () => {
  const repository = createRobotRepository();
  repository.saveRobot(robot);
  let calls = 0;
  const service = createCommandService({ repository, callRobot: async (ip, method, params, timeout) => {
    calls += 1;
    if (method === "GetCameraStatus") {
      assert.equal(timeout, 15000);
      return [true, { camera_open: false }, method];
    }
    throw new AppError("ROBOT_TIMEOUT", "Timed out", 504);
  } });
  assert.deepEqual(await service.sendCommand(robot.id, "GetCameraStatus"), { camera_open: false });
  await assert.rejects(service.sendCommand(robot.id, "RunAction", ["stand_slow", 1]), error =>
    error.code === "ROBOT_TIMEOUT" && error.details.outcomeUnknown === true);
  assert.equal(calls, 2);
});

test("concurrent writes fail explicitly while stop requests can pass", async () => {
  const repository = createRobotRepository();
  repository.saveRobot(robot);
  let finish;
  const service = createCommandService({ repository, callRobot: async (ip, method) => {
    if (method === "StandUp") return new Promise(resolve => { finish = resolve; });
    return [true, [], method];
  } });
  const pending = service.sendCommand(robot.id, "StandUp");
  await assert.rejects(service.sendCommand(robot.id, "SetAutoStandUp", [false]), { code: "ROBOT_BUSY" });
  await service.sendCommand(robot.id, "StopActionGroup", ["stopActionGroup"]);
  finish([true, [], "StandUp"]);
  await pending;
  await service.sendCommand(robot.id, "SetAutoStandUp", [false]);
});

test("malformed hardware preflight and partial robot failures are reported safely", async () => {
  const repository = createRobotRepository();
  repository.saveRobot(robot);
  let badHardware = true;
  const calls = [];
  const service = createCommandService({ repository, callRobot: async (ip, method) => {
    calls.push(method);
    if (method === "GetHardwareConfig") return badHardware ? {} : hardware;
    return [false, "E03 - Operation failed", method];
  } });
  await assert.rejects(service.sendCommand(robot.id, "SetBusServoPulse", [500, 1, 1, 500]), { code: "INVALID_ROBOT_RESPONSE" });
  assert.deepEqual(calls, ["GetHardwareConfig"]);
  badHardware = false;
  await assert.rejects(service.sendCommand(robot.id, "SetBusServoPulse", [500, 1, 1, 500]), error =>
    error.code === "ROBOT_REJECTED" && error.details.outcomeUnknown === true);
});

test("health checks use echo, not control-session Heartbeat", async () => {
  const repository = createRobotRepository();
  repository.saveRobot(robot);
  const calls = [];
  const service = createCommandService({ repository, callRobot: async (ip, method, params) => {
    calls.push(method);
    return params[0];
  } });
  assert.equal((await service.checkHealth(robot.id)).reachable, true);
  assert.deepEqual(calls, ["echo"]);
});

test("stop cancels a pending hardware preflight before a movement is forwarded", async () => {
  const repository = createRobotRepository();
  repository.saveRobot(robot);
  let finishPreflight;
  const calls = [];
  const service = createCommandService({ repository, callRobot: async (ip, method) => {
    calls.push(method);
    if (method === "GetHardwareConfig") return new Promise(resolve => { finishPreflight = resolve; });
    return [true, [], method];
  } });
  const pending = service.sendCommand(robot.id, "SetBusServoPulse", [500, 1, 1, 500]);
  await service.sendCommand(robot.id, "StopActionGroup", ["stopActionGroup"]);
  finishPreflight(hardware);
  await assert.rejects(pending, { code: "COMMAND_CANCELLED" });
  assert.deepEqual(calls, ["GetHardwareConfig", "StopActionGroup"]);
});
