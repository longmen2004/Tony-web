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

  return { listRobots, getState, getCapabilities };
}

module.exports = { createV2CompatibilityService };
