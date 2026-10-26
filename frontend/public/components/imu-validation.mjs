// Final six-pose check: "is the accelerometer calibration valid?"
//
// After the sixth position, the robot fits ONE bias to all six averages
// (accel_result() in the Pi's imu_calibration.py):
//   bias[axis]   = (average of the axis's +pose + average of its -pose) / 2
//   error[pose]  = length of (pose average − bias − expected ±1 g vector)
//   valid        = every |bias| <= 0.2 g and every error <= six_pose_residual_limit_g
// If the fit fails, the robot KEEPS all six captures, stays in "awaiting_pose" with
// result: null, and sets a short last_error. Redoing any position re-runs the fit.
//
// This file explains a failed fit. Where the numbers come from, best first:
//   'robot'      – the robot's own per-position diagnostics (job.validation).
//                  The current Pi does not send these; README lists the fields needed.
//   'calculated' – computed here from the six averages the robot reported
//                  (job.poses[pose].mean), with the robot's formula above and the
//                  robot's own limit (GetIMUCalibrationSettings.six_pose_residual_limit_g).
//   'none'       – not enough data: the robot's message is shown and any position can be redone.
// Nothing is guessed: without the robot's numbers, no position is singled out.

export const POSE_IDS = ['x_pos', 'x_neg', 'y_pos', 'y_neg', 'z_pos', 'z_neg'];
const AXES = 'xyz';
const isPose = id => POSE_IDS.includes(id);
const number = value => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const three = value => Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);

// The robot's result is usable: it holds the offsets that Save would write.
export function validResult(job) {
  const result = job?.result;
  return job?.kind === 'gyro' ? three(result?.gyro_bias_dps) : three(result?.accel_bias_g);
}

// Save only when the robot says "ready" AND has a usable result.
// Six captured positions alone are not enough.
export function canSaveCalibration(job) {
  return String(job?.state || '') === 'ready' && validResult(job);
}

// The robot's six-pose fit, from the six averages it reported. `means[pose]` is that
// pose's average [ax, ay, az, ...] in g. Returns bias per axis and error per pose.
export function sixPoseFit(means) {
  const bias = [0, 1, 2].map(i => (means[`${AXES[i]}_pos`][i] + means[`${AXES[i]}_neg`][i]) / 2);
  const errors = {};
  for (const pose of POSE_IDS) {
    const axis = AXES.indexOf(pose[0]), sign = pose.endsWith('_pos') ? 1 : -1;
    const expected = [0, 1, 2].map(i => (i === axis ? sign : 0));
    errors[pose] = Math.sqrt([0, 1, 2].reduce((sum, i) => sum + (means[pose][i] - bias[i] - expected[i]) ** 2, 0));
  }
  return { bias, errors };
}

// Averages for all six poses, or null if any is missing or not a number.
function poseMeans(job) {
  const means = {};
  for (const pose of POSE_IDS) {
    const mean = job?.poses?.[pose]?.mean;
    if (!Array.isArray(mean) || mean.length < 3 || !mean.slice(0, 3).every(Number.isFinite)) return null;
    means[pose] = mean;
  }
  return means;
}

const worstFirst = list => [...list].sort((a, b) => (b.error ?? -1) - (a.error ?? -1));

// What the page should say about the six-pose result.
//   { status: 'incomplete' | 'checking' | 'valid' | 'no-result' | 'invalid',
//     ('no-result' = the robot says "ready" but sent no usable result: Save stays locked)
//     source: 'robot' | 'calculated' | 'none',   (only when invalid)
//     failing:  [{ pose, error, limit }]          worst first; error/limit may be null
//     biasAxes: [{ axis, bias, limit, poses }]     axes whose bias is out of range
//     message:  the robot's last_error }
export function sixPoseCheck(job, settings) {
  const captured = job?.poses && typeof job.poses === 'object' && !Array.isArray(job.poses) ? Object.keys(job.poses) : [];
  if (job?.kind !== 'accel6' || POSE_IDS.some(id => !captured.includes(id))) return { status: 'incomplete' };
  const state = String(job.state || '');
  if (['sampling', 'cancelling'].includes(state)) return { status: 'checking' };
  if (canSaveCalibration(job)) return { status: 'valid' };
  if (state === 'ready') return { status: 'no-result' };
  const message = String(job.last_error || job.error || '');
  const base = { status: 'invalid', failing: [], biasAxes: [], message };

  // 1. The robot's own diagnostics (see README → "Pi API fields for six-pose diagnostics").
  const report = job.validation;
  if (report && typeof report === 'object') {
    const limit = number(report.residual_limit_g);
    const failing = (Array.isArray(report.failed_poses) ? report.failed_poses : []).filter(isPose)
      .map(pose => ({ pose, error: number(report.residual_g?.[pose]), limit }));
    const biasLimit = number(report.bias_limit_g);
    const biasAxes = (Array.isArray(report.failed_bias_axes) ? report.failed_bias_axes : []).filter(axis => AXES.includes(axis) && axis.length === 1)
      .map(axis => ({ axis, bias: number(report.accel_bias_g?.[AXES.indexOf(axis)]), limit: biasLimit, poses: [`${axis}_pos`, `${axis}_neg`] }));
    if (failing.length || biasAxes.length) return { ...base, source: 'robot', failing: worstFirst(failing), biasAxes };
  }

  // 2. Calculated here from the robot's averages, using the robot's limit.
  const limit = number(settings?.six_pose_residual_limit_g);
  const means = poseMeans(job);
  if (limit !== null && means) {
    const { errors } = sixPoseFit(means);
    const failing = POSE_IDS.filter(pose => errors[pose] > limit).map(pose => ({ pose, error: errors[pose], limit }));
    if (failing.length) return { ...base, source: 'calculated', failing: worstFirst(failing) };
  }

  // 3. Not enough information to single out a position.
  return { ...base, source: 'none' };
}
