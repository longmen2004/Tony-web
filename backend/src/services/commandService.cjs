const defaultRepository = require("../repositories/robotRepository.cjs");
const defaultClient = require("../clients/robotApi.cjs");
const commands = require("../domain/commands/index.cjs");
const { validateCommand, needsHardware } = require("../domain/validateCommand.cjs");
const { normalizeRobotResult } = require("../domain/robotResult.cjs");
const { AppError } = require("../domain/errors.cjs");

function createCommandService({ repository = defaultRepository, callRobot = defaultClient, rpcTimeoutMs = 5000 } = {}) {
  const busy = new Set();
  const revisions = new Map();
  // Priority methods skip the one-write-at-a-time lock. Stops must never wait, and
  // keepalives (Heartbeat, RenewPCMovement) must not fail because a head move is in flight.
  const priority = new Set(["StopActionGroup", "StopBusServo", "StopFunc", "UnloadFunc", "FinishFunc", "StopJoystickMode", "StopPCMovement", "StopMovement",
    "Heartbeat", "RenewPCMovement", "KeepMoving", "KeepForward", "KeepBackward", "KeepMoveLeft", "KeepMoveRight", "KeepTurnLeft", "KeepTurnRight",
    // Pose Designer stops (a running PreviewPose can hold the write lock for its whole duration).
    "StopUserAction", "StopUserActionAndStand"]);
  const keepalive = new Set(["Heartbeat", "RenewPCMovement", "KeepMoving", "KeepForward", "KeepBackward", "KeepMoveLeft", "KeepMoveRight", "KeepTurnLeft", "KeepTurnRight"]);

  async function sendCommand(robotId, method, input = []) {
    const { definition, params } = validateCommand(method, input);
    const robot = repository.requireRobot(robotId);
    if (priority.has(method) && !keepalive.has(method)) {
      revisions.set(robotId, (revisions.get(robotId) || 0) + 1);
    }
    const revision = revisions.get(robotId) || 0;
    const lock = !definition.readOnly && !priority.has(method);
    if (lock && busy.has(robotId)) {
      throw new AppError("ROBOT_BUSY", "Another command request is still running for this robot", 409);
    }
    if (lock) busy.add(robotId);
    let sent = false;
    try {
      if (needsHardware(method)) {
        const raw = await callRobot(robot.ip, "GetHardwareConfig", [], rpcTimeoutMs);
        const hardware = normalizeRobotResult("GetHardwareConfig", raw, commands.GetHardwareConfig);
        if (definition.category === "servos" &&
          (!Number.isInteger(hardware.servo_count) || hardware.servo_count < 1 || hardware.servo_count > 253 ||
            typeof hardware.hardware?.bus?.backend !== "string")) {
          throw new AppError("INVALID_ROBOT_RESPONSE", "Robot did not return valid bus hardware configuration", 502);
        }
        if (definition.category === "imu" && typeof hardware.hardware?.imu?.backend !== "string") {
          throw new AppError("INVALID_ROBOT_RESPONSE", "Robot did not return valid IMU configuration", 502);
        }
        validateCommand(method, params, hardware);
      }
      // Discovery can update identity evidence while hardware preflight is running.
      const current = repository.requireRobot(robotId);
      if (current.ip !== robot.ip) {
        throw new AppError("ROBOT_ADDRESS_CHANGED", "Robot address changed; discover again", 409);
      }
      if (lock && revision !== (revisions.get(robotId) || 0)) {
        throw new AppError("COMMAND_CANCELLED", "Command cancelled by a stop request during preflight", 409);
      }
      sent = true;
      const raw = await callRobot(robot.ip, method, params, Math.max(rpcTimeoutMs, definition.timeoutMs || 0));
      return normalizeRobotResult(method, raw, definition);
    } catch (error) {
      // JSON-RPC "Method not found": the robot's software does not have this method
      // yet. Nothing ran, so this is certain (unsupported), unlike a timeout.
      if (error.code === "ROBOT_RPC_ERROR" && error.details?.rpcCode === -32601) {
        throw new AppError("ROBOT_METHOD_MISSING", "The robot software does not provide " + method + " yet", 501, { rpcCode: -32601 });
      }
      if (sent && !definition.readOnly) {
        // A rejected multi-servo operation can still have applied some writes.
        error.details = { ...error.details, outcomeUnknown: true };
      }
      throw error;
    } finally {
      if (lock) busy.delete(robotId);
    }
  }

  async function checkHealth(robotId) {
    try {
      const result = await sendCommand(robotId, "echo", ["rcsa-health"]);
      if (result !== "rcsa-health") {
        throw new AppError("INVALID_ROBOT_RESPONSE", "Robot echo did not match", 502);
      }
      repository.setHealth(robotId, { reachable: true, error: null });
    } catch (error) {
      repository.setHealth(robotId, { reachable: false, error: error.code || "ROBOT_UNREACHABLE" });
      throw error;
    }
    return repository.getRobot(robotId).apiHealth;
  }

  return { sendCommand, checkHealth };
}

module.exports = { ...createCommandService(), createCommandService };
