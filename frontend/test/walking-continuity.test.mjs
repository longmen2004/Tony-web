// Held W/A/S/D in the browser: one press = one token, renewals every 400 ms, no stop or
// restart while held, one stop on release; slow or lost renewals are handled without
// ending a healthy walk, and a lapsed lease or a refusal still stops safely.
// Fake clock and fake gateway: nothing is sent anywhere.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHeldMovement, unansweredRenewal } from '../public/controls/held-movement.mjs';
import { createMotionQuiet, SETTLE_MS } from '../public/controls/motion-quiet.mjs';

const tick = () => new Promise(resolve => setImmediate(resolve));
const timeoutError = () => Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });

// clock.advance(ms) runs the 400 ms renewal timer as real time would.
function harness(answer = () => ({})) {
  const clock = { now: 0 };
  const calls = [], errors = [];
  let timer = null, next = 0;
  const movement = createHeldMovement({
    request: async (action, token, direction) => { calls.push({ action, token, direction, at: clock.now }); return answer(action, calls.length); },
    newToken: () => `press-${++next}`, failed: error => errors.push(error), now: () => clock.now,
    schedule: fn => { timer = fn; return fn; }, unschedule: () => { timer = null; }
  });
  clock.advance = async ms => {
    for (let t = 0; t < ms; t += 400) { clock.now += 400; if (timer) { timer(); } await tick(); await tick(); }
  };
  return { clock, calls, errors, movement, actions: () => calls.map(c => c.action), hasTimer: () => !!timer };
}

test('holding for 10 s: one start, 25 renewals with one token, no stop until release, then one stop', async () => {
  const h = harness();
  await h.movement.setDirection('forward');
  await h.clock.advance(10000);
  assert.equal(h.actions().filter(a => a === 'start').length, 1);
  assert.equal(h.actions().filter(a => a === 'renew').length, 25);
  assert.ok(!h.actions().includes('stop'), 'no stop while held');
  assert.ok(h.calls.every(c => c.token === 'press-1'));
  await h.movement.stop();
  assert.deepEqual(h.actions().filter(a => a === 'stop'), ['stop']);
  assert.equal(h.hasTimer(), false);
  assert.deepEqual(h.movement.lastHold, { renewals: 25, maxGapMs: 400, missed: 0 });
  assert.deepEqual(h.errors, []);
});

test('one renewal with no answer does not end a healthy walk; the next tick renews', async () => {
  const h = harness((action, n) => { if (action === 'renew' && n === 3) throw timeoutError(); return {}; });
  await h.movement.setDirection('forward');
  await h.clock.advance(4000);
  assert.ok(!h.actions().includes('stop'));
  assert.equal(h.actions().filter(a => a === 'start').length, 1, 'never restarted');
  await h.movement.stop();
  assert.equal(h.movement.lastHold.missed, 1);
  assert.equal(h.movement.lastHold.maxGapMs, 800, 'the gap is visible after release');
  assert.deepEqual(h.errors, []);
});

test('no renewal confirmed for a whole lease: stop once, report, and never restart while the key stays down', async () => {
  const h = harness(action => { if (action === 'renew') throw timeoutError(); return {}; });
  await h.movement.setDirection('forward');
  await h.clock.advance(3000);
  assert.deepEqual(h.actions().filter(a => a !== 'renew'), ['start', 'stop']);
  const stopAt = h.calls.find(c => c.action === 'stop').at;
  assert.ok(stopAt >= 1800 && stopAt <= 2400, `stopped once the 1.8 s lease had passed (at ${stopAt} ms)`);
  assert.equal(h.errors.length, 1);
  assert.equal(h.errors[0].code, 'RENEWAL_LAPSED');
  assert.equal(h.movement.active, false);
  assert.equal(h.hasTimer(), false);
});

test('a refused renewal stops at once (e.g. robot already stopped or fell)', async () => {
  const refused = Object.assign(new Error('No renewable movement for this token'), { code: 'ROBOT_REJECTED' });
  const h = harness(action => { if (action === 'renew') throw refused; return {}; });
  await h.movement.setDirection('forward');
  await h.clock.advance(400);
  assert.deepEqual(h.actions(), ['start', 'renew', 'stop']);
  assert.equal(h.errors[0], refused);
  assert.equal(unansweredRenewal(refused), false);
  assert.equal(unansweredRenewal(timeoutError()), true);
  assert.equal(unansweredRenewal({ code: 'ROBOT_TIMEOUT' }), true);
});

test('only one renewal is in flight: a slow one is never doubled up', async () => {
  let release;
  const h = harness((action, n) => (action === 'renew' && n === 2 ? new Promise(resolve => { release = resolve; }) : {}));
  await h.movement.setDirection('forward');
  await h.clock.advance(1200); // three ticks while the first renewal is still waiting
  assert.equal(h.actions().filter(a => a === 'renew').length, 1);
  release({}); await tick();
  await h.clock.advance(400);
  assert.equal(h.actions().filter(a => a === 'renew').length, 2);
  await h.movement.stop();
});

test('fall recovery / blur / disconnect release: one stop, renewals end, no automatic restart', async () => {
  const h = harness();
  await h.movement.setDirection('forward');
  await h.clock.advance(1200);
  await h.movement.stop(); // what releaseMovement() calls for recovery, blur, hidden page, disconnect
  await h.clock.advance(2000);
  assert.deepEqual(h.actions().filter(a => a !== 'renew'), ['start', 'stop']);
  assert.equal(h.actions().filter(a => a === 'renew').length, 3);
});

test('background reads wait while moving and until the robot has finished standing', () => {
  const clock = { now: 0 };
  const quiet = createMotionQuiet({ now: () => clock.now });
  assert.equal(quiet.quiet(false), false, 'idle: reads allowed');
  assert.equal(quiet.quiet(true), true, 'key held: reads wait');
  clock.now = 5000;
  assert.equal(quiet.quiet(false), true, 'just released: gait end and stand_slow still running');
  clock.now = 5000 + SETTLE_MS - 1;
  assert.equal(quiet.quiet(false), true);
  clock.now = 5000 + SETTLE_MS;
  assert.equal(quiet.quiet(false), false, 'reads resume');
});
