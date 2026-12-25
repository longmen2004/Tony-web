// Settings → IMU Calibration (moved from the old Sensors page) and where the
// Sensors page's other panels went. Nothing here talks to a robot.
import test from 'node:test';
import assert from 'node:assert/strict';
import { routeFromPath, pathFor, pages, settingsTabs } from '../public/ui-core.mjs';
import { renderers } from '../public/views.mjs';
import { createDemo } from '../public/demo.mjs';
import { CALIBRATION_POSES, liveCheck, capturedPoses, jobProgress, currentStep, nextStep, calibrationAccel, jobError, POSE_TOLERANCE_G, ACTIVE_STATES } from '../public/components/imu-calibration.mjs';

function demoState(extra = {}) {
  const demo = createDemo();
  return { demo: true, robot: demo.robot, hardware: demo.hardware, catalog: [], positions: [500, 388], imu: null, recovery: { enabled: true, detected_pose: 'front' },
    records: [], logs: [], history: [[], [], []], actionFilter: 'All', actionSearch: '', repeats: 1, catalogSearch: '', busy: false,
    calibrationJob: null, calibrationJobId: null, settingsTab: 'general', ...extra };
}

test('addresses map to pages and Settings tabs; old /sensors opens IMU Calibration', () => {
  assert.deepEqual(routeFromPath('/settings'), { page: 'settings', tab: 'general' });
  assert.deepEqual(routeFromPath('/settings/'), { page: 'settings', tab: 'general' });
  assert.deepEqual(routeFromPath('/settings/imu-calibration'), { page: 'settings', tab: 'imu' });
  assert.deepEqual(routeFromPath('/settings/imu-calibration/'), { page: 'settings', tab: 'imu' });
  assert.deepEqual(routeFromPath('/sensors'), { page: 'settings', tab: 'imu' });
  assert.deepEqual(routeFromPath('/sensors/'), { page: 'settings', tab: 'imu' });
  assert.deepEqual(routeFromPath('/control'), { page: 'control', tab: null });
  assert.deepEqual(routeFromPath('/no-such-page'), { page: 'control', tab: null });
  assert.equal(pathFor('settings', 'imu'), '/settings/imu-calibration');
  assert.equal(pathFor('settings', 'general'), '/settings');
  assert.equal(pathFor('settings', 'unknown'), '/settings');
  assert.equal(pathFor('actions'), '/actions');
  assert.deepEqual(pages.map(p => p.id), ['control', 'actions', 'vision', 'status', 'settings']);
  assert.deepEqual(settingsTabs.map(t => t.label), ['Connection', 'Board connection', 'Camera', 'IMU Calibration', 'Joint Calibration', 'Stand Pitch Calibration', 'Servo Setup']);
  assert.deepEqual(routeFromPath('/settings/board-connection'), { page: 'settings', tab: 'board' });
  assert.deepEqual(routeFromPath('/settings/camera'), { page: 'settings', tab: 'camera' });
  assert.deepEqual(routeFromPath('/settings/joint-calibration'), { page: 'settings', tab: 'joint-calibration' });
  assert.deepEqual(routeFromPath('/settings/servo-setup'), { page: 'settings', tab: 'servo-setup' });
  assert.equal(pathFor('settings', 'joint-calibration'), '/settings/joint-calibration');
  assert.equal(pathFor('settings', 'servo-setup'), '/settings/servo-setup');
});

test('Settings shows grouped section tabs, removes Pose Designer link, and renders Joint Calibration wizard', () => {
  const general = renderers.settings(demoState());
  const imu = renderers.settings(demoState({ settingsTab: 'imu' }));
  const jc = renderers.settings(demoState({ settingsTab: 'joint-calibration' }));
  for (const html of [imu, jc]) {
    assert.match(html, /href="\/settings\/imu-calibration" data-nav="settings" data-settings-tab="imu"/);
    assert.match(html, /href="\/settings\/joint-calibration" data-nav="settings" data-settings-tab="joint-calibration"/);
    assert.match(html, /href="\/settings\/stand-pitch-calibration" data-nav="settings" data-settings-tab="stand-pitch"/);
    assert.ok(!html.includes('Pose Designer'), 'Pose Designer link removed from Settings');
  }
  assert.match(imu, /data-settings-tab="imu" class="selected" aria-current="page"/);
  assert.match(jc, /data-settings-tab="joint-calibration" class="selected" aria-current="page"/);
  const board = renderers.settings(demoState({ settingsTab: 'board' }));
  assert.match(board, /data-settings-tab="board" class="selected" aria-current="page"/);
  assert.match(board, /data-settings-tab="servo-setup"/);
  assert.ok(!/ style="/.test(jc), 'strict CSP: no inline styles in Joint Calibration');
  for (const op of ['jc-start', 'jc-select-joint', 'jc-pulse-nudge', 'jc-save-ref', 'jc-test-dir', 'jc-save-dir', 'jc-finish']) {
    assert.ok(jc.includes(`data-op="${op}"`), op);
  }
  assert.ok(!jc.includes('data-op="jc-preview"'), 'Preview button removed; nudge/slider previews live');
  // General is intentionally reduced to one clear connection panel.
  assert.ok(general.includes('Your connection'));
  for (const text of ['Hardware that fits', 'AI connections', 'Your workspace', 'API coverage']) assert.ok(!general.includes(text), text);
  assert.ok(!general.includes('start-calibration'));
  assert.ok(!imu.includes('servo-count-form'));
});

test('IMU Calibration starts with readings and a choice of guided calibrations', () => {
  const idle = renderers.settings(demoState({ settingsTab: 'imu', imu: { corrected_robot_accel_g: [0.01, 0.02, 0.998], corrected_robot_gyro_dps: [0.1, 0.2, 0.3] } }));
  for (const text of ['A sense of balance', 'data-accel="0"', 'data-gyro="2"', 'data-spark="1"', 'id="calibration-samples"', 'data-op="calibration-open" data-kind="gyro"', 'data-op="start-calibration" data-kind="accel6"', 'Before you start']) {
    assert.ok(idle.includes(text), text);
  }
  assert.ok(idle.includes('0.998'));
  // Every position has a photo served from /imag/.
  assert.equal(idle.match(/src="\/imag\//g).length, 7);
});

test('accelerometer flow shows one position at a time with a live check', () => {
  // Steps 1-2 (z_pos face down, x_pos standing upright) are captured; step 3 is x_neg upside down.
  const job = { kind: 'accel6', state: 'awaiting_pose', poses: { z_pos: {}, x_pos: {} }, samples_per_capture: 200, collected_samples: 0 };
  const html = renderers.settings(demoState({ settingsTab: 'imu', calibrationJob: job, calibrationJobId: 'job-1', imu: { raw_sensor_accel_g: [-0.98, 0.04, 0.1] } }));
  assert.match(html, /step 3 of 6/);
  assert.match(html, /Step 3: Turn the robot upside down/);
  assert.equal(html.match(/data-op="capture-pose"/g).length, 1);
  assert.match(html, /data-op="capture-pose" data-pose="x_neg"/);
  assert.equal(html.match(/data-op="calibration-step"/g).length, 7, 'six positions + review');
  assert.match(html, /data-cal-live="x_neg"/);
  assert.match(html, /2 of 6 positions captured/);
  assert.match(html, /−X should read −1 g \(±0.20\)/);
  const capturing = renderers.settings(demoState({ settingsTab: 'imu', calibrationJob: { ...job, state: 'sampling', collected_samples: 50 }, calibrationJobId: 'job-1', calibrationCapturing: 'x_neg' }));
  assert.match(capturing, /Hold still — capturing/);
  assert.match(capturing, /<progress max="100" value="25"/, 'progress from the Pi fields collected_samples / samples_per_capture');
  const captured = renderers.settings(demoState({ settingsTab: 'imu', calibrationJob: { ...job, poses: { ...job.poses, x_neg: {} } }, calibrationJobId: 'job-1', calibrationJustCaptured: 'x_neg' }));
  assert.match(captured, /Step 3 complete/);
  assert.match(captured, /data-op="calibration-next">Next: Right side down/);
  assert.match(captured, /data-op="calibration-redo" data-pose="x_neg"/);
  const all = Object.fromEntries(CALIBRATION_POSES.map(p => [p.id, {}]));
  // "ready" + a valid result from the robot = valid (six captures alone are not enough).
  const saveCatalog = [{ method: 'SaveIMUCalibration', category: 'imu' }];
  const review = renderers.settings(demoState({ settingsTab: 'imu', catalog: saveCatalog, calibrationJob: { kind: 'accel6', state: 'ready', poses: all, result: { accel_bias_g: [0.01, 0, 0.02] } }, calibrationJobId: 'job-1' }));
  assert.match(review, /Everything is captured/);
  assert.match(review, /data-op="save-calibration" >Save calibration/, 'Save enabled');
  const noResult = renderers.settings(demoState({ settingsTab: 'imu', catalog: saveCatalog, calibrationJob: { kind: 'accel6', state: 'ready', poses: all }, calibrationJobId: 'job-1' }));
  assert.match(noResult, /sent no valid result/);
  assert.match(noResult, /data-op="save-calibration" disabled/);
  for (const op of ['save-calibration', 'cancel-calibration']) assert.ok(review.includes(`data-op="${op}"`), op);
  const saved = renderers.settings(demoState({ settingsTab: 'imu', calibrationJob: { kind: 'gyro', state: 'saved' }, calibrationJobId: 'job-2' }));
  assert.match(saved, /Gyroscope calibration saved/);
  assert.ok(!saved.includes('capture-pose'), 'gyro calibration has no pose captures');
});

test('the six poses follow the robot mounting: order, ids, names and pictures', () => {
  assert.deepEqual(CALIBRATION_POSES.map(p => [p.id, p.name, p.image, p.rotate]), [
    ['z_pos', 'Face down', 'robot_right.jpg', 90],          // side photo turned so the chest faces the table
    ['x_pos', 'Standing upright', 'robot_front.jpg', 0],
    ['x_neg', 'Upside down', 'robot_front.jpg', 180],
    ['y_pos', 'Right side down', 'robot_front.jpg', -90],   // robot's right is image-left -> turned to the table
    ['y_neg', 'Left side down', 'robot_front.jpg', 90],
    ['z_neg', 'Lying on its back', 'robot_left.jpg', 90]    // side photo turned so the chest faces up
  ]);
  for (const pose of CALIBRATION_POSES.filter(p => p.id.startsWith('y'))) {
    assert.match(pose.tip, /Fully on its side — not just leaning/);
    assert.match(pose.tip, /robot’s own/);
  }
  const html = renderers.settings(demoState({ settingsTab: 'imu', calibrationJob: { kind: 'accel6', state: 'awaiting_pose', poses: {} }, calibrationJobId: 'j' }));
  assert.match(html, /src="\/imag\/robot_right.jpg" class="rot-90"/);
  assert.ok(!html.includes('Gemini'), 'renamed to robot_front.jpg');
});

test('gyroscope flow: place, sample with progress, then save', () => {
  const place = renderers.settings(demoState({ settingsTab: 'imu', calibrationDraft: 'gyro' }));
  assert.match(place, /data-op="start-calibration" data-kind="gyro"/);
  assert.match(place, /data-op="calibration-close"/);
  const sampling = renderers.settings(demoState({ settingsTab: 'imu', calibrationJob: { kind: 'gyro', state: 'collecting', progress: 0.5, samples: 200 }, calibrationJobId: 'g' }));
  assert.match(sampling, /100<small> \/ 200 samples/);
  const done = renderers.settings(demoState({ settingsTab: 'imu', calibrationJob: { kind: 'gyro', state: 'ready' }, calibrationJobId: 'g' }));
  assert.match(done, /data-op="save-calibration"/);
});

test('calibration helpers read job progress, captured poses and the live check', () => {
  assert.deepEqual(capturedPoses({ poses: { x_pos: {} } }), ['x_pos']);
  assert.deepEqual(capturedPoses({ captured_poses: ['z_pos'] }), ['z_pos']);
  assert.equal(capturedPoses({ state: 'ready' }), null);
  assert.equal(jobProgress({ progress: 40 }), 0.4);
  assert.equal(jobProgress({ collected_samples: 50, samples_per_capture: 200 }), 0.25);
  assert.equal(jobProgress({}), null);
  const s = { calibrationJob: { poses: { z_pos: {} } } };
  assert.equal(currentStep(s), 'x_pos');
  assert.equal(nextStep(s, 'z_neg'), 'x_pos');
  const still = Date.now() - 2000;
  const fresh = { calibrationAccelLog: [{ t: Date.now(), a: [-.97, .05, .1] }] };
  const ok = liveCheck({ ...fresh, imu: { raw_sensor_accel_g: [-0.97, 0.05, 0.1] }, calibrationStillSince: still }, 'x_neg');
  assert.equal(ok.ready, true); assert.equal(ok.up, '−X');
  const wrong = liveCheck({ ...fresh, imu: { raw_sensor_accel_g: [0, 0, 1] }, calibrationStillSince: still }, 'x_neg');
  assert.equal(wrong.aligned, false); assert.match(wrong.chip, /\+Z is up/);
});

test('the live check uses only raw sensor readings and the Pi tolerances (±0.20 g)', () => {
  const still = Date.now() - 2000;
  const check = (raw, pose) => liveCheck({ imu: { raw_sensor_accel_g: raw }, calibrationStillSince: still }, pose).aligned;
  assert.deepEqual(POSE_TOLERANCE_G, { target: 0.2, other: 0.2 });
  // Positive pose: target axis 0.80..1.20 g.
  assert.equal(check([0, 0, 0.80], 'z_pos'), true);
  assert.equal(check([0, 0, 1.20], 'z_pos'), true);
  assert.equal(check([0, 0, 0.79], 'z_pos'), false);
  assert.equal(check([0, 0, 1.21], 'z_pos'), false, 'too large is rejected too, like the Pi');
  // Negative pose: target axis -1.20..-0.80 g.
  assert.equal(check([0, -0.85, 0], 'y_neg'), true);
  assert.equal(check([0, 0.85, 0], 'y_neg'), false);
  // Other axes within ±0.20 g.
  assert.equal(check([0.20, -0.20, 1], 'z_pos'), true);
  assert.equal(check([0.21, 0, 1], 'z_pos'), false);
  assert.equal(check([0, -0.25, 1], 'z_pos'), false, 'slightly leaning is not a side pose');
  // Corrected robot-frame values are ignored entirely.
  const corrected = liveCheck({ imu: { corrected_robot_accel_g: [0, 0, 1] }, calibrationStillSince: still }, 'z_pos');
  assert.equal(corrected.has, false);
  assert.equal(corrected.ready, false);
  assert.match(corrected.chip, /raw/i);
  assert.deepEqual(calibrationAccel({ corrected_robot_accel_g: [0, 0, 1] }), []);
});

test("the Pi's last_error is shown clearly", () => {
  const rejected = { kind: 'accel6', state: 'awaiting_pose', poses: {}, last_error: 'Wrong orientation: z_pos requires raw sensor Z near +1 g and other axes near 0' };
  const html = renderers.settings(demoState({ settingsTab: 'imu', calibrationJob: rejected, calibrationJobId: 'j' }));
  assert.match(html, /role="alert"><strong>The robot rejected the last capture<\/strong><span class="mono">Wrong orientation: z_pos requires raw sensor Z/);
  assert.equal(jobError(rejected), rejected.last_error);
  const failed = renderers.settings(demoState({ settingsTab: 'imu', calibrationJob: { kind: 'gyro', state: 'failed', last_error: 'Sensor moved or vibrated; hold it still and repeat' }, calibrationJobId: 'j' }));
  assert.match(failed, /The calibration stopped/);
  assert.match(failed, /Robot message:<\/strong> <span class="mono">Sensor moved or vibrated/);
  const cancelling = renderers.settings(demoState({ settingsTab: 'imu', calibrationJob: { kind: 'accel6', state: 'cancelling', poses: {} }, calibrationJobId: 'j' }));
  assert.match(cancelling, /Cancelling on the robot/);
  assert.deepEqual(ACTIVE_STATES, ['awaiting_pose', 'sampling', 'ready', 'cancelling']);
});

test("compact Auto stand-up stays under Overview while Actions and General omit it", () => {
  const overview = renderers.overview(demoState());
  for (const text of ['Auto stand-up', 'Recover when a fall is detected.', 'id="auto-standup"']) assert.ok(overview.includes(text), text);
  const actions = renderers.actions(demoState());
  assert.ok(!actions.includes('id="auto-standup"'));
  const general = renderers.settings(demoState());
  assert.ok(general.includes('Your connection'));
  assert.ok(!general.includes('What we can hear'));
});

test('demo IMU calibration follows the Pi rules entirely in the browser', async () => {
  const demo = createDemo();
  const gyro = await demo.command('StartIMUCalibration', ['gyro', 200]);
  assert.equal(gyro.state, 'sampling');
  // Like the Pi: a second session is refused until the first is cancelled.
  await assert.rejects(demo.command('StartIMUCalibration', ['accel6', 200]), /already exists; save or cancel it first/);
  assert.equal((await demo.command('CancelIMUCalibration', [gyro.job_id])).state, 'cancelled');
  const job = await demo.command('StartIMUCalibration', ['accel6', 200]);
  assert.equal(job.state, 'awaiting_pose');
  await assert.rejects(demo.command('SaveIMUCalibration', [job.job_id]), /not ready to save/);
  // Wrong placement: rejected with the Pi's message in last_error.
  await demo.command('DemoPlaceRobot', ['x_pos']);
  await demo.command('CaptureIMUCalibrationPose', [job.job_id, 'z_pos']);
  let status = await demo.command('GetIMUCalibrationStatus', [job.job_id]);
  assert.equal(status.state, 'awaiting_pose');
  assert.match(status.last_error, /Wrong orientation: z_pos requires raw sensor Z near \+1 g/);
  // Correct placements, in step order.
  await demo.command('DemoPlaceRobot', [null]);
  for (const pose of CALIBRATION_POSES.map(p => p.id)) await demo.command('CaptureIMUCalibrationPose', [job.job_id, pose]);
  status = await demo.command('GetIMUCalibrationStatus', [job.job_id]);
  assert.equal(status.state, 'ready');
  assert.equal(status.last_error, null);
  assert.ok((await demo.command('GetIMUData')).raw_sensor_accel_g.length === 3);
  assert.equal((await demo.command('SaveIMUCalibration', [job.job_id])).applied_to_tonypi_process, true);
  await assert.rejects(demo.command('CancelIMUCalibration', [job.job_id]), /already saved/);
});
