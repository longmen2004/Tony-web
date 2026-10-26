import test from 'node:test';
import assert from 'node:assert/strict';
import { recordCalibrationStillness, liveCheck, poseTolerance } from '../public/components/imu-calibration.mjs';

function sample(state, now, raw = [-.94, .1, .02]) {
  state.imu = { raw_sensor_accel_g: raw };
  recordCalibrationStillness(state, now);
}

test('800 ms polling becomes ready after three readings rather than requiring three per second', () => {
  const state = { calibrationJob: { orientation_tolerance_g: .25 } };
  sample(state, 1000); sample(state, 1800);
  assert.equal(liveCheck(state, 'x_neg', 1800).ready, false);
  sample(state, 2600);
  assert.equal(liveCheck(state, 'x_neg', 2600).ready, true);
  assert.equal(liveCheck(state, 'x_neg', 4200).ready, false, 'stale samples cannot prove stillness');
  assert.match(liveCheck(state, 'x_neg', 4200).chip, /Waiting/);
});

test('movement and long gaps reset the stable window', () => {
  const state = {};
  sample(state, 1000); sample(state, 1500); sample(state, 2000);
  assert.equal(liveCheck(state, 'x_neg', 2000).ready, true);
  sample(state, 2500, [-.8, .1, .02]);
  assert.equal(liveCheck(state, 'x_neg', 2500).ready, false);
  sample(state, 5000);
  assert.equal(state.calibrationAccelLog.length, 1);
  assert.equal(state.calibrationStillSince, null);
});

test('job tolerance takes precedence over settings; raw readings are required', () => {
  const state = { calibrationSettings: { orientation_tolerance_g: .2 }, calibrationJob: { orientation_tolerance_g: .25 } };
  sample(state, 1000, [-.94, .24, .02]); sample(state, 1500, [-.94, .24, .02]); sample(state, 2000, [-.94, .24, .02]);
  assert.equal(poseTolerance(state), .25);
  assert.equal(liveCheck(state, 'x_neg', 2000).ready, true);
  state.imu = { corrected_robot_accel_g: [-1, 0, 0] };
  recordCalibrationStillness(state, 2200);
  assert.equal(liveCheck(state, 'x_neg', 2200).ready, false);
});
