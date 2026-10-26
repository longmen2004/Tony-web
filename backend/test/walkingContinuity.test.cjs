// Held keyboard walking must stay ONE continuous movement: one start, renewals every
// 400 ms, no stop/stand/restart while the key is held, one stop on release, and
// background reads must not get in the way. Fake Pi + fake clock: nothing moves.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createManualMovementService } = require('../src/services/manualMovementService.cjs');
const { createRobotRepository } = require('../src/repositories/robotRepository.cjs');
const { createCommandService } = require('../src/services/commandService.cjs');
const { createApplication } = require('../src/app.cjs');
const { loadConfig } = require('../src/config.cjs');
const { AppError } = require('../src/domain/errors.cjs');
const { robot, hardware } = require('./fixtures.cjs');

const LEASE_MS = 1800, RENEW_MS = 400;
const MOTION_METHODS = ['StopPCMovement', 'RunActionFrom', 'RunActionWithSpeed', 'ActionForDuration', 'SetMovementTiming', 'StandUp'];

function walkingSpeed() {
  const original = { go_forward: 0.5, back_fast: 1, turn_left: 1, turn_right: 1, left_move: 1.3, right_move: 1.3 };
  return { revision: 'rev-1', runtime: null, actions: Object.fromEntries(Object.entries(original).map(([a, o]) =>
    [a, { duration_seconds: a === 'go_forward' ? 0.5 : o, original_seconds: o, minimum_seconds: o * 0.85, maximum_seconds: o * 3 }])) };
}

// Fake Pi with the real lease rule of pc_movement.py: a renewal after the deadline is refused.
function fakePi(clock) {
  const pi = { token: null, deadline: 0, calls: [], walking: false };
  const reject = reason => { throw new AppError('ROBOT_REJECTED', 'Robot rejected', 422, { reason }); };
  pi.sendCommand = async (id, method, params = []) => {
    pi.calls.push([method, ...params]);
    switch (method) {
      case 'GetJoystickMovementTiming': return walkingSpeed();
      case 'GetMovementTiming': return { profiles: { slow: 1, normal: 1, fast: 1 } };
      case 'GetPCMovementStatus': return { active: pi.walking, phase: pi.walking ? 'walking' : 'idle', error: null };
      case 'StartPCMovement': pi.token = params[2]; pi.walking = true; pi.deadline = clock.now + LEASE_MS; return { active: true };
      case 'RenewPCMovement':
        if (params[0] !== pi.token || clock.now >= pi.deadline) reject('No renewable movement for this token');
        pi.deadline = clock.now + LEASE_MS; return { active: true };
      case 'StopPCMovement': pi.walking = false; return { active: false };
      default: return [];
    }
  };
  return pi;
}
function setup() {
  const clock = { now: 1000000 };
  const pi = fakePi(clock);
  const movement = createManualMovementService({ commandService: pi, wait: async () => {}, now: () => clock.now });
  return { clock, pi, movement };
}

test('one held press across many gait cycles: one start, a renewal every 400 ms, no stop or stand until release', async () => {
  const { clock, pi, movement } = setup();
  await movement.handle(robot.id, { action: 'start', token: 'held-press-1', direction: 'forward' });
  // 10 s of holding = 25 renewals. With forward at 0.5 s per action that is many gait cycles.
  for (let i = 0; i < 25; i++) {
    clock.now += RENEW_MS;
    await movement.handle(robot.id, { action: 'renew', token: 'held-press-1' });
  }
  const names = pi.calls.map(call => call[0]);
  assert.equal(names.filter(n => n === 'StartPCMovement').length, 1);
  assert.equal(names.filter(n => n === 'RenewPCMovement').length, 25);
  assert.ok(!names.some(n => MOTION_METHODS.includes(n)), 'no stop, stand, action replay or timing write while holding');
  assert.equal(names.filter(n => n === 'GetJoystickMovementTiming').length, 1, 'Walking speed read once per press, not per cycle');
  assert.equal(names.filter(n => n === 'GetMovementTiming').length, 1);
  assert.ok(pi.walking);
  await movement.handle(robot.id, { action: 'stop', token: 'held-press-1' });
  assert.deepEqual(pi.calls.filter(c => c[0] === 'StopPCMovement'), [['StopPCMovement', 'held-press-1']], 'exactly one stop on release');
});

test('joint-position reads are refused while a key walks, and allowed again after release or a lapsed lease', async () => {
  const { clock, movement } = setup();
  assert.doesNotThrow(() => movement.checkBusRead(robot.id, 'GetBusServosPulse'));
  await movement.handle(robot.id, { action: 'start', token: 'held-press-2', direction: 'forward' });
  assert.throws(() => movement.checkBusRead(robot.id, 'GetBusServosPulse'), { code: 'MOTION_ACTIVE' });
  assert.doesNotThrow(() => movement.checkBusRead(robot.id, 'GetIMUData'), 'only reads on the servo bus wait');
  assert.doesNotThrow(() => movement.checkBusRead(robot.id, 'GetAutoStandUpStatus'), 'fall-recovery status keeps working');
  clock.now += RENEW_MS;
  await movement.handle(robot.id, { action: 'renew', token: 'held-press-2' });
  clock.now += 2900;
  assert.throws(() => movement.checkBusRead(robot.id, 'GetBusServosPulse'), { code: 'MOTION_ACTIVE' }, 'within 3 s of the last renewal');
  clock.now += 200;
  assert.doesNotThrow(() => movement.checkBusRead(robot.id, 'GetBusServosPulse'), 'a press that was never stopped cannot block reads forever');
  await movement.handle(robot.id, { action: 'start', token: 'held-press-3', direction: 'forward' }).catch(() => {});
  await movement.handle(robot.id, { action: 'stop', token: 'held-press-3' });
  assert.doesNotThrow(() => movement.checkBusRead(robot.id, 'GetBusServosPulse'));
});

test('a renewal is never queued behind a slow write or a slow read in the gateway', async () => {
  const repository = createRobotRepository();
  repository.saveRobot(robot);
  const gates = {};
  const calls = [];
  const commandService = createCommandService({ repository, callRobot: async (ip, method) => {
    calls.push(method);
    if (method === 'GetHardwareConfig') return hardware;
    if (gates[method]) await gates[method].promise;
    return [true, { ok: true }, method];
  } });
  const gate = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
  gates.set_pwm_servo = gate(); gates.GetBusServosPulse = gate();
  const slowWrite = commandService.sendCommand(robot.id, 'set_pwm_servo', [150, 1, 1, 1500]);
  const slowRead = commandService.sendCommand(robot.id, 'GetBusServosPulse', ['angularReadback']);
  await new Promise(resolve => setImmediate(resolve));
  // Both are still waiting for the robot; the renewal and heartbeat go straight through.
  assert.deepEqual(await commandService.sendCommand(robot.id, 'RenewPCMovement', ['held-press-4']), { ok: true });
  assert.deepEqual(await commandService.sendCommand(robot.id, 'Heartbeat'), { ok: true });
  gates.set_pwm_servo.resolve(); gates.GetBusServosPulse.resolve();
  await Promise.all([slowWrite, slowRead]);
});

test('a refused renewal is reported with the robot reason and nothing is restarted', async () => {
  const { clock, pi, movement } = setup();
  await movement.handle(robot.id, { action: 'start', token: 'held-press-5', direction: 'forward' });
  clock.now += LEASE_MS + 100; // the lease ran out: the Pi already stopped by itself
  await assert.rejects(movement.handle(robot.id, { action: 'renew', token: 'held-press-5' }), { code: 'ROBOT_REJECTED' });
  assert.equal(pi.calls.filter(c => c[0] === 'StartPCMovement').length, 1, 'never restarted by the gateway');
});

test('HTTP: GetBusServosPulse waits while a key walks; nothing reaches the robot for it', async t => {
  const calls = [];
  const app = createApplication({
    config: loadConfig({ PORT: '0', SCAN_INTERVAL_MS: '0' }),
    discover: async () => [robot],
    callRobot: async (ip, method, params) => {
      calls.push(method);
      if (method === 'GetHardwareConfig') return hardware;
      if (method === 'GetJoystickMovementTiming') return [true, walkingSpeed(), method];
      if (method === 'GetMovementTiming') return [true, { profiles: { slow: 1, normal: 1, fast: 1 } }, method];
      if (method === 'GetPCMovementStatus') return [true, { active: false, phase: 'idle' }, method];
      return [true, { active: true }, method];
    }
  });
  const address = await app.start();
  t.after(() => app.close());
  const base = 'http://127.0.0.1:' + address.port;
  const post = (path, body) => fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  await fetch(base + '/api/discover', { method: 'POST' });
  const path = '/api/robots/' + robot.id;
  assert.equal((await post(path + '/manual-movement', { action: 'start', token: 'http-press-1', direction: 'forward' })).status, 200);
  const before = calls.length;
  const read = await post(path + '/commands', { method: 'GetBusServosPulse', params: ['angularReadback'] });
  assert.equal(read.status, 409);
  assert.equal((await read.json()).error.code, 'MOTION_ACTIVE');
  assert.equal(calls.length, before, 'refused before reaching the robot');
  assert.equal((await post(path + '/commands', { method: 'GetIMUData', params: [] })).status, 200);
  assert.equal((await post(path + '/manual-movement', { action: 'stop', token: 'http-press-1' })).status, 200);
  assert.equal((await post(path + '/commands', { method: 'GetBusServosPulse', params: ['angularReadback'] })).status, 200);
});

test('optional trace: one event per held-key request with arrival gap and timing, behavior unchanged', async () => {
  const clock = { now: 1000000 };
  const pi = fakePi(clock);
  const events = [];
  const movement = createManualMovementService({ commandService: pi, wait: async () => {}, now: () => clock.now, trace: event => events.push(event) });
  await movement.handle(robot.id, { action: 'start', token: 'traced-press', direction: 'forward' });
  clock.now += RENEW_MS;
  await movement.handle(robot.id, { action: 'renew', token: 'traced-press' });
  clock.now += 1900; // a stalled renewal: the lease has lapsed, the Pi refuses
  await assert.rejects(movement.handle(robot.id, { action: 'renew', token: 'traced-press' }));
  await movement.handle(robot.id, { action: 'stop', token: 'traced-press' });
  assert.deepEqual(events.map(e => [e.action, e.gapMs, e.ok]), [['start', null, true], ['renew', 400, true], ['renew', 1900, false], ['stop', 0, true]]);
  assert.equal(events[2].code, 'ROBOT_REJECTED');
  assert.equal(events[0].direction, 'forward');
});
