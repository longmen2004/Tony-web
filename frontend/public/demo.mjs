import { checkProfiles } from './controls/movement-timing.mjs';
import { CALIBRATION_POSES, ACTIVE_STATES, poseTolerance } from './components/imu-calibration.mjs';
import { sixPoseFit } from './components/imu-validation.mjs';
import { createDemoRecovery } from './demo-recovery.mjs';
import { createDemoTiming } from './demo-timing.mjs';

export function createDemo() {
  const base = [500, 388, 500, 594, 500, 575, 800, 725, 500, 612, 500, 406, 500, 425, 200, 275];
  const hardware = { schema_version: 1, servo_count: 16, hardware: { bus: { backend: 'bus_servo_controller', transport: 'usb_hid', port: '/dev/hiwonder-bus', baudrate: 9600, timeout_s: 1 }, head: { backend: 'linux_pwm' }, imu: { backend: 'mpu6050_i2c', bus: 1, address: 104 }, camera: { backend: 'usb', usb_device: 'auto', width: 640, height: 480, fps: 30 }, auxiliary: { backend: 'disabled' } }, servos: Object.fromEntries(base.map((_, i) => [String(i + 1), { limit_min: [6, 7, 14, 15].includes(i + 1) ? 150 : 0, limit_max: [6, 7, 14, 15].includes(i + 1) ? 850 : 1000 }])) };
  hardware.head_centers = { servo1:933, servo2:1457 };
  let positions = [...base], enabled = false, carryMode = false, preview = false, job = null, mode = 0, started = false;
  const joystickCustom = {
    'SELECT+CROSS': '', 'SELECT+CIRCLE': '', 'SELECT+SQUARE': '', 'SELECT+TRIANGLE': '',
    'SELECT+L1': '', 'SELECT+L2': '', 'SELECT+R1': '', 'SELECT+R2': ''
  };
  const customSlots = Object.keys(joystickCustom);
  const customResponse = () => ({ schema_version: 1, slots: [...customSlots], bindings: { ...joystickCustom }, persisted: true });
  // Demo Mode 4 (VisualPatrol): the line colour "sampled" at SetPoint(4). Cleared by Stop/Unload,
  // kept through fall recovery, like the robot. Other modes keep the old empty replies.
  let lineColor = [];
  let openCamera = null; // the camera config the demo preview opened with (like the Pi's active_camera)
  // A certain refusal, shaped like the gateway's ROBOT_REJECTED (the Pi said no).
  const refuse = reason => Object.assign(new Error(reason), { code: 'ROBOT_REJECTED', details: { reason } });
  // Demo Mode 1 fall recovery following the Pi's approval contract (demo-recovery.mjs).
  // "Stay stopped" marks Control stopped, like the Pi.
  const recovery = createDemoRecovery({ autoEnabled: () => enabled, mode1Running: () => mode === 1 && started, onDeclined: () => { started = false; } });
  // Demo durations, joystick timing, board connection and servo status (demo-timing.mjs).
  const timingSim = createDemoTiming({ mode1Started: () => mode === 1 && started, positions: () => positions });
  let jobCount = 0, sampleTimer = null;
  // Demo raw accelerometer: as if someone placed the robot exactly as the page shows
  // (showPose), else for the next uncaptured position, else standing upright (x_pos).
  let shownPose = null;
  function demoRawAccel(t) {
    const active = job?.kind === 'accel6' && ['awaiting_pose', 'ready', 'sampling'].includes(job.state);
    const next = active ? CALIBRATION_POSES.find(p => !job.poses[p.id]) : null;
    const id = demoPlacement || (active && shownPose) || next?.id || 'x_pos', g = [0, 0, 0];
    g['xyz'.indexOf(id[0])] = id.endsWith('_pos') ? 1 : -1;
    return g.map((v, i) => v + Math.sin(t + i) * .01);
  }
  let demoPlacement = null; // tests can force a placement with the DemoPlaceRobot command
  // Demo only: tilt the capture that completes the six (on a non-target axis). It still
  // passes the orientation check but fails the robot's six-pose fit, to show the redo flow.
  let tiltNextSet = false;
  const DEMO_TILT_G = 0.15;
  // The Pi's limits (imu_calibration.py): final fit error and bias range.
  const RESIDUAL_LIMIT_G = 0.12, BIAS_LIMIT_G = 0.2;
  // Same pose test as the Pi, using the demo job's captured tolerance.
  function poseError(pose, raw) {
    const axis = 'xyz'.indexOf(pose[0]), sign = pose.endsWith('_pos') ? 1 : -1;
    const tolerance = poseTolerance({ calibrationJob: job });
    const ok = Math.abs(raw[axis] - sign) <= tolerance && raw.every((v, i) => i === axis || Math.abs(v) <= tolerance);
    return ok ? null : `Wrong orientation: ${pose} requires raw sensor ${pose[0].toUpperCase()} near ${sign > 0 ? '+' : '-'}1 g and other axes near 0`;
  }
  // Simulated sampling: about 3 s for the gyroscope, 1.2 s per accelerometer pose.
  function sample(pose) {
    const raw = demoRawAccel(Date.now() / 3000); // where the robot is now (read before sampling starts)
    Object.assign(job, { state: 'sampling', current_pose: pose, collected_samples: 0, last_error: null, started: Date.now() });
    clearTimeout(sampleTimer);
    sampleTimer = setTimeout(() => {
      if (job.state !== 'sampling') return;
      job.collected_samples = job.samples_per_capture;
      const error = pose ? poseError(pose, raw) : null;
      if (error) { job.state = 'awaiting_pose'; job.last_error = error; return; }
      if (!pose) { job.result = { gyro_bias_dps: [0.03, -0.02, 0.01], calibration_frame: 'sensor' }; job.state = 'ready'; return; }
      // Store the capture like the Pi: averages of [ax, ay, az, gx, gy, gz].
      const accel = [...raw];
      const completesSet = Object.keys({ ...job.poses, [pose]: true }).length === 6;
      if (tiltNextSet && completesSet) { accel[('xyz'.indexOf(pose[0]) + 1) % 3] += DEMO_TILT_G; tiltNextSet = false; }
      job.poses[pose] = { mean: [...accel, 0.03, -0.02, 0.01], stddev: [0.002, 0.002, 0.002, 0.05, 0.05, 0.05], samples: job.samples_per_capture };
      if (Object.keys(job.poses).length < 6) { job.state = 'awaiting_pose'; return; }
      // Six poses: the Pi's final fit. Like the current Pi, a failure gives only a short message.
      const means = Object.fromEntries(Object.entries(job.poses).map(([id, summary]) => [id, summary.mean]));
      const { bias, errors } = sixPoseFit(means);
      if (bias.some(v => Math.abs(v) > BIAS_LIMIT_G)) { job.state = 'awaiting_pose'; job.result = null; job.last_error = 'Accelerometer bias is outside the accepted range'; return; }
      if (Object.values(errors).some(v => v > RESIDUAL_LIMIT_G)) { job.state = 'awaiting_pose'; job.result = null; job.last_error = 'Six-pose fit is inconsistent; repeat poses (bias-only calibration does not correct scale)'; return; }
      job.result = { accel_bias_g: bias, residual_g: errors, calibration_frame: 'sensor', scale_correction: false };
      job.state = 'ready';
    }, pose ? 1100 : 3000);
  }
  // Demo speed profiles (movement duration multipliers). Kept in this browser tab only.
  let timing = { slow: 1.35, normal: 1, fast: 0.85 };
  return { hardware,
    // Demo only (not a robot command): the page says which position it shows, as if a
    // person placed the robot that way. Used for the live check and captures.
    showPose(pose) { shownPose = CALIBRATION_POSES.some(p => p.id === pose) ? pose : null; },
    robot: { id: 'DEMO_RCSA_01', model: 'RCSA Bot', version: 'Demo', ip: null, status: 'online', online: true },
    // Demo replies shaped like the gateway's own routes (not robot commands).
    servoStatus: ids => timingSim.servoStatus(ids, hardware.servo_count),
    servoSetup() { return timingSim.singleServo(); },
    restartProgram() { timingSim.restartProgram(); },
    async command(method, params = []) {
      await new Promise(resolve => setTimeout(resolve, 180));
      switch (method) {
        case 'GetHardwareConfig': return structuredClone(hardware);
        case 'GetServoCount': return { servo_count: hardware.servo_count };
        case 'SetServoCount':
          if (!Number.isInteger(params[0]) || params[0] < 1 || params[0] > 253) throw new Error('servo_count must be an integer from 1 to 253');
          hardware.servo_count = params[0]; return { servo_count: params[0] };
        case 'GetBoardCommunication': return timingSim.board();
        case 'SetBoardCommunication':
          if (started || mode !== 0 || timingSim.moving) throw new Error('Stop movement and unload modes before changing the board channel');
          return timingSim.setBoard(params[0]);
        case 'GetJoystickMovementTiming': return timingSim.joystickTiming();
        case 'SetJoystickActionDuration': return timingSim.setJoystick(params[0], params[1]);
        case 'ActionForDuration': return timingSim.actionForDuration(params[0], params[1]);
        case 'StopPCMovement': return timingSim.stopPC();
        case 'GetBusServosPulse': return positions.slice(0, hardware.servo_count);
        case 'SetBusServoPulse': for (let i = 2; i < params.length; i += 2) positions[params[i] - 1] = params[i + 1]; return [];
        case 'GetIMUData': { const t = Date.now() / 3000, raw = demoRawAccel(t); return { raw_sensor_accel_g: raw, raw_sensor_gyro_dps: [Math.sin(t) * .22, Math.cos(t) * .18, .08], corrected_robot_accel_g: [Math.sin(t) * .018, Math.cos(t) * .012, .998], corrected_robot_gyro_dps: [Math.sin(t) * .22, Math.cos(t) * .18, .08] }; }
        case 'GetIMUCalibrationSettings': return { orientation_tolerance_g: .25, calibration_frame: 'sensor', accel_stddev_limit_g: .02, gyro_stddev_limit_dps: .2, accel_capture_gyro_stddev_limit_dps: 2.0, six_pose_residual_limit_g: RESIDUAL_LIMIT_G };
        case 'GetAutoStandUpStatus':
        case 'GetRecoveryStatus': return recovery.status();
        case 'SetAutoStandUp': enabled = params[0]; if (!enabled) recovery.disable(); return recovery.status();
        // Proposed approval requests (simulated; the real Pi does not have them yet).
        case 'ApproveRecovery': return recovery.approve(params[0]);
        case 'DeclineRecovery': return recovery.decline(params[0]);
        case 'DemoSimulateFall': return recovery.simulateFall(params[0] || {}); // demo/test only
        case 'DemoRecoveryReplies': return recovery.setReplies(params[0] || {}); // demo/test only
        case 'StartFunc': recovery.newSession(); started = true; return []; // cannot skip a pending approval
        case 'GetCameraConfig': return { camera: structuredClone(hardware.hardware.camera) };
        // Same fields and rules as the Pi: changes only while the camera is closed and no
        // function runs; the saved source is used the next time the camera opens.
        case 'GetCameraStatus': return { preview_active: preview, camera_open: preview, frame_available: preview, running_func: started ? mode : 0,
          active_camera: openCamera ? { backend: openCamera.backend } : null, frame_size: openCamera ? [openCamera.width, openCamera.height] : null, last_error: null };
        case 'SetCameraConfig':
          if (started && mode !== 0) throw refuse('Stop the running function before changing camera settings');
          if (preview) throw refuse('Close the camera before changing camera settings');
          hardware.hardware.camera = { ...params[0] }; return { camera: structuredClone(hardware.hardware.camera) };
        case 'StartCameraPreview': preview = true; openCamera = structuredClone(hardware.hardware.camera); return { preview_active: true, frame_available: true };
        case 'StopCameraPreview': preview = false; openCamera = null; return { preview_active: false, camera_open: false };
        case 'LoadFunc': mode = params[0]; return [];
        case 'StopFunc': started = false; lineColor = []; recovery.cancel(); timingSim.stopPC(); return [];
        case 'UnloadFunc': mode = 0; started = false; lineColor = []; recovery.cancel(); return [];
        case 'SetPoint': if (params[0] === 4 && mode === 4 && started) lineColor = [32, 34, 40]; return [];
        case 'GetRGBValue': return params[0] === 4 ? [...lineColor] : [];
        case 'GetRunningFunc': return [mode];
        case 'GetIMUCalibration': return { accel_bias_g: [0, 0, 0], gyro_bias_dps: [0, 0, 0] };
        // Demo gyro sampling takes about 3 s so the progress screen can be seen.
        // IMU calibration: same states, fields and rules as the Pi's imu_calibration.py.
        case 'StartIMUCalibration':
          if (job && ACTIVE_STATES.includes(job.state)) throw new Error('A calibration session already exists; save or cancel it first');
          job = { job_id: `demo-${++jobCount}`, kind: params[0], samples_per_capture: params[1] ?? 200, orientation_tolerance_g: .25, collected_samples: 0, state: 'awaiting_pose', current_pose: null, poses: {}, result: null, last_error: null };
          if (job.kind === 'gyro') sample(null);
          return structuredClone(job);
        case 'GetIMUCalibrationStatus':
          if (params[0] && job?.job_id !== params[0]) throw new Error('Unknown or expired calibration job_id');
          if (job?.state === 'sampling') { job.collected_samples = Math.min(job.samples_per_capture, Math.round((Date.now() - job.started) / 3000 * job.samples_per_capture)); }
          return structuredClone(job || { state: 'idle' });
        case 'CaptureIMUCalibrationPose':
          if (!job || job.job_id !== params[0]) throw new Error('Unknown or expired calibration job_id');
          if (job.kind !== 'accel6' || !['awaiting_pose', 'ready'].includes(job.state)) throw new Error('Session is not ready to capture an accelerometer pose');
          sample(params[1]);
          await new Promise(resolve => setTimeout(resolve, 1200));
          return structuredClone(job);
        case 'SaveIMUCalibration': if (job?.state !== 'ready') throw new Error('Calibration result is not ready to save'); job.state = 'saved'; return { job_id: job.job_id, applied_to_tonypi_process: true };
        case 'CancelIMUCalibration':
          if (!job || job.job_id !== params[0]) throw new Error('Unknown or expired calibration job_id');
          if (job.state === 'saved') throw new Error('Calibration was already saved; cancel cannot undo it');
          clearTimeout(sampleTimer); job.state = 'cancelled'; job.result = null; return structuredClone(job);
        case 'ResetIMUCalibration': if (job && ACTIVE_STATES.includes(job.state)) throw new Error('Cancel the calibration session before resetting biases'); return { applied_to_tonypi_process: true };
        case 'RunActionFrom': case 'RunAction': return { accepted: true, demo: true };
        case 'PlayUserAction': return { started: true, action: params[0], demo: true };
        case 'GetCarryModeStatus': return { enabled: carryMode, legs_only_walking: carryMode, leg_servo_ids: [1, 2, 3, 4, 5, 9, 10, 11, 12, 13], arm_servo_ids: [6, 7, 8, 14, 15, 16] };
        case 'SetCarryMode': carryMode = !!params[0]; return { enabled: carryMode, legs_only_walking: carryMode, leg_servo_ids: [1, 2, 3, 4, 5, 9, 10, 11, 12, 13], arm_servo_ids: [6, 7, 8, 14, 15, 16] };
        case 'StandUp': positions = [...base]; return [];
        case 'GetMovementTiming': return { profiles: { ...timing }, minimum: 0.85, maximum: 3, unit: 'frame_duration_multiplier' };
        case 'SetMovementTiming': { const error = checkProfiles(params[0]); if (error) throw new Error(error); timing = { ...params[0] }; return { profiles: { ...timing } }; }
        case 'GetPCMovementStatus': return timingSim.pcStatus();
        case 'CenterHead': return { targets: { ...hardware.head_centers }, duration_ms: params[0] ?? 500 };
        case 'GetHeadCalibration': return { centers: { ...hardware.head_centers }, unit: 'microseconds' };
        case 'SetHeadCalibration': {
          const tilt = Number(params[0]), pan = Number(params[1]);
          if (!Number.isInteger(tilt) || tilt < 500 || tilt > 2500 || !Number.isInteger(pan) || pan < 500 || pan > 2500) {
            throw new Error('Head calibration values must be integers between 500 and 2500 µs');
          }
          hardware.head_centers = { servo1: tilt, servo2: pan };
          return { centers: { ...hardware.head_centers }, unit: 'microseconds' };
        }
        case 'StartJointCalibration': return {
          started: true, demo: true,
          joints: positions.map((p, i) => ({ servo_id: i + 1, joint_name: `joint_${i + 1}`, reference_pulse: p, sign: 1 }))
        };
        case 'PreviewJointPulse': {
          const [name, pulse] = params;
          if (typeof name !== 'string' || !name.trim()) throw new Error('joint_name must be a non-empty string');
          return { joint_name: name, pulse, previewed: true };
        }
        case 'SaveJointReference': {
          if (typeof params[0] !== 'string' || !params[0].trim()) throw new Error('joint_name must be a non-empty string');
          return { joint_name: params[0], pulse: params[1], saved: true };
        }
        case 'TestJointDirection': {
          const [name, delta = 10] = params;
          if (typeof name !== 'string' || !name.trim()) throw new Error('joint_name must be a non-empty string');
          return { joint_name: name, delta, tested: true };
        }
        case 'SaveJointDirection': {
          if (typeof params[0] !== 'string' || !params[0].trim()) throw new Error('joint_name must be a non-empty string');
          return { joint_name: params[0], sign: params[1], saved: true };
        }
        case 'FinishJointCalibration': return { applied: !!params[0], duration_ms: params[1] ?? 3000, finished: true };
        case 'StartJoystickMode': return { started: true, demo: true };
        case 'StopJoystickMode': return { stopped: true, demo: true };
        case 'GetJoystickCustomActions': return customResponse();
        case 'SetJoystickCustomAction': {
          const slot = String(params[0] || '').trim().toUpperCase();
          const key = customSlots.find(s => s === slot || s.endsWith(`+${slot}`) || `PSB_${slot.replace(/^SELECT\+/, '')}` === slot);
          if (!key) throw new Error(`Unknown slot: ${params[0]}`);
          joystickCustom[key] = String(params[1] || '').trim();
          return customResponse();
        }
        case 'SetJoystickCustomActions': {
          for (const [rawSlot, val] of Object.entries(params[0] || {})) {
            const slot = String(rawSlot).trim().toUpperCase();
            const key = customSlots.find(s => s === slot || s.endsWith(`+${slot}`));
            if (key) joystickCustom[key] = String(val || '').trim();
          }
          return customResponse();
        }
        case 'StandLegsOnly': return { standing: true, duration_ms: params[0] ?? 2000, demo: true };
        case 'StartStandPitchCalibration': return { started: true, demo: true };
        case 'MeasureStandPitch': return { pitch_deg: -2.4, target_pitch_deg: 0.0, error_deg: -2.4, correction_deg: 2.4, correction_pulse: 10, demo: true };
        case 'PreviewStandPitchCorrection': return { previewed: true, duration_ms: params[0] ?? 3000, demo: true };
        case 'SaveStandPitchCalibration': return { saved: true, demo: true };
        case 'CancelStandPitchCalibration': return { cancelled: true, demo: true };
        case 'DemoTiltNextSet': tiltNextSet = !!params[0]; return { tilt: tiltNextSet }; // demo/test only
        case 'DemoPlaceRobot': demoPlacement = params[0] || null; return { placed: demoPlacement }; // demo/test only
        case 'NetWorkTest': return true;
        case 'GetLABValue': return { red: { min: [0, 140, 120], max: [255, 255, 255] } };
        default: return [];
      }
    }
  };
}
