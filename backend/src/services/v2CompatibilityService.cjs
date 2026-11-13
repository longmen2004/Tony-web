const crypto = require('node:crypto');
const { AppError } = require('../domain/errors.cjs');
const { validateCommand } = require('../domain/validateCommand.cjs');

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

  // ---------- Camera config (Phase 4 step 5) ----------
  // GET/PUT /camera/config only. Preview start/stop stays V1 (deferred in V0.1).
  // Pi facts (frontend/public/controls/camera-settings.mjs):
  //   GetCameraConfig -> { camera: { backend, usb_device | csi_index, width, height, fps } }
  //   GetCameraStatus -> { preview_active, camera_open, running_func, active_camera, ... }
  //   SetCameraConfig is refused unless no function runs and the camera is closed.
  //   The saved source is used the NEXT time the camera opens.
  const CAMERA_FIELDS = ['backend', 'width', 'height', 'fps'];
  const CAMERA_KEYS = [...CAMERA_FIELDS, 'usb_device', 'csi_index'];

  function validCamera(value) {
    return !!value && typeof value === 'object' && !Array.isArray(value) &&
      ['usb', 'csi'].includes(value.backend) && Number.isInteger(value.width) &&
      Number.isInteger(value.height) && Number.isFinite(value.fps);
  }
  // Only known, simple fields leave the gateway.
  function cameraCopy(value) {
    const copy = {};
    for (const key of CAMERA_KEYS) {
      const field = value[key];
      if (field === null || ['string', 'number', 'boolean'].includes(typeof field)) copy[key] = field;
    }
    return copy;
  }
  const sameCamera = (wanted, saved) => {
    if (!saved || !CAMERA_FIELDS.every(key => saved[key] === wanted[key])) return false;
    const selector = wanted.backend === 'usb' ? 'usb_device' : 'csi_index';
    return saved[selector] === wanted[selector];
  };

  // Reads saved config + live status. `status` is returned for the write checks
  // only; it is not part of the V2 representation.
  async function readCamera(robotId) {
    repository.requireRobot(robotId);
    const [config, status] = await Promise.all([
      commandService.sendCommand(robotId, 'GetCameraConfig', []),
      commandService.sendCommand(robotId, 'GetCameraStatus', [])
    ]);
    const saved = config?.camera;
    if (!validCamera(saved)) throw new AppError('INVALID_ROBOT_RESPONSE', 'Robot returned an invalid camera configuration', 502);
    const active = status?.active_camera;
    if (active != null && !validCamera(active)) throw new AppError('INVALID_ROBOT_RESPONSE', 'Robot returned an invalid active camera configuration', 502);
    // applied: what the open camera uses; while closed, the saved config is what opens next.
    // restart_required is false: a new config needs the camera reopened, never a program restart.
    const data = { saved: cameraCopy(saved), applied: cameraCopy(active || saved), restart_required: false };
    const digest = crypto.createHash('sha256').update(JSON.stringify(data)).digest('base64url');
    return { data, etag: `"camera-${digest}"`, status: status && typeof status === 'object' ? status : {} };
  }

  async function getCameraConfig(robotId) {
    const { data, etag } = await readCamera(robotId);
    return { data, etag };
  }

  // A certain Pi refusal: it answered "no" and the reason is not a camera timeout
  // (a timed-out camera request on the Pi is uncertain, same rule as V1).
  const certainRefusal = error => error?.code === 'ROBOT_REJECTED' && !/timed out/i.test(error.details?.reason || '');
  // Refused by the gateway before anything was sent to the Pi.
  const notSent = error => ['ROBOT_BUSY', 'COMMAND_CANCELLED', 'ROBOT_ADDRESS_CHANGED', 'ROBOT_METHOD_MISSING', 'ROBOT_NOT_FOUND', 'ROBOT_STALE', 'INVALID_PARAMS'].includes(error?.code);
  const unconfirmed = reason => new AppError('OUTCOME_UNKNOWN', `The camera save was not confirmed: ${reason}. It was not sent again; read the camera config before trying again.`, 504);

  // One conditional write, never resent. Order:
  //   1. validate the body (nothing read or sent when invalid)
  //   2. read config + status; If-Match must equal the current ETag (else 412)
  //   3. refuse while a function runs (mode_not_idle) or the camera/preview is open
  //      (camera_in_use). The Pi checks the same again; the website never stops a
  //      mode or closes a camera owned by something else to make a save work.
  //   4. send SetCameraConfig once, then read the saved config back. Only a matching
  //      readback is a success. A lost answer is resolved by that readback alone.
  async function setCameraConfig(robotId, settings, ifMatch) {
    if (!validCamera(settings)) throw new AppError('INVALID_REQUEST', 'Body must contain backend (usb|csi), width, height and fps');
    try { validateCommand('SetCameraConfig', [settings]); }
    catch (error) { throw new AppError('INVALID_REQUEST', error.message); }
    if (typeof ifMatch !== 'string' || !ifMatch) throw new AppError('INVALID_REQUEST', 'If-Match is required');
    const current = await readCamera(robotId);
    if (ifMatch !== current.etag) throw new AppError('PRECONDITION_FAILED', 'Camera configuration changed; refresh and try again', 412);
    const { running_func: runningFunc, preview_active: previewActive, camera_open: cameraOpen } = current.status;
    if (Number.isInteger(runningFunc) && runningFunc !== 0) {
      throw new AppError('MODE_NOT_IDLE', `A robot function is running (${runningFunc}); stop it on the Control page first`, 409);
    }
    if (previewActive === true || cameraOpen === true) {
      throw new AppError('CAMERA_IN_USE', 'The camera is open (preview or another owner); close it first', 409);
    }
    let sendError = null;
    try { await commandService.sendCommand(robotId, 'SetCameraConfig', [settings]); }
    catch (error) { sendError = error; }
    if (sendError && (certainRefusal(sendError) || notSent(sendError))) throw sendError;
    let after;
    try { after = await readCamera(robotId); }
    catch { throw unconfirmed(sendError ? 'the answer was lost and the saved config could not be read back' : 'the saved config could not be read back'); }
    if (!sameCamera(settings, after.data.saved)) {
      throw unconfirmed(sendError ? 'the answer was lost and the saved config does not match' : 'the robot answered, but its saved config does not match');
    }
    return { data: after.data, etag: after.etag, recovered: !!sendError };
  }

  const actionNamePattern = /^[A-Za-z0-9_-]{1,64}$/;
  async function listActions(robotId) {
    repository.requireRobot(robotId);
    const listed = await commandService.sendCommand(robotId, 'ListUserActions', []);
    const values = Array.isArray(listed) ? listed : listed?.actions;
    if (!Array.isArray(values)) throw new AppError('INVALID_ROBOT_RESPONSE', 'Robot returned an invalid action list', 502);
    const names = [...new Set(values.map(value => typeof value === 'string' ? value : value?.name)
      .filter(name => typeof name === 'string' && actionNamePattern.test(name)))];
    const data = [];
    for (const name of names) {
      const action = await commandService.sendCommand(robotId, 'GetUserAction', [name]);
      if (!action || !Array.isArray(action.frames) || action.frames.length < 1) {
        throw new AppError('INVALID_ROBOT_RESPONSE', `Robot returned an invalid action: ${name}`, 502);
      }
      const durationMs = action.frames.reduce((sum, frame) => sum + (Number.isInteger(frame?.duration_ms) ? frame.duration_ms : 0), 0);
      if (durationMs < 1) throw new AppError('INVALID_ROBOT_RESPONSE', `Robot returned invalid frame durations for: ${name}`, 502);
      data.push({ name, library: 'UserActions', frame_count: action.frames.length, duration_ms: durationMs });
    }
    return { data };
  }

  async function createUserAction(robotId, body) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new AppError('INVALID_REQUEST', 'Invalid user action');
    const keys = Object.keys(body);
    if (keys.some(key => !['name', 'frames', 'overwrite'].includes(key)) || !keys.includes('name') || !keys.includes('frames')) {
      throw new AppError('INVALID_REQUEST', 'Body must contain name, frames and optional overwrite');
    }
    const overwrite = body.overwrite === undefined ? false : body.overwrite;
    try { validateCommand('SaveUserAction', [body.name, body.frames, overwrite]); }
    catch (error) { throw new AppError('INVALID_REQUEST', error.message); }
    const result = await commandService.sendCommand(robotId, 'SaveUserAction', [body.name, body.frames, overwrite]);
    return { data: { name: body.name, library: 'UserActions', frame_count: body.frames.length,
      duration_ms: body.frames.reduce((sum, frame) => sum + frame.duration_ms, 0), result } };
  }

  const recoveryIdPattern = /^[0-9a-f]{32}$/;
  const recoveryPhase = status => {
    if (status?.enabled === false) return 'disabled';
    return ({ pausing: 'fallen', preparing: 'preparing', retrying: 'preparing', standing_up: 'standing',
      verifying: 'verifying', awaiting_approval: 'awaiting_approval', resuming: 'completed',
      failed: 'failed', cancelled: 'failed', monitoring: 'monitoring' })[status?.phase] || 'monitoring';
  };
  function recoveryView(status) {
    if (!status || typeof status !== 'object' || Array.isArray(status) || typeof status.enabled !== 'boolean') {
      throw new AppError('INVALID_ROBOT_RESPONSE', 'Robot returned an invalid recovery status', 502);
    }
    const recoveryId = typeof status.recovery_id === 'string' && recoveryIdPattern.test(status.recovery_id) ? status.recovery_id : null;
    return { enabled: status.enabled, supported: Array.isArray(status.supported_modes) && status.supported_modes.length > 0,
      phase: recoveryPhase(status), recovery_id: recoveryId, attempt: Number.isInteger(status.attempt) && status.attempt >= 0 ? status.attempt : 0,
      max_attempts: Number.isInteger(status.max_attempts) ? status.max_attempts : null,
      recovering: status.recovering === true, awaiting_approval: status.awaiting_approval === true,
      controls_held: status.controls_held === true, requires_fresh_input: status.requires_fresh_input === true,
      resume_requires_fresh_target: status.resume_requires_fresh_target === true,
      supported_modes: Array.isArray(status.supported_modes) ? status.supported_modes.filter(id => Number.isInteger(id)) : [],
      last_error: status.last_error == null ? null : String(status.last_error).slice(0, 300),
      last_decision: status.last_decision && typeof status.last_decision === 'object' ? status.last_decision : null,
      source_phase: typeof status.phase === 'string' ? status.phase : null };
  }
  async function getRecovery(robotId) {
    repository.requireRobot(robotId);
    return { data: recoveryView(await commandService.sendCommand(robotId, 'GetAutoStandUpStatus', [])) };
  }
  async function decideRecovery(robotId, recoveryId, decision) {
    if (!recoveryIdPattern.test(recoveryId)) throw new AppError('INVALID_REQUEST', 'Invalid recovery ID');
    if (!['approve', 'decline'].includes(decision)) throw new AppError('INVALID_REQUEST', 'decision must be approve or decline');
    const method = decision === 'approve' ? 'ApproveRecovery' : 'DeclineRecovery';
    try {
      return recoveryView(await commandService.sendCommand(robotId, method, [recoveryId]));
    } catch (error) {
      // These methods only change approval state after the Pi has matched the
      // recovery ID. An explicit Pi rejection (normally a stale/duplicate ID)
      // therefore confirms that no decision was applied; it is not an uncertain
      // motor write and must not invite a retry.
      if (error?.code === 'ROBOT_REJECTED') {
        throw new AppError('ROBOT_REJECTED', error.message, 422, { reason: error.details?.reason });
      }
      throw error;
    }
  }

  function modeSessionView(status) {
    const phases = ['idle', 'loading', 'ready', 'starting', 'active', 'stopping', 'failed'];
    if (!status || typeof status !== 'object' || Array.isArray(status) ||
      !(status.loaded_mode_id === null || (Number.isInteger(status.loaded_mode_id) && status.loaded_mode_id >= 1 && status.loaded_mode_id <= 18)) ||
      typeof status.running !== 'boolean' || !phases.includes(status.phase)) {
      throw new AppError('INVALID_ROBOT_RESPONSE', 'Robot returned an invalid mode session', 502);
    }
    return { loaded_mode_id: status.loaded_mode_id, running: status.running, phase: status.phase,
      last_error: status.last_error == null ? null : String(status.last_error).slice(0, 300),
      revision: Number.isInteger(status.revision) && status.revision >= 0 ? status.revision : null,
      updated_at: Number.isFinite(status.updated_at) ? status.updated_at : null };
  }
  async function getModeSession(robotId) {
    repository.requireRobot(robotId);
    return { data: modeSessionView(await commandService.sendCommand(robotId, 'GetModeSession', [])) };
  }
  async function confirmModeSession(robotId, expectedMode) {
    const observed = (await getModeSession(robotId)).data;
    const matches = expectedMode === null
      ? observed.loaded_mode_id === null && observed.running === false && observed.phase === 'idle'
      : observed.loaded_mode_id === expectedMode && observed.running === true && observed.phase === 'active';
    if (!matches) throw new AppError('INVALID_ROBOT_RESPONSE', 'Robot did not confirm the requested mode session', 502);
    return observed;
  }

  return { listRobots, getState, getCapabilities, getBoardChannel, setBoardChannel, getCameraConfig, setCameraConfig,
    listActions, createUserAction, getRecovery, decideRecovery, getModeSession, confirmModeSession };
}

module.exports = { createV2CompatibilityService };
