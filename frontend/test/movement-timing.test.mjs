// Speed profile rules (movement duration multipliers) and the "Adjust speed profiles" panel.
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkProfiles, profilesFromInputs, formatMultiplier } from '../public/controls/movement-timing.mjs';
import { control } from '../public/pages/control.mjs';
import { createDemo } from '../public/demo.mjs';

const page = extra => {
  const demo = createDemo();
  return control({ demo: true, robot: demo.robot, hardware: demo.hardware, catalog: [{ method: 'CenterHead' }, { method: 'set_pwm_servo' }],
    positions: [], recovery: { enabled: false }, page: 'control', robotMode: 1, controlMethod: 'pc', controlRunning: true, busy: false,
    timing: { slow: 2, normal: 1, fast: 0.85 }, ...extra });
};

test('profiles must be 0.85-3.0 and slow >= normal >= fast', () => {
  assert.equal(checkProfiles({ slow: 2, normal: 1, fast: 0.85 }), '');
  assert.equal(checkProfiles({ slow: 3, normal: 3, fast: 3 }), '');
  assert.equal(checkProfiles({ slow: 0.85, normal: 0.85, fast: 0.85 }), '');
  assert.match(checkProfiles({ slow: 3.01, normal: 1, fast: 0.85 }), /Slow must be from 0.85 to 3.0/);
  assert.match(checkProfiles({ slow: 2, normal: 1, fast: 0.84 }), /Fast must be from/);
  assert.match(checkProfiles({ slow: 1, normal: 2, fast: 0.9 }), /Slow must be at least Normal/);
  assert.match(checkProfiles({ slow: 2, normal: 0.9, fast: 1 }), /Normal at least Fast/);
  assert.match(checkProfiles({ slow: NaN, normal: 1, fast: 0.9 }), /Enter a number for slow/);
  assert.match(checkProfiles({ slow: '2', normal: 1, fast: 0.9 }), /Enter a number/);
  assert.match(checkProfiles(null), /Enter all three/);
});

test('typed values become numbers; empty fields are reported', () => {
  const typed = { slow: ' 2.5 ', normal: '1', fast: '' };
  const profiles = profilesFromInputs(name => typed[name]);
  assert.equal(profiles.slow, 2.5);
  assert.ok(Number.isNaN(profiles.fast));
  assert.match(checkProfiles(profiles), /Enter a number for fast/);
  assert.equal(formatMultiplier(1.35), '×1.35');
});

test('no speed profile buttons or profile editing panel on the Control page', () => {
  const html = page();
  assert.ok(!html.includes('data-speed='), 'Slow / Normal / Fast removed: Walking speed sets the keyboard');
  assert.ok(!html.includes('Adjust speed profiles'), 'profile editing panel removed');
});

test('movement buttons carry the Pi direction names and Center uses CenterHead', () => {
  const html = page();
  for (const direction of ['forward', 'backward', 'rotate_left', 'rotate_right', 'shift_left', 'shift_right']) {
    assert.match(html, new RegExp(`data-op="walk" data-direction="${direction}"`));
  }
  assert.match(html, /data-op="head-center"(?![^>]*disabled)/);
  assert.match(page({ catalog: [{ method: 'set_pwm_servo' }] }), /data-op="head-center"[^>]*disabled/);
});

test('demo mode simulates timing and CenterHead in the browser and validates saves', async () => {
  const demo = createDemo();
  assert.deepEqual((await demo.command('GetMovementTiming')).profiles, { slow: 1.35, normal: 1, fast: 0.85 });
  await demo.command('SetMovementTiming', [{ slow: 2.5, normal: 1.5, fast: 1 }]);
  assert.deepEqual((await demo.command('GetMovementTiming')).profiles, { slow: 2.5, normal: 1.5, fast: 1 });
  await assert.rejects(demo.command('SetMovementTiming', [{ slow: 1, normal: 2, fast: 1 }]), /at least Normal/);
  assert.deepEqual((await demo.command('CenterHead', [500])).targets, { servo1: 933, servo2: 1457 });
});
