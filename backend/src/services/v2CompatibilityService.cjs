const crypto = require('node:crypto');
const { AppError } = require('../domain/errors.cjs');

const modeNames = [
  'RemoteControl', 'KickBall', 'GestureControl', 'VisualPatrol',
  'ColorTrack', 'FaceDetect', 'ApriltagDetect', 'Transport',
  'LabAdjust', 'Hurdles', 'Stairway', 'ColorClassify',
  'AgentChat', 'AgentAction', 'AgentKickBall', 'AgentTrack',
  'AgentScene', 'AgentWeather'
];

function createV2CompatibilityService({ repository, commandService, now = Date.now }) {
  function summary(robot) {
    return {
      id: robot.id,
      status: robot.status === 'stale' ? 'offline' : robot.status,
      ...(robot.ip ? { ip: robot.ip } : {}),
      model: robot.model,
      version: robot.version,
      last_seen: robot.lastSeen
    };
  }

  function listRobots() {
    return { data: repository.getAllRobots().map(summary) };
  }

  function getState(robotId) {
    const robot = repository.requireRobot(robotId);
    return {
      data: {
        robot: summary(robot),
        observed_at: new Date(now()).toISOString(),
        source: 'v1_compatibility',
        mode: {
          loaded_mode_id: null,
          running: null,
          phase: 'unknown',
          reason: 'The V1 GetRunningFunc implementation is not authoritative.'
        }
      }
    };
  }

  async function getCapabilities(robotId) {
    repository.requireRobot(robotId);
    const hardware = await commandService.sendCommand(robotId, 'GetHardwareConfig', []);
    const servoCount = Number.isInteger(hardware?.servo_count) ? hardware.servo_count : undefined;
    return {
      data: {
        api_version: '2.0-compat-v1',
        ...(servoCount ? { servo_count: servoCount } : {}),
        board_channels: ['usb', 'uart'],
        pose_designer: true,
        program_restart: true,
        system_reboot: true,
        modes: modeNames.map((name, index) => {
          const id = index + 1;
          return {
            id, name,
            registered: true,
            web_ui: id <= 8,
            contract_tested: id <= 8,
            hardware_verified: false,
            recovery_supported: id <= 4,
            requires_camera: id >= 2 && id <= 8
          };
        })
      }
    };
  }

  function boardView(value) {
    const savedRaw = value?.configured?.channel;
    const activeRaw = value?.active?.channel;
    const map = channel => channel === 'gpio' ? 'uart' : channel === 'usb' ? 'usb' : null;
    const saved = map(savedRaw), active = map(activeRaw);
    if (!saved || !active || typeof value?.restart_required !== 'boolean') {
      throw new AppError('INVALID_ROBOT_RESPONSE', 'Robot returned an invalid board connection status', 502);
    }
    const data = { saved, active, restart_required: value.restart_required };
    const digest = crypto.createHash('sha256').update(JSON.stringify(data)).digest('base64url');
    return { data, etag: `"board-${digest}"`, raw: value };
  }

  async function getBoardChannel(robotId) {
    repository.requireRobot(robotId);
    return boardView(await commandService.sendCommand(robotId, 'GetBoardCommunication', []));
  }

  async function setBoardChannel(robotId, channel, ifMatch) {
    if (!['usb', 'uart'].includes(channel)) throw new AppError('INVALID_REQUEST', 'channel must be usb or uart');
    if (typeof ifMatch !== 'string' || !ifMatch) throw new AppError('INVALID_REQUEST', 'If-Match is required');
    const current = await getBoardChannel(robotId);
    if (ifMatch !== current.etag) throw new AppError('PRECONDITION_FAILED', 'Board channel changed; refresh and try again', 412);
    const rpcChannel = channel === 'uart' ? 'gpio' : 'usb';
    return boardView(await commandService.sendCommand(robotId, 'SetBoardCommunication', [rpcChannel]));
  }

  return { listRobots, getState, getCapabilities, getBoardChannel, setBoardChannel };
}

module.exports = { createV2CompatibilityService };
