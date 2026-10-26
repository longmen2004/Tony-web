// Held W/A/S/D movement with the Pi's PC movement API (start / renew / stop).
// Requests are recorded, never sent.
import test from 'node:test';
import assert from 'node:assert/strict';
import { movementDirection, createHeldMovement } from '../public/controls/held-movement.mjs';
import { headDirection } from '../public/controls/head-control.mjs';
const tick = () => new Promise(resolve => setImmediate(resolve));

function harness({ request } = {}) {
  const calls = [], timers = new Set(), errors = [];
  let next = 0;
  const movement = createHeldMovement({
    // The speed is not sent: the gateway uses the shared Walking speed for each new press.
    request: async (action, token, direction) => { calls.push(direction === undefined ? { action, token } : { action, token, direction }); return request?.(action); },
    newToken: () => `token-${++next}`, failed: e => errors.push(e),
    schedule: (fn, ms) => { assert.equal(ms, 400); timers.add(fn); return fn; }, unschedule: fn => timers.delete(fn)
  });
  return { movement, calls, timers, errors, renew: () => [...timers][0]() };
}

test('keyboard maps W/S/A/D and Shift+A/D to the Pi direction names', () => {
  assert.equal(movementDirection('KeyW'), 'forward');
  assert.equal(movementDirection('KeyS'), 'backward');
  assert.equal(movementDirection('KeyA'), 'rotate_left');
  assert.equal(movementDirection('KeyD'), 'rotate_right');
  assert.equal(movementDirection('KeyA', true), 'shift_left');
  assert.equal(movementDirection('KeyD', true), 'shift_right');
  assert.equal(movementDirection('KeyW', true), 'forward');
  assert.equal(movementDirection('KeyQ'), null);
  assert.deepEqual(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home'].map(headDirection), ['up', 'down', 'left', 'right', null]);
});

test('a held key starts once, renews every 400 ms with the same token, and stops on release', async () => {
  const h = harness();
  await h.movement.setDirection('forward');
  await h.movement.setDirection('forward'); // nothing new to send
  await h.renew(); await h.renew();
  await h.movement.stop();
  assert.deepEqual(h.calls.map(c => c.action), ['start', 'renew', 'renew', 'stop']);
  assert.deepEqual(h.calls[0], { action: 'start', token: 'token-1', direction: 'forward' });
  assert.ok(h.calls.every(c => c.token === 'token-1'));
  assert.equal(h.timers.size, 0, 'renewal stops on release');
  assert.equal(h.movement.active, false);
});

test('Shift while held keeps the token; a new press gets a fresh token', async () => {
  const h = harness();
  await h.movement.setDirection('rotate_left');
  await h.movement.setDirection('shift_left');   // Shift pressed while A held
  assert.deepEqual(h.calls.map(c => [c.action, c.token, c.direction]), [
    ['start', 'token-1', 'rotate_left'],
    ['start', 'token-1', 'shift_left']
  ]);
  assert.equal(h.movement.refresh, undefined, 'no speed selector to follow');
  await h.movement.stop();
  await h.movement.setDirection('backward');
  assert.equal(h.calls.at(-1).token, 'token-2', 'a new press = new token = Walking speed read again by the gateway');
});

test('release during a pending start sends stop at once and never renews', async () => {
  let finish;
  const h = harness({ request: action => action === 'start' ? new Promise(resolve => { finish = resolve; }) : {} });
  h.movement.setDirection('forward'); await tick();
  h.movement.stop();
  assert.deepEqual(h.calls.map(c => c.action), ['start', 'stop']);
  finish({ active: true }); await tick(); await tick();
  assert.deepEqual(h.calls.map(c => c.action), ['start', 'stop'], 'no second stop, no renewal');
  assert.equal(h.timers.size, 0);
  assert.equal(h.movement.active, false);
  assert.deepEqual(h.errors, []);
});

test('an uncertain start failure stops once, reports once and is not retried', async () => {
  const h = harness({ request: action => { if (action === 'start') throw new Error('gateway timed out'); return {}; } });
  await h.movement.setDirection('forward');
  assert.deepEqual(h.calls.map(c => c.action), ['start', 'stop']);
  assert.equal(h.errors.length, 1);
  assert.equal(h.movement.active, false);
});

test('a renewal failure stops movement and does not restart while the key stays down', async () => {
  const h = harness({ request: action => { if (action === 'renew') throw new Error('robot rejected renew'); return {}; } });
  await h.movement.setDirection('forward');
  await h.renew(); await tick();
  assert.deepEqual(h.calls.map(c => c.action), ['start', 'renew', 'stop']);
  assert.equal(h.errors.length, 1);
  assert.equal(h.movement.active, false);
  assert.equal(h.timers.size, 0);
});

test('a start the gateway reports as already released does not renew', async () => {
  const h = harness({ request: action => action === 'start' ? { stopped: true } : {} });
  await h.movement.setDirection('forward');
  assert.equal(h.timers.size, 0);
});

test('release and quick re-press during a pending start: stop the first, start a fresh token', async () => {
  let finish;
  const h = harness({ request: action => action === 'start' && !finish ? new Promise(resolve => { finish = resolve; }) : {} });
  h.movement.setDirection('forward'); await tick();
  h.movement.stop();
  h.movement.setDirection('forward'); // pressed again before the first start answered
  finish({ stopped: true }); await tick(); await tick();
  assert.deepEqual(h.calls.map(c => [c.action, c.token]), [['start', 'token-1'], ['stop', 'token-1'], ['start', 'token-2']]);
  assert.equal(h.timers.size, 1, 'the new press renews');
  await h.movement.stop();
  assert.equal(h.calls.at(-1).action, 'stop');
});
