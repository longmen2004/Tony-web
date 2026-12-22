// Tests for POST /control (start / stop / reset / restart) and the SSH program service.
// Every robot and SSH call is simulated: nothing here can move a physical robot.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createControlService } = require('../src/services/controlService.cjs');
const { createRobotProgramService } = require('../src/services/robotProgramService.cjs');
const { AppError } = require('../src/domain/errors.cjs');

// Builds a control service whose robot, movement and program calls are recorded in `calls`.
function setup({ send, program, stopAll } = {}) {
  const calls = [];
  let autoStandUp = true;
  const commandService = {
    async sendCommand(id, method, params) {
      calls.push(method === 'RunActionFrom' ? `RunActionFrom:${params[1]}` : method);
      if (send) { const result = await send(method, params); if (result !== undefined) return result; }
      if (method === 'GetAutoStandUpStatus') return { enabled: autoStandUp };
      if (method === 'SetAutoStandUp') { autoStandUp = params[0]; return { enabled: autoStandUp }; }
      return [];
    }
  };
  const manualMovement = { async stopAll() { calls.push('manual.stopAll'); if (stopAll) await stopAll(); } };
  const programService = {
    async run(id, action) {
      calls.push(`ssh:${action}`);
      if (program) { const result = await program(action); if (result !== undefined) return result; }
      return action === 'status' ? { gamepadConnected: true, gamepadService: 'inactive' } : { accepted: true };
    }
  };
  const service = createControlService({ commandService, manualMovement, programService });
  return { service, calls, setAuto: value => { autoStandUp = value; }, getAuto: () => autoStandUp };
}
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };

test('start runs one mode only after stopping the previous task', async () => {
  const { service, calls } = setup();
  assert.deepEqual(await service.handle('r', { action: 'start', mode: 5, method: 'pc' }), { started: true, mode: 5, method: null });
  assert.deepEqual(calls, ['ssh:pauseGamepad', 'StopJoystickMode', 'StopFunc', 'StopActionGroup', 'manual.stopAll', 'UnloadFunc', 'LoadFunc', 'StartFunc']);
});

test('gamepad start stops previous tasks and calls StartJoystickMode via RPC without SSH', async () => {
  const { service, calls } = setup();
  const res = await service.handle('r', { action: 'start', mode: 1, method: 'gamepad' });
  assert.deepEqual(res, { started: true, mode: 1, method: 'gamepad' });
  assert.equal(calls.at(-1), 'StartJoystickMode');
  assert.ok(!calls.includes('ssh:status') && !calls.includes('ssh:startGamepad'), 'no SSH needed to start Gamepad');
  assert.ok(!calls.includes('LoadFunc') && !calls.includes('StartFunc'), 'runs StartJoystickMode directly');
});

test('stop calls StopJoystickMode and ignores ROBOT_METHOD_MISSING on older robots', async () => {
  const { service, calls } = setup();
  assert.deepEqual(await service.handle('r', { action: 'stop' }), { stopped: true });
  assert.ok(calls.includes('StopJoystickMode'));
  const legacy = setup({ send: async method => { if (method === 'StopJoystickMode') throw new AppError('ROBOT_METHOD_MISSING', 'missing', 501); } });
  assert.deepEqual(await legacy.service.handle('r', { action: 'stop' }), { stopped: true });
});

test('invalid control requests never reach the robot', async () => {
  const { service, calls } = setup();
  for (const body of [{ action: 'poweroff' }, { action: 'start', mode: 0 }, { action: 'start', mode: 19 }, { action: 'start', mode: 1 }, { action: 'start', mode: 1, method: 'joystick' }, { action: 'stop', extra: 1 }]) {
    await assert.rejects(service.handle('r', body), { code: 'INVALID_PARAMS' });
  }
  assert.deepEqual(calls, []);
});

test('stop cancels a pending start before it loads the next mode', async () => {
  const gate = deferred();
  const { service, calls } = setup({ send: async method => { if (method === 'LoadFunc') await gate.promise; } });
  const starting = service.handle('r', { action: 'start', mode: 4, method: 'pc' });
  await new Promise(setImmediate);
  const stopping = service.handle('r', { action: 'stop' });
  gate.resolve();
  await assert.rejects(starting, { code: 'COMMAND_CANCELLED' });
  assert.deepEqual(await stopping, { stopped: true });
  assert.ok(!calls.includes('StartFunc'), 'StartFunc must not be sent after Stop');
  assert.equal(calls.at(-1), 'UnloadFunc');
});

test('stop sends StopActionGroup before the manual-movement stand, and attempts every step', async () => {
  const { service, calls } = setup({ send: async method => { if (method === 'StopFunc') throw new Error('timeout'); } });
  await assert.rejects(service.handle('r', { action: 'stop' }), error => error.code === 'STOP_UNCONFIRMED' && /StopFunc/.test(error.message));
  assert.ok(calls.indexOf('StopActionGroup') < calls.indexOf('manual.stopAll'));
  assert.ok(calls.includes('UnloadFunc'), 'later steps still run after a failure');
});

test('missing SSH configuration does not block RPC stop requests', async () => {
  const { service, calls } = setup({ program: async action => {
    if (action === 'pauseGamepad') throw new AppError('PROGRAM_CONTROL_UNAVAILABLE', 'not configured', 501);
  } });
  assert.deepEqual(await service.handle('r', { action: 'stop' }), { stopped: true });
  for (const step of ['StopFunc', 'StopActionGroup', 'manual.stopAll', 'UnloadFunc']) assert.ok(calls.includes(step));
  const failing = setup({ program: async action => { if (action === 'pauseGamepad') throw new AppError('PROGRAM_CONTROL_FAILED', 'ssh failed', 502); } });
  await assert.rejects(failing.service.handle('r', { action: 'stop' }), /gamepad service/);
});

test('a second Stop joins the first instead of failing; Start waits its turn', async () => {
  const gate = deferred();
  const { service, calls } = setup({ stopAll: () => gate.promise });
  const first = service.handle('r', { action: 'stop' });
  await new Promise(setImmediate);
  const second = service.handle('r', { action: 'stop' });
  await assert.rejects(service.handle('r', { action: 'start', mode: 2, method: 'pc' }), { code: 'ROBOT_BUSY' });
  await assert.rejects(service.handle('r', { action: 'reset' }), { code: 'ROBOT_BUSY' });
  gate.resolve();
  assert.deepEqual(await first, { stopped: true });
  assert.deepEqual(await second, { stopped: true });
  assert.equal(calls.filter(c => c === 'StopFunc').length, 1);
});

test('reset stops tasks, requests stand_slow and preserves AUTO stand up', async () => {
  for (const enabled of [true, false]) {
    const { service, calls, setAuto, getAuto } = setup({ send: async method => {
      // Simulate the robot program flipping the setting while stopping.
      if (method === 'UnloadFunc') setAuto(!enabled);
    } });
    setAuto(enabled);
    const result = await service.handle('r', { action: 'reset' });
    assert.deepEqual(result, { reset: true, standingRequested: true, autoStandUp: enabled });
    assert.equal(getAuto(), enabled);
    assert.ok(calls.indexOf('UnloadFunc') < calls.indexOf('RunActionFrom:stand_slow'));
    assert.ok(!calls.some(c => c.startsWith('ssh:restart')));
  }
});

test('reset still stands the robot when AUTO stand up cannot be read', async () => {
  const { service, calls } = setup({ send: async method => { if (method === 'GetAutoStandUpStatus') throw new Error('offline'); } });
  assert.deepEqual(await service.handle('r', { action: 'reset' }), { reset: true, standingRequested: true, autoStandUp: null });
  assert.ok(calls.includes('RunActionFrom:stand_slow'));
  assert.ok(!calls.includes('SetAutoStandUp'), 'an unknown setting is never overwritten');
});

test('restart restarts the program even when a hung program cannot confirm stop', async () => {
  const { service, calls } = setup({ send: async () => { throw new Error('robot program not answering'); } });
  assert.deepEqual(await service.handle('r', { action: 'restart' }), { restarting: true });
  assert.equal(calls.at(-1), 'ssh:restart');
});

test('reboot stops every task first, then reboots the Pi over SSH, even if the program is hung', async () => {
  const { service, calls } = setup();
  assert.deepEqual(await service.handle('r', { action: 'reboot' }), { rebooting: true });
  assert.ok(calls.indexOf('manual.stopAll') < calls.indexOf('ssh:reboot'), 'movement stops before the reboot');
  assert.equal(calls.at(-1), 'ssh:reboot');
  const hung = setup({ send: async () => { throw new Error('robot program not answering'); } });
  assert.deepEqual(await hung.service.handle('r', { action: 'reboot' }), { rebooting: true });
  assert.equal(hung.calls.at(-1), 'ssh:reboot');
});

test('the reboot command is fixed and scheduled so SSH can answer first', async () => {
  const executed = [];
  const repository = { requireRobot: () => ({ ip: '192.168.0.205' }) };
  const config = { sshKeyPath: 'C:/key', sshUser: 'pi', sshRobotAddress: '192.168.0.205' };
  const service = createRobotProgramService({ config, repository, execute: (file, args, options, done) => { executed.push(args.at(-1)); done(null, ''); } });
  assert.deepEqual(await service.run('r', 'reboot'), { accepted: true, action: 'reboot' });
  assert.match(executed[0], /systemd-run --on-active=2 systemctl reboot/);
});

test('program service uses fixed commands and never reboots the Raspberry Pi', async () => {
  const executed = [];
  const repository = { requireRobot: () => ({ ip: '192.168.0.205' }) };
  const config = { sshKeyPath: 'C:/key', sshUser: 'pi', sshRobotAddress: '192.168.0.205' };
  const service = createRobotProgramService({ config, repository, execute: (file, args, options, done) => {
    executed.push(args.at(-1)); done(null, '{"program":"active","gamepadService":"inactive","gamepadConnected":false,"gamepadName":null}');
  } });
  await service.run('r', 'restart');
  assert.match(executed[0], /systemctl restart tonypi\.service/);
  assert.doesNotMatch(executed[0], /reboot|shutdown|poweroff|systemctl\s+(?:reboot|poweroff)/);
  assert.equal((await service.run('r', 'status')).program, 'active');
  await assert.rejects(service.run('r', 'rm -rf /'), { code: 'INVALID_PARAMS' });
  const otherRobot = createRobotProgramService({ config, repository: { requireRobot: () => ({ ip: '192.168.0.99' }) }, execute: () => assert.fail('must not run ssh') });
  await assert.rejects(otherRobot.run('r', 'restart'), { code: 'PROGRAM_CONTROL_UNAVAILABLE' });
});

test('mode switch and Gamepad wait for PC movement to report active:false before unloading', async () => {
  const { createManualMovementService } = require('../src/services/manualMovementService.cjs');
  const calls = [];
  let pcActive = true, finishPolls = 3;
  const commandService = { async sendCommand(id, method, params) {
    calls.push(method);
    if (method === 'GetPCMovementStatus') {
      if (!pcActive) return { active: false, error: null };
      if (calls.includes('StopPCMovement') && --finishPolls <= 0) pcActive = false;
      return { active: pcActive, phase: pcActive ? 'standing' : 'idle', error: null };
    }
    // Like the Pi: body/mode writes are rejected while PC movement owns the body.
    if (pcActive && ['UnloadFunc', 'LoadFunc', 'StartFunc'].includes(method)) throw new AppError('ROBOT_REJECTED', 'Robot rejected', 422, { reason: 'PC movement is active; stop and wait for idle' });
    return [];
  } };
  const manualMovement = createManualMovementService({ commandService, wait: () => new Promise(setImmediate) });
  const programService = { async run(id, action) { calls.push('ssh:' + action); return action === 'status' ? { gamepadConnected: true } : { accepted: true }; } };
  const service = createControlService({ commandService, manualMovement, programService });
  assert.deepEqual(await service.handle('r', { action: 'start', mode: 1, method: 'gamepad' }), { started: true, mode: 1, method: 'gamepad' });
  assert.ok(calls.indexOf('StopPCMovement') < calls.indexOf('UnloadFunc'));
  assert.ok(calls.lastIndexOf('GetPCMovementStatus') < calls.indexOf('UnloadFunc'), 'unload only after active:false');
  assert.equal(calls.at(-1), 'StartJoystickMode');
});

test('Gamepad control pauses joint reads (same servo bus as the gait) until it is stopped', async () => {
  const { createManualMovementService } = require('../src/services/manualMovementService.cjs');
  const movement = createManualMovementService({ commandService: { async sendCommand(id, method) { return method === 'GetPCMovementStatus' ? { active: false } : []; } } });
  const programService = { async run(id, action) { return action === 'status' ? { gamepadConnected: true } : { accepted: true }; } };
  const service = createControlService({ commandService: { async sendCommand() { return []; } }, manualMovement: movement, programService });
  assert.doesNotThrow(() => movement.checkBusRead('r', 'GetBusServosPulse'));
  await service.handle('r', { action: 'start', mode: 1, method: 'gamepad' });
  assert.throws(() => movement.checkBusRead('r', 'GetBusServosPulse'), { code: 'MOTION_ACTIVE' });
  assert.doesNotThrow(() => movement.checkBusRead('r', 'GetIMUData'), 'only joint reads are paused');
  await service.handle('r', { action: 'stop' });
  assert.doesNotThrow(() => movement.checkBusRead('r', 'GetBusServosPulse'));
  // Manual PC never marks the gamepad.
  await service.handle('r', { action: 'start', mode: 1, method: 'pc' });
  assert.doesNotThrow(() => movement.checkBusRead('r', 'GetBusServosPulse'));
});

test('a gamepad stop that fails keeps joint reads paused', async () => {
  const { createManualMovementService } = require('../src/services/manualMovementService.cjs');
  const movement = createManualMovementService({ commandService: { async sendCommand(id, method) { return method === 'GetPCMovementStatus' ? { active: false } : []; } } });
  let failPause = false;
  const programService = { async run(id, action) {
    if (action === 'pauseGamepad' && failPause) throw new AppError('SSH_FAILED', 'ssh failed', 502);
    return action === 'status' ? { gamepadConnected: true } : { accepted: true };
  } };
  const service = createControlService({ commandService: { async sendCommand() { return []; } }, manualMovement: movement, programService });
  await service.handle('r', { action: 'start', mode: 1, method: 'gamepad' });
  failPause = true;
  await assert.rejects(service.handle('r', { action: 'stop' }), { code: 'STOP_UNCONFIRMED' });
  assert.throws(() => movement.checkBusRead('r', 'GetBusServosPulse'), { code: 'MOTION_ACTIVE' });
});

test('Mode 7 AprilTag: start is LoadFunc(7) + StartFunc only, and Stop Task (reset) ends with stand_slow', async () => {
  const params = [];
  const { service, calls } = setup({ send: async (method, args) => { params.push([method, args]); } });
  assert.deepEqual(await service.handle('r', { action: 'start', mode: 7, method: 'pc' }), { started: true, mode: 7, method: null });
  assert.deepEqual(calls, ['ssh:pauseGamepad', 'StopJoystickMode', 'StopFunc', 'StopActionGroup', 'manual.stopAll', 'UnloadFunc', 'LoadFunc', 'StartFunc']);
  assert.deepEqual(params.find(([m]) => m === 'LoadFunc')[1], [7]);
  // No AprilTag-specific, LAB, target or recovery-approval RPC exists in the gateway contract.
  for (const forbidden of ['SetPoint', 'SetThreshold', 'SetLABValue', 'ApproveRecovery', 'DeclineRecovery', 'SetAutoStandUp', 'RunActionFrom:bow', 'RunActionFrom:stepping', 'RunActionFrom:twist'])
    assert.ok(!calls.includes(forbidden), forbidden);
  calls.length = 0;
  await service.handle('r', { action: 'reset' });
  assert.ok(calls.includes('StopFunc') && calls.includes('UnloadFunc'));
  assert.ok(calls.indexOf('UnloadFunc') < calls.indexOf('RunActionFrom:stand_slow'));
  assert.ok(!calls.includes('LoadFunc') && !calls.includes('StartFunc'));
});


test('Mode 8 Transport: start is LoadFunc(8) + StartFunc only, and Stop Task (reset) ends with stand_slow', async () => {
  const params = [];
  const { service, calls } = setup({ send: async (method, args) => { params.push([method, args]); } });
  assert.deepEqual(await service.handle('r', { action: 'start', mode: 8, method: 'pc' }), { started: true, mode: 8, method: null });
  assert.deepEqual(calls, ['ssh:pauseGamepad', 'StopJoystickMode', 'StopFunc', 'StopActionGroup', 'manual.stopAll', 'UnloadFunc', 'LoadFunc', 'StartFunc']);
  assert.deepEqual(params.find(([m]) => m === 'LoadFunc')[1], [8]);
  // No colour, tag, LAB, target or recovery RPC exists for Mode 8 in the gateway contract.
  for (const forbidden of ['SetPoint', 'SetThreshold', 'GetRGBValue', 'SetLABValue', 'SaveLABValue', 'ApproveRecovery', 'DeclineRecovery', 'GetRecoveryStatus', 'SetAutoStandUp'])
    assert.ok(!calls.includes(forbidden), forbidden);
  assert.ok(!calls.some(call => call.startsWith('RunActionFrom:')), 'the gateway runs no action group on start');
  calls.length = 0;
  await service.handle('r', { action: 'reset' });
  assert.ok(calls.includes('StopFunc') && calls.includes('UnloadFunc'));
  assert.ok(calls.indexOf('UnloadFunc') < calls.indexOf('RunActionFrom:stand_slow'));
  assert.ok(!calls.includes('LoadFunc') && !calls.includes('StartFunc'));
  // Mode switching uses plain stop: no stand_slow.
  calls.length = 0;
  await service.handle('r', { action: 'stop' });
  assert.ok(calls.includes('StopFunc') && !calls.some(call => call.startsWith('RunActionFrom:')));
});
