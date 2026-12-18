// Held Manual PC movement uses the Pi's PC movement API. Everything here is a fake Pi
// that follows the rules in pi_pc_movement/pc_movement.py; nothing moves a robot.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createManualMovementService } = require('../src/services/manualMovementService.cjs');
const { AppError } = require('../src/domain/errors.cjs');

// Shared Walking speed as GetJoystickMovementTiming reports it (seconds; original = the
// action file's own time). Keyboard factor = duration / original.
function walkingSpeed(durations = {}) {
  const original = { go_forward: 0.5, back_fast: 1, turn_left: 1, turn_right: 1, left_move: 1.3, right_move: 1.3 };
  const saved = { go_forward: 1, back_fast: 1, turn_left: 1, turn_right: 1, left_move: 1.3, right_move: 1.3, ...durations };
  return { revision: 'rev-1', persisted: true, applies: 'next_movement', runtime: null,
    actions: Object.fromEntries(Object.keys(original).map(a => [a, { duration_seconds: saved[a], original_seconds: original[a],
      minimum_seconds: a === 'go_forward' ? 0.5 : original[a] * 0.85, maximum_seconds: a === 'go_forward' ? 3 : original[a] * 3 }])) };
}

// Fake Pi: one owner token, stopped tokens refused, a stopped session stays active
// for `finishPolls` status reads (finishing + standing) before it becomes idle.
// The keyboard timing factor (Get/SetMovementTiming) can change only while idle.
function fakePi({ finishPolls = 2, failStart, renewError, durations, profiles = { slow: 1.35, normal: 1, fast: 0.85 } } = {}) {
  const pi = { token: null, target: null, finishing: 0, cancelled: new Set(), error: null, calls: [], timing: walkingSpeed(durations), profiles: { ...profiles } };
  pi.status = () => ({ active: pi.token !== null, phase: pi.token ? (pi.target ? 'walking' : 'standing') : (pi.error ? 'error' : 'idle'),
    direction: pi.target?.[0] ?? null, speed: pi.target?.[1] ?? null, error: pi.error, lease_ms: 1800 });
  const reject = reason => { throw new AppError('ROBOT_REJECTED', 'Robot rejected', 422, { reason }); };
  pi.sendCommand = async (id, method, params = []) => {
    pi.calls.push([method, ...params]);
    if (method === 'GetPCMovementStatus') {
      if (pi.token && !pi.target && --pi.finishing <= 0) { pi.token = null; }
      return pi.status();
    }
    if (method === 'StartPCMovement') {
      const [direction, speed, token] = params;
      if (failStart) throw failStart;
      if (pi.cancelled.has(token)) reject('This movement token has already been stopped');
      if (pi.token && (pi.token !== token || !pi.target)) reject('Movement is busy or stopping; wait for idle');
      pi.token = token; pi.target = [direction, speed]; pi.error = null;
      return pi.status();
    }
    if (method === 'RenewPCMovement') {
      if (renewError) { pi.error = renewError; pi.token = null; pi.target = null; }
      if (params[0] !== pi.token || !pi.target) reject('No renewable movement for this token');
      return pi.status();
    }
    if (method === 'StopPCMovement') {
      const [token] = params;
      if (token) pi.cancelled.add(token);
      if (!token || token === pi.token) { if (pi.target) pi.finishing = finishPolls; pi.target = null; }
      return pi.status();
    }
    if (method === 'GetJoystickMovementTiming') return structuredClone(pi.timing);
    if (method === 'GetMovementTiming') return { profiles: { ...pi.profiles }, minimum: 0.85, maximum: 3 };
    if (method === 'SetMovementTiming') {
      if (pi.token) reject('Stop movement before changing profiles');
      pi.profiles = { ...params[0] }; return { profiles: { ...pi.profiles } };
    }
    return [];
  };
  return pi;
}
const setup = options => {
  const pi = fakePi(options);
  const service = createManualMovementService({ commandService: pi, wait: () => new Promise(setImmediate), idleTimeoutMs: 300 });
  return { pi, service };
};
const press = (service, token, direction) => service.handle('robot', { action: 'start', token, direction });
const methods = pi => pi.calls.map(c => c[0]).filter(m => m !== 'GetPCMovementStatus');

test('all six directions start with the Walking speed factor, with no action loop or stand', async () => {
  const factors = { forward: 2, backward: 1, rotate_left: 1, rotate_right: 1, shift_left: 1, shift_right: 1 };
  for (const direction of Object.keys(factors)) {
    const { pi, service } = setup({ finishPolls: 1 });
    const token = `key-${direction}`;
    const reply = await press(service, token, direction);
    await service.handle('robot', { action: 'renew', token });
    await service.handle('robot', { action: 'stop', token });
    assert.deepEqual(pi.calls.find(c => c[0] === 'StartPCMovement'), ['StartPCMovement', direction, 'normal', token]);
    const f = factors[direction];
    assert.deepEqual(pi.calls.find(c => c[0] === 'SetMovementTiming'), ['SetMovementTiming', { slow: f, normal: f, fast: f }]);
    assert.deepEqual(methods(pi), ['GetJoystickMovementTiming', 'GetMovementTiming', 'SetMovementTiming', 'StartPCMovement', 'RenewPCMovement', 'StopPCMovement']);
    assert.equal(reply.timing.factor, f);
  }
});

test('the factor is written only when it changes, and only once the robot is idle', async () => {
  const { pi, service } = setup({ finishPolls: 3 });
  await press(service, 'forward-one', 'forward');           // factor 2.0 written
  await service.handle('robot', { action: 'stop', token: 'forward-one' });
  pi.calls.length = 0;
  await press(service, 'forward-two', 'forward');           // same factor: no write
  assert.ok(!pi.calls.some(c => c[0] === 'SetMovementTiming'));
  await service.handle('robot', { action: 'stop', token: 'forward-two' });
  pi.calls.length = 0;
  const reply = await press(service, 'backward-1', 'backward'); // factor 1.0 while the last press still stands
  assert.equal(reply.active, true);
  const order = pi.calls.map(c => c[0]);
  const set = order.indexOf('SetMovementTiming');
  assert.ok(set > 0 && order[set - 1] === 'GetPCMovementStatus', 'written right after an idle status');
  assert.ok(set < order.indexOf('StartPCMovement'));
  assert.deepEqual(pi.profiles, { slow: 1, normal: 1, fast: 1 });
});

test('Shift while holding keeps the token and the factor the press started with', async () => {
  const { pi, service } = setup({ durations: { turn_left: 2, left_move: 1.3 } });
  const first = await press(service, 'held-token-1', 'rotate_left');   // factor 2.0
  pi.calls.length = 0;
  const second = await press(service, 'held-token-1', 'shift_left');   // Shift pressed
  assert.deepEqual(methods(pi), ['StartPCMovement'], 'no timing read or write while moving');
  assert.deepEqual(pi.calls[0], ['StartPCMovement', 'shift_left', 'normal', 'held-token-1']);
  assert.equal(first.timing.factor, 2);
  assert.equal(second.timing.factor, 2);
  assert.equal(second.timing.kept, true);
});

test('forward longer than 1.5 s is limited to the keyboard maximum and says so', async () => {
  const { pi, service } = setup({ durations: { go_forward: 2.5 } });
  const reply = await press(service, 'slow-forward', 'forward');
  assert.deepEqual([reply.timing.factor, reply.timing.keyboardSeconds, reply.timing.seconds, reply.timing.limited], [3, 1.5, 2.5, true]);
  assert.deepEqual(pi.profiles, { slow: 3, normal: 3, fast: 3 });
  const normal = setup({ durations: { go_forward: 1.2 } });
  const ok = await press(normal.service, 'forward-1-2s', 'forward');
  assert.deepEqual([ok.timing.factor, ok.timing.keyboardSeconds, ok.timing.limited], [2.4, 1.2, false]);
});

test('no Walking speed or a failed factor write means nothing starts, and nothing is retried', async () => {
  const unreadable = setup();
  unreadable.pi.sendCommand = async (id, method) => { if (method === 'GetJoystickMovementTiming') throw new AppError('ROBOT_TIMEOUT', 'timed out', 504); return []; };
  await assert.rejects(press(unreadable.service, 'no-speed-1', 'forward'), { code: 'WALKING_SPEED_UNAVAILABLE' });
  const missing = setup();
  missing.pi.timing = { actions: {} };
  await assert.rejects(press(missing.service, 'no-speed-2', 'forward'), { code: 'WALKING_SPEED_UNAVAILABLE' });
  assert.ok(!missing.pi.calls.some(c => c[0] === 'StartPCMovement'));
  const failing = setup();
  const original = failing.pi.sendCommand;
  let writes = 0;
  failing.pi.sendCommand = async (id, method, params) => { if (method === 'SetMovementTiming') { writes++; throw new AppError('ROBOT_TIMEOUT', 'timed out', 504); } return original(id, method, params); };
  await assert.rejects(press(failing.service, 'write-fails', 'forward'), { code: 'ROBOT_TIMEOUT' });
  assert.equal(writes, 1);
  assert.ok(!failing.pi.calls.some(c => c[0] === 'StartPCMovement'));
});

test('a key released while waiting to change the factor changes nothing', async () => {
  const { pi, service } = setup({ finishPolls: 50 });
  await press(service, 'forward-walk', 'forward');
  await service.handle('robot', { action: 'stop', token: 'forward-walk' });
  const waiting = press(service, 'backward-waits', 'backward');
  await new Promise(setImmediate); await new Promise(setImmediate);
  await service.handle('robot', { action: 'stop', token: 'backward-waits' });
  assert.deepEqual(await waiting, { stopped: true });
  assert.deepEqual(pi.profiles, { slow: 2, normal: 2, fast: 2 }, 'still the forward factor');
});

test('renewals and a direction change keep the same token (unchanged)', async () => {
  const { pi, service } = setup();
  await press(service, 'held-token-1', 'rotate_left');
  await service.handle('robot', { action: 'renew', token: 'held-token-1' });
  await press(service, 'held-token-1', 'shift_left'); // Shift pressed while A is held
  assert.deepEqual(pi.status().direction, 'shift_left');
  assert.ok(pi.calls.filter(c => /^(Start|Renew|Stop)PCMovement$/.test(c[0])).every(c => c.at(-1) === 'held-token-1'));
});

test('a new press waits until the previous press has finished standing', async () => {
  const { pi, service } = setup({ finishPolls: 3 });
  await press(service, 'first-press', 'forward');
  await service.handle('robot', { action: 'stop', token: 'first-press' });
  const result = await press(service, 'second-press', 'backward');
  assert.equal(result.active, true);
  assert.equal(pi.token, 'second-press');
  const starts = pi.calls.filter(c => c[0] === 'StartPCMovement');
  assert.equal(starts.length, 2, 'the factor change waited for idle, then exactly one accepted start');
});

test('a key released before or during its start never starts later', async () => {
  const { pi, service } = setup();
  await service.handle('robot', { action: 'stop', token: 'released-early' });
  await assert.rejects(press(service, 'released-early', 'forward'), { code: 'MOVEMENT_CANCELLED' });
  assert.ok(!pi.calls.some(c => c[0] === 'StartPCMovement'));
  // Released while waiting for the previous session to stand:
  const busy = setup({ finishPolls: 50 });
  await press(busy.service, 'walking-one', 'forward');
  await busy.service.handle('robot', { action: 'stop', token: 'walking-one' });
  const waiting = press(busy.service, 'walking-two', 'forward');
  await new Promise(setImmediate);
  await busy.service.handle('robot', { action: 'stop', token: 'walking-two' });
  assert.deepEqual(await waiting, { stopped: true });
  assert.notEqual(busy.pi.token, 'walking-two');
});

test('an uncertain Start failure is reported and never retried', async () => {
  const timeout = new AppError('ROBOT_TIMEOUT', 'timed out', 504);
  const { pi, service } = setup({ failStart: timeout });
  await assert.rejects(press(service, 'timeout-key', 'forward'), { code: 'ROBOT_TIMEOUT' });
  assert.equal(pi.calls.filter(c => c[0] === 'StartPCMovement').length, 1);
});

test('the Pi reason is shown, and a worker error is reported on renewal', async () => {
  const { pi, service } = setup();
  pi.token = 'someone-else'; pi.target = null; pi.finishing = Infinity; // never becomes idle
  const blocked = setup();
  const realBlocked = blocked.pi.sendCommand;
  blocked.pi.sendCommand = async (id, method, params) => {
    if (method === 'StartPCMovement') throw new AppError('ROBOT_REJECTED', 'Robot rejected', 422, { reason: 'Stop joystick.service before PC movement' });
    return realBlocked(id, method, params);
  };
  await assert.rejects(press(blocked.service, 'joystick-on', 'forward'), /Stop joystick\.service before PC movement/);
  const failing = setup({ renewError: 'servo write failed' });
  await press(failing.service, 'renew-fail', 'forward');
  await assert.rejects(failing.service.handle('robot', { action: 'renew', token: 'renew-fail' }), /servo write failed/);
  await assert.rejects(press(service, 'never-idle', 'forward'), { code: 'PC_MOVEMENT_STILL_ACTIVE' });
});

test('stopAll stops any session, waits for active:false and reports errors', async () => {
  const { pi, service } = setup({ finishPolls: 3 });
  assert.deepEqual(await service.stopAll('robot'), { idle: true });
  assert.ok(!pi.calls.some(c => c[0] === 'StopPCMovement'), 'nothing to stop when idle');
  await press(service, 'walking-key', 'forward');
  assert.deepEqual(await service.stopAll('robot'), { idle: true });
  assert.deepEqual(pi.calls.find(c => c[0] === 'StopPCMovement'), ['StopPCMovement']);
  assert.equal(pi.status().active, false);
  // A session that ended with a motor-write error:
  await press(service, 'error-key-1', 'forward');
  const original = pi.sendCommand;
  pi.sendCommand = async (id, method, params) => {
    const result = await original(id, method, params);
    if (method === 'GetPCMovementStatus' && !result.active) { pi.error = 'servo write failed'; return pi.status(); }
    return result;
  };
  await assert.rejects(service.stopAll('robot'), /servo write failed/);
});

test('invalid movement requests do not reach the robot', async () => {
  const { pi, service } = setup();
  for (const body of [
    { action: 'start', token: 'short', direction: 'forward' },
    { action: 'start', token: 'valid-token', direction: 'left' },
    { action: 'start', token: 'valid-token', direction: 'forward', speed: 'normal' }, // speed comes from Walking speed
    { action: 'start', token: 'valid-token', direction: 'forward', stepSize: 'small' },
    { action: 'jump', token: 'valid-token' }
  ]) await assert.rejects(service.handle('robot', body), { code: 'INVALID_PARAMS' });
  assert.deepEqual(pi.calls, []);
});

// ---- One click / action library playback keeps RunActionFrom + stand_slow ----
function playSetup() {
  const calls = [];
  const service = createManualMovementService({ commandService: { async sendCommand(id, method, params) { calls.push({ method, params }); return []; } } });
  return { service, calls };
}

test('one-click actions and library playback request stand_slow after their action', async () => {
  const { service, calls } = playSetup();
  const result = await service.handle('robot', { action: 'play', token: 'click-001', library: 'ActionGroups', actionName: 'back_one_step', times: 1 });
  assert.equal(result.standingRequested, true);
  assert.deepEqual(calls.map(c => c.params), [['ActionGroups', 'back_one_step', 1], ['ActionGroups', 'stand_slow', 1]]);
  await service.handle('robot', { action: 'play', token: 'dance-001', library: 'MyLibrary', actionName: 'dance', times: 2 });
  assert.deepEqual(calls.slice(-2).map(c => c.params), [['MyLibrary', 'dance', 2], ['ActionGroups', 'stand_slow', 1]]);
});

test('standing action is not followed by a duplicate standing action', async () => {
  const { service, calls } = playSetup();
  await service.handle('robot', { action: 'play', token: 'stand-001', library: 'ActionGroups', actionName: 'stand_slow', times: 1 });
  assert.equal(calls.length, 1);
});

// ---- Movement buttons (RunActionWithSpeed with the Walking speed factor) and the
// ---- speed profiles route (Get/SetMovementTiming) ----
// Fake Pi motion controller: a finite action stays active for `polls` status reads.
function fakeMotionPi({ polls = 3, error = null, profiles = { slow: 2, normal: 1, fast: 0.85 }, durations } = {}) {
  const pi = { active: false, remaining: 0, error: null, profiles: { ...profiles }, calls: [], timing: walkingSpeed(durations) };
  const reject = reason => { throw new AppError('ROBOT_REJECTED', 'Robot rejected', 422, { reason }); };
  pi.sendCommand = async (id, method, params = []) => {
    pi.calls.push([method, ...params]);
    switch (method) {
      case 'GetPCMovementStatus':
        if (pi.active && --pi.remaining <= 0) { pi.active = false; pi.error = error; }
        return { active: pi.active, phase: pi.active ? 'playing' : (pi.error ? 'error' : 'idle'), error: pi.error };
      case 'GetMovementTiming': return { profiles: { ...pi.profiles }, minimum: 0.85, maximum: 3 };
      case 'GetJoystickMovementTiming': return structuredClone(pi.timing);
      case 'RunActionWithSpeed':
        if (pi.active) reject('Movement is busy or stopping; wait for idle');
        pi.active = true; pi.remaining = polls; pi.error = null; return { active: true };
      case 'StopPCMovement': if (pi.active) pi.remaining = Math.min(pi.remaining, 2); return { active: pi.active };
      case 'SetMovementTiming':
        if (pi.active) reject('Stop movement before changing profiles');
        pi.profiles = { ...params[0] }; return { profiles: pi.profiles };
      default: return [];
    }
  };
  return pi;
}
const motionSetup = options => {
  const pi = fakeMotionPi(options);
  return { pi, service: createManualMovementService({ commandService: pi, wait: () => new Promise(setImmediate), idleTimeoutMs: 300, stepTimeoutMs: 300 }) };
};
const click = (service, token, direction) => service.handle('robot', { action: 'step', token, direction });

test('a movement button plays one action at its Walking speed factor and waits for idle', async () => {
  for (const [seconds, value] of [[2, 2], [1, 1], [0.85, 0.85]]) {
    const { pi, service } = motionSetup({ durations: { back_fast: seconds } });
    const result = await click(service, `click-${String(seconds).replace(".", "_")}-01`, 'backward');
    assert.deepEqual([result.finished, result.action, result.multiplier, result.stopped], [true, 'back_one_step', value, false]);
    assert.equal(result.timing.seconds, seconds);
    assert.deepEqual(pi.calls.find(c => c[0] === 'RunActionWithSpeed'), ['RunActionWithSpeed', 'back_one_step', value, 1, 'ActionGroups']);
    assert.equal(pi.active, false, 'returns only after the Pi reports active:false');
    assert.ok(!pi.calls.some(c => ['RunActionFrom', 'StopActionGroup', 'SetMovementTiming'].includes(c[0])), 'no legacy action, extra stand or profile write');
  }
  const names = {};
  for (const direction of ['forward', 'backward', 'rotate_left', 'rotate_right', 'shift_left', 'shift_right']) {
    const { pi, service } = motionSetup({ polls: 1 });
    await click(service, `click-${direction}`, direction);
    names[direction] = pi.calls.find(c => c[0] === 'RunActionWithSpeed')[1];
  }
  assert.deepEqual(names, { forward: 'go_forward_one_small_step', backward: 'back_one_step', rotate_left: 'turn_left_small_step', rotate_right: 'turn_right_small_step', shift_left: 'left_move', shift_right: 'right_move' });
});

test('a saved Walking speed applies to the next button click', async () => {
  const { pi, service } = motionSetup({ polls: 1 });
  pi.timing.actions.go_forward.duration_seconds = 0.75;          // 0.75 s / 0.5 s = factor 1.5
  await click(service, 'after-save-1', 'forward');
  assert.equal(pi.calls.find(c => c[0] === 'RunActionWithSpeed')[2], 1.5);
  const none = motionSetup();
  none.pi.timing = { actions: {} };
  await assert.rejects(click(none.service, 'no-walking-speed', 'forward'), { code: 'WALKING_SPEED_UNAVAILABLE' });
  assert.ok(!none.pi.calls.some(c => c[0] === 'RunActionWithSpeed'));
});

test('Stop during a button action sends StopPCMovement and the click still ends after idle', async () => {
  const { pi, service } = motionSetup({ polls: 50 });
  const clicking = click(service, 'stop-me-001', 'forward');
  await new Promise(setImmediate); await new Promise(setImmediate);
  await service.handle('robot', { action: 'stop', token: 'stop-me-001' });
  const result = await clicking;
  assert.equal(result.stopped, true);
  assert.deepEqual(pi.calls.find(c => c[0] === 'StopPCMovement'), ['StopPCMovement']);
  assert.equal(pi.active, false);
});

test('a Pi error during a button action is reported, not retried', async () => {
  const { pi, service } = motionSetup({ polls: 2, error: 'servo write failed' });
  await assert.rejects(click(service, 'error-click', 'forward'), /servo write failed/);
  assert.equal(pi.calls.filter(c => c[0] === 'RunActionWithSpeed').length, 1);
  const busy = motionSetup();
  busy.pi.active = true; busy.pi.remaining = Infinity;
  await assert.rejects(click(busy.service, 'never-idle-1', 'forward'), { code: 'PC_MOVEMENT_STILL_ACTIVE' });
  const timeout = motionSetup();
  const original = timeout.pi.sendCommand;
  let attempts = 0;
  timeout.pi.sendCommand = async (id, method, params) => { if (method === 'RunActionWithSpeed') { attempts++; throw new AppError('ROBOT_TIMEOUT', 'timed out', 504); } return original(id, method, params); };
  await assert.rejects(click(timeout.service, 'uncertain-1', 'forward'), { code: 'ROBOT_TIMEOUT' });
  assert.equal(attempts, 1, 'timed out once, never replayed');
});

test('a button factor outside the robot range is limited, never sent out of range', async () => {
  const { pi, service } = motionSetup({ polls: 1, durations: { go_forward: 3 } }); // 3 s / 0.5 s = 6
  const result = await click(service, 'slow-forward-1', 'forward');
  assert.equal(pi.calls.find(c => c[0] === 'RunActionWithSpeed')[2], 3);
  assert.equal(result.timing.limited, true);
});

test('saving profiles validates, then stops movement and waits for idle before SetMovementTiming', async () => {
  const { pi, service } = motionSetup({ polls: 50 });
  for (const bad of [{ slow: 1, normal: 2, fast: 0.9 }, { slow: 3.2, normal: 1, fast: 0.9 }, { slow: 2, normal: 1, fast: 0.8 }, { slow: 2, normal: 1 }]) {
    await assert.rejects(service.saveTiming('robot', bad), { code: 'INVALID_PARAMS' });
  }
  assert.deepEqual(pi.calls, [], 'invalid values never reach the robot');
  pi.active = true; pi.remaining = 50; // walking
  const saved = await service.saveTiming('robot', { slow: 2.5, normal: 1.2, fast: 0.9 });
  assert.deepEqual(saved.profiles, { slow: 2.5, normal: 1.2, fast: 0.9 });
  const order = pi.calls.map(c => c[0]);
  assert.ok(order.indexOf('StopPCMovement') < order.indexOf('SetMovementTiming'));
  assert.equal(order[order.indexOf('SetMovementTiming') - 1], 'GetPCMovementStatus', 'saved right after an idle status');
});

test('Continuous IK prepare, keep (direction mapping + speed), bus read pause, and stop', async () => {
  const calls = [];
  let clock = 1000;
  const service = createManualMovementService({
    now: () => clock,
    commandService: {
      async sendCommand(id, method, params = []) {
        calls.push([method, ...params]);
        if (method === 'GetPCMovementStatus') return { active: false };
        return { engine: 'ik_gait', ok: true };
      }
    }
  });
  const prep = await service.handle('robot', { action: 'ik-prepare', token: 'ik-prep-01' });
  assert.equal(prep.prepared, true);
  assert.deepEqual(calls.at(-1), ['PrepareContinuousMovement']);

  const map = [
    ['forward', 'forward'],
    ['backward', 'backward'],
    ['rotate_left', 'turn_left'],
    ['rotate_right', 'turn_right'],
    ['shift_left', 'move_left'],
    ['shift_right', 'move_right']
  ];
  for (const [uiDir, ikDir] of map) {
    const res = await service.handle('robot', { action: 'ik-keep', token: 'ik-hold-01', direction: uiDir, speed: 0.5 });
    assert.equal(res.active, true);
    assert.equal(res.direction, ikDir);
    assert.deepEqual(calls.at(-1), ['KeepMoving', ikDir, 0.5]);
  }
  assert.equal(service.isWalking('robot'), true, 'bus reads pause while Continuous IK walks');
  assert.throws(() => service.checkBusRead('robot', 'GetBusServosPulse'), { code: 'MOTION_ACTIVE' });

  await service.handle('robot', { action: 'ik-stop', token: 'ik-hold-01' });
  assert.deepEqual(calls.at(-1), ['StopMovement']);
  assert.equal(service.isWalking('robot'), false);

  // Late renewal after stop is ignored and never restarts the robot.
  const countBefore = calls.length;
  const late = await service.handle('robot', { action: 'ik-keep', token: 'ik-hold-01', direction: 'forward', speed: 0.5 });
  assert.equal(late.stopped, true);
  assert.equal(calls.length, countBefore);

  // Invalid Continuous IK params are rejected before reaching the robot.
  for (const bad of [
    { action: 'ik-keep', token: 'ik-bad-001', direction: 'sideways', speed: 0.5 },
    { action: 'ik-keep', token: 'ik-bad-001', direction: 'forward', speed: 1.1 },
    { action: 'ik-keep', token: 'ik-bad-001', direction: 'forward', speed: -0.1 },
    { action: 'ik-keep', token: 'ik-bad-001', direction: 'forward', speed: 'fast' }
  ]) await assert.rejects(service.handle('robot', bad), { code: 'INVALID_PARAMS' });

  // stopAll sends StopMovement when Continuous IK was prepared or active.
  await service.handle('robot', { action: 'ik-prepare', token: 'ik-prep-02' });
  calls.length = 0;
  await service.stopAll('robot');
  assert.deepEqual(calls[0], ['StopMovement']);
});
