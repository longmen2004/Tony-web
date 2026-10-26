// Keyboard speed = shared Walking speed duration / the action's original duration.
const test = require('node:test');
const assert = require('node:assert/strict');
const { keyboardTiming, profilesFor, sameFactor, WALKING_ACTIONS } = require('../src/services/keyboardTiming.cjs');

const timing = actions => ({ revision: 'r', actions });
const item = (duration_seconds, original_seconds) => ({ duration_seconds, original_seconds });

test('each direction uses its own gait action', () => {
  assert.deepEqual(WALKING_ACTIONS, { forward: 'go_forward', backward: 'back_fast', rotate_left: 'turn_left', rotate_right: 'turn_right', shift_left: 'left_move', shift_right: 'right_move' });
  const t = timing({ go_forward: item(1, 0.5), back_fast: item(1.5, 1), left_move: item(1.3, 1.3) });
  assert.deepEqual([keyboardTiming(t, 'forward').factor, keyboardTiming(t, 'backward').factor, keyboardTiming(t, 'shift_left').factor], [2, 1.5, 1]);
  assert.equal(keyboardTiming(t, 'forward').keyboardSeconds, 1);
  assert.equal(keyboardTiming(t, 'forward').limited, false);
});

test('the keyboard range is 0.85 to 3.0: forward above 1.5 s is limited, and marked', () => {
  const t = timing({ go_forward: item(3, 0.5), turn_left: item(0.8, 1) });
  assert.deepEqual(keyboardTiming(t, 'forward'), { direction: 'forward', action: 'go_forward', seconds: 3, original: 0.5, factor: 3, keyboardSeconds: 1.5, limited: true, revision: 'r' });
  assert.deepEqual([keyboardTiming(t, 'rotate_left').factor, keyboardTiming(t, 'rotate_left').limited], [0.85, true]);
  assert.equal(keyboardTiming(timing({ go_forward: item(1.5, 0.5) }), 'forward').limited, false, '1.5 s is exactly the maximum');
});

test('missing or broken values give no timing (nothing should start)', () => {
  for (const t of [null, {}, timing({}), timing({ go_forward: item(1, 0) }), timing({ go_forward: item('1', 0.5) }), timing({ go_forward: item(NaN, 0.5) })]) {
    assert.equal(keyboardTiming(t, 'forward'), null);
  }
  assert.equal(keyboardTiming(timing({ go_forward: item(1, 0.5) }), 'jump'), null);
});

test('all three profiles carry the same factor', () => {
  assert.deepEqual(profilesFor(2), { slow: 2, normal: 2, fast: 2 });
  assert.equal(sameFactor({ slow: 2, normal: 2, fast: 2 }, 2), true);
  assert.equal(sameFactor({ slow: 2.5, normal: 2, fast: 2 }, 2), false);
  assert.equal(sameFactor(undefined, 2), false);
});
