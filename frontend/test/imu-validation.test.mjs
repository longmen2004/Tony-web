// Final six-pose check after all accelerometer positions are captured.
// Nothing here talks to a robot; the demo client simulates the Pi in the browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import { sixPoseCheck, sixPoseFit, canSaveCalibration, validResult, POSE_IDS } from '../public/components/imu-validation.mjs';
import { CALIBRATION_POSES } from '../public/components/imu-calibration.mjs';
import { renderers } from '../public/views.mjs';
import { createDemo } from '../public/demo.mjs';

const SETTINGS = { six_pose_residual_limit_g: 0.12, orientation_tolerance_g: 0.25 };
const PI_FIT_ERROR = 'Six-pose fit is inconsistent; repeat poses (bias-only calibration does not correct scale)';
// Perfect averages: each pose reads exactly ±1 g on its own axis.
function idealMeans() {
  return Object.fromEntries(POSE_IDS.map(id => {
    const g = [0, 0, 0]; g['xyz'.indexOf(id[0])] = id.endsWith('_pos') ? 1 : -1;
    return [id, [...g, 0, 0, 0]];
  }));
}
// A job like the Pi's after a failed final fit: six poses kept, awaiting_pose, result null.
function failedJob(means, extra = {}) {
  return { kind: 'accel6', state: 'awaiting_pose', result: null, last_error: PI_FIT_ERROR,
    poses: Object.fromEntries(Object.entries(means).map(([id, mean]) => [id, { mean, stddev: [0, 0, 0, 0, 0, 0], samples: 200 }])), ...extra };
}
const tilted = (pose, axis, amount) => { const m = idealMeans(); m[pose][axis] += amount; return m; };

test('Save needs state "ready" AND a valid result; six captures alone are not enough', () => {
  const six = failedJob(idealMeans()).poses;
  assert.equal(canSaveCalibration({ kind: 'accel6', state: 'ready', poses: six, result: { accel_bias_g: [0, 0.01, -0.02] } }), true);
  assert.equal(canSaveCalibration({ kind: 'accel6', state: 'ready', poses: six, result: null }), false);
  assert.equal(canSaveCalibration({ kind: 'accel6', state: 'ready', poses: six, result: { accel_bias_g: [0, NaN, 0] } }), false);
  assert.equal(canSaveCalibration({ kind: 'accel6', state: 'awaiting_pose', poses: six, result: null }), false);
  assert.equal(canSaveCalibration({ kind: 'accel6', state: 'saved', poses: six, result: { accel_bias_g: [0, 0, 0] } }), false);
  assert.equal(canSaveCalibration({ kind: 'gyro', state: 'ready', result: { gyro_bias_dps: [0.1, 0, 0] } }), true);
  assert.equal(validResult({ kind: 'gyro', result: { accel_bias_g: [0, 0, 0] } }), false, 'gyro needs gyro_bias_dps');
});

test("the fit matches the Pi's formula (checked by hand)", () => {
  const perfect = sixPoseFit(idealMeans());
  assert.deepEqual(perfect.bias, [0, 0, 0]);
  for (const id of POSE_IDS) assert.equal(perfect.errors[id], 0);
  // Lying on its back with 0.141 g on X: X bias comes from x_pos/x_neg (still 0),
  // so only z_neg's error grows: sqrt(0.141²) = 0.141 g.
  const fit = sixPoseFit(tilted('z_neg', 0, 0.141));
  assert.ok(Math.abs(fit.errors.z_neg - 0.141) < 1e-12);
  for (const id of POSE_IDS.filter(p => p !== 'z_neg')) assert.ok(fit.errors[id] < 1e-12, id);
  // A shifted pair moves the bias: z_pos reads 1.1 → bias z = 0.05; both z poses err by 0.05.
  const shifted = sixPoseFit(tilted('z_pos', 2, 0.1));
  assert.ok(Math.abs(shifted.bias[2] - 0.05) < 1e-12);
  assert.ok(Math.abs(shifted.errors.z_pos - 0.05) < 1e-12 && Math.abs(shifted.errors.z_neg - 0.05) < 1e-12);
});

test('a failed fit names the failing pose from the robot averages (calculated, not hard-coded)', () => {
  const check = sixPoseCheck(failedJob(tilted('z_neg', 0, 0.141)), SETTINGS);
  assert.equal(check.status, 'invalid');
  assert.equal(check.source, 'calculated');
  assert.deepEqual(check.failing.map(f => f.pose), ['z_neg']);
  assert.ok(Math.abs(check.failing[0].error - 0.141) < 1e-9);
  assert.equal(check.failing[0].limit, 0.12);
  assert.equal(check.message, PI_FIT_ERROR);
  // A different pose fails when that pose is the tilted one.
  assert.deepEqual(sixPoseCheck(failedJob(tilted('x_pos', 1, 0.2)), SETTINGS).failing.map(f => f.pose), ['x_pos']);
  // Exactly at the limit passes, like the Pi (it rejects only "> limit").
  assert.equal(sixPoseCheck(failedJob(tilted('y_neg', 0, 0.12)), SETTINGS).source, 'none');
});

test('several failing poses are listed, worst first', () => {
  const means = tilted('z_neg', 0, 0.141);
  means.y_pos[2] += 0.2;   // right side down, tilted 0.2 g on Z
  const check = sixPoseCheck(failedJob(means), SETTINGS);
  assert.deepEqual(check.failing.map(f => f.pose), ['y_pos', 'z_neg']);
  assert.ok(check.failing[0].error > check.failing[1].error);
});

test("the robot's own diagnostics win when it sends them", () => {
  const job = failedJob(idealMeans(), { validation: { valid: false, residual_limit_g: 0.12, residual_g: { x_neg: 0.18, y_neg: 0.13 }, failed_poses: ['y_neg', 'x_neg', 'not_a_pose'] } });
  const check = sixPoseCheck(job, SETTINGS);
  assert.equal(check.source, 'robot');
  assert.deepEqual(check.failing, [{ pose: 'x_neg', error: 0.18, limit: 0.12 }, { pose: 'y_neg', error: 0.13, limit: 0.12 }]);
  const bias = sixPoseCheck(failedJob(idealMeans(), { last_error: 'Accelerometer bias is outside the accepted range',
    validation: { valid: false, bias_limit_g: 0.2, accel_bias_g: [0, 0, 0.26], failed_bias_axes: ['z'] } }), SETTINGS);
  assert.deepEqual(bias.biasAxes, [{ axis: 'z', bias: 0.26, limit: 0.2, poses: ['z_pos', 'z_neg'] }]);
});

test('without the robot limit or averages, no pose is singled out (clear fallback)', () => {
  const means = tilted('z_neg', 0, 0.141);
  assert.equal(sixPoseCheck(failedJob(means), {}).source, 'none', 'limit not reported → no invented numbers');
  assert.equal(sixPoseCheck(failedJob(means), null).source, 'none');
  const noMeans = { kind: 'accel6', state: 'awaiting_pose', result: null, last_error: PI_FIT_ERROR, poses: Object.fromEntries(POSE_IDS.map(id => [id, { samples: 200 }])) };
  const check = sixPoseCheck(noMeans, SETTINGS);
  assert.equal(check.source, 'none');
  assert.deepEqual(check.failing, []);
  assert.equal(check.message, PI_FIT_ERROR);
  // Bias failure from the current Pi: generic message, residuals all fine → fallback, not a guess.
  assert.equal(sixPoseCheck(failedJob(idealMeans(), { last_error: 'Accelerometer bias is outside the accepted range' }), SETTINGS).source, 'none');
  assert.equal(sixPoseCheck({ kind: 'accel6', state: 'awaiting_pose', poses: { z_pos: {} } }, SETTINGS).status, 'incomplete');
  assert.equal(sixPoseCheck({ ...failedJob(idealMeans()), state: 'sampling' }, SETTINGS).status, 'checking');
});

// ---- What the page shows ----
function page(job, extra = {}) {
  const demo = createDemo();
  return renderers.settings({ demo: true, robot: demo.robot, hardware: demo.hardware, catalog: [{ method: 'SaveIMUCalibration', category: 'imu' }],
    positions: [], records: [], logs: [], history: [[], [], []], actionFilter: 'All', actionSearch: '', repeats: 1, catalogSearch: '', busy: false,
    settingsTab: 'imu', calibrationJob: job, calibrationJobId: 'job-1', calibrationStep: 'review', calibrationSettings: SETTINGS, ...extra });
}

test('a failed fit shows "Needs correction", names the pose and keeps Save locked', () => {
  const html = page(failedJob(tilted('z_neg', 0, 0.141)));
  assert.match(html, /<h2>Needs correction — calibration is not valid yet\.<\/h2>/);
  assert.ok(!html.includes('Everything is captured'));
  assert.ok(!/<small>Ready<\/small>/.test(html), 'rail does not say Ready');
  assert.match(html, /<small>Needs correction<\/small>/);
  assert.match(html, /<strong>Redo Lying on its back \(−Z\)\.<\/strong><span>Error: 0\.141 g\. Allowed: 0\.120 g\.<\/span>/);
  assert.match(html, /data-op="calibration-step" data-pose="z_neg">Redo Lying on its back/);
  assert.equal(html.match(/cal-review-card needs-redo/g).length, 1, 'only the failing pose is highlighted');
  assert.equal(html.match(/<span class="cal-badge">/g).length, 5, 'the other five captures are kept');
  assert.match(html, /Calculated by this page from the six averages the robot reported/);
  assert.match(html, /Six-pose fit is inconsistent/);
  assert.match(html, /data-op="save-calibration" disabled/);
});

test('several failing poses each get a line and a Redo button; fallback names none', () => {
  const means = tilted('z_neg', 0, 0.141); means.y_pos[2] += 0.2;
  const html = page(failedJob(means));
  assert.match(html, /Redo Right side down \(\+Y\)\.<\/strong><span>Error: 0\.200 g/);
  assert.match(html, /Redo Lying on its back \(−Z\)\./);
  assert.equal(html.match(/cal-review-card needs-redo/g).length, 2);
  const fallback = page(failedJob(means), { calibrationSettings: null });
  assert.match(fallback, /Needs correction — calibration is not valid yet\./);
  assert.match(fallback, /The robot did not report which position caused this\./);
  assert.match(fallback, /The robot’s message: “Six-pose fit is inconsistent/);
  assert.ok(!fallback.includes('needs-redo'), 'no pose is singled out without numbers');
  assert.equal(fallback.match(/data-op="calibration-step" data-pose="[a-z_]+">Redo</g).length, 6, 'every position can still be redone');
  assert.match(fallback, /data-op="save-calibration" disabled/);
});

test('demo: tilted capture fails the fit, redo of that pose revalidates and enables Save', async () => {
  for (const order of [CALIBRATION_POSES.map(p => p.id), ['x_pos', 'x_neg', 'z_neg', 'y_neg', 'z_pos', 'y_pos']]) {
    const demo = createDemo();
    const settings = await demo.command('GetIMUCalibrationSettings');
    assert.equal(settings.six_pose_residual_limit_g, 0.12);
    const job = await demo.command('StartIMUCalibration', ['accel6', 200]);
    await demo.command('DemoTiltNextSet', [true]);
    for (const pose of order) { demo.showPose(pose); await demo.command('CaptureIMUCalibrationPose', [job.job_id, pose]); }
    let status = await demo.command('GetIMUCalibrationStatus', [job.job_id]);
    // Like the current Pi: six poses kept, awaiting_pose, result null, generic message only.
    assert.equal(status.state, 'awaiting_pose');
    assert.equal(Object.keys(status.poses).length, 6);
    assert.equal(status.result, null);
    assert.equal(status.last_error, PI_FIT_ERROR);
    assert.equal(status.validation, undefined);
    assert.equal(canSaveCalibration(status), false);
    await assert.rejects(demo.command('SaveIMUCalibration', [job.job_id]), /not ready to save/);
    // The page finds the tilted pose: the one that completed the set (not a fixed pose).
    const check = sixPoseCheck(status, settings);
    assert.deepEqual(check.failing.map(f => f.pose), [order.at(-1)]);
    const keep = JSON.stringify(Object.fromEntries(order.slice(0, 5).map(id => [id, status.poses[id]])));
    // Redo only that pose.
    demo.showPose(order.at(-1));
    await demo.command('CaptureIMUCalibrationPose', [job.job_id, order.at(-1)]);
    status = await demo.command('GetIMUCalibrationStatus', [job.job_id]);
    assert.equal(JSON.stringify(Object.fromEntries(order.slice(0, 5).map(id => [id, status.poses[id]]))), keep, 'other captures preserved');
    assert.equal(status.state, 'ready');
    assert.equal(status.last_error, null);
    assert.equal(sixPoseCheck(status, settings).status, 'valid');
    assert.equal(canSaveCalibration(status), true);
    assert.equal((await demo.command('SaveIMUCalibration', [job.job_id])).applied_to_tonypi_process, true);
  }
});
