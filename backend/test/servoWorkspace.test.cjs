const test = require('node:test');
const assert = require('node:assert/strict');
const commands = require('../src/domain/commands/index.cjs');
const { validateCommand } = require('../src/domain/validateCommand.cjs');
const { createApplication } = require('../src/app.cjs');
const { loadConfig } = require('../src/config.cjs');
const { robot, hardware } = require('./fixtures.cjs');

const token = 'servo-workspace-test-token-32-characters-min';
const auth = { Authorization: `Bearer ${token}` };
let keySeq = 0;
const key = () => `servo-workspace-key-${String(++keySeq).padStart(6, '0')}`;

const OK = {
  SetServoPulses: params => [true, { accepted: params[0], sent_ids: params[0].map(change => change.id), duration_ms: params[1] }, 'SetServoPulses'],
  ReleaseServoTorque: params => [true, { sent_ids: params[0], acknowledged: false, note: 'The controller does not report torque state' }, 'ReleaseServoTorque'],
  ResetServoPose: () => [true, { body: { action: 'stand_slow', accepted: true }, head: { targets: { servo1: 933, servo2: 1457 }, duration_ms: 1000 } }, 'ResetServoPose'],
  MoveToAssemblyPose: params => [true, { body_targets: [{ id: 1, pulse: 500 }], head_targets: [{ id: 1, pulse_us: 1500 }, { id: 2, pulse_us: 1500 }], duration_ms: params[0] }, 'MoveToAssemblyPose']
};

async function start(t, reply = {}) {
  const calls = [];
  const app = createApplication({
    config: loadConfig({ PORT: '0', SCAN_INTERVAL_MS: '0', V2_ENABLED: 'true', V2_API_TOKEN: token, V2_DB_PATH: ':memory:' }),
    discover: async () => [robot],
    callRobot: async (_ip, method, params) => {
      if (method === 'GetHardwareConfig') return hardware;
      calls.push([method, params]);
      if (reply[method]) return reply[method](params);
      if (OK[method]) return OK[method](params);
      return [true, {}, method];
    }
  });
  const address = await app.start();
  t.after(() => app.close());
  const base = `http://127.0.0.1:${address.port}`;
  await fetch(base + '/api/discover', { method: 'POST' });
  return { base, calls };
}

function send(base, resource, method, body, headers = {}) {
  return fetch(`${base}/api/v2/robots/${robot.id}/servos/${resource}`, {
    method, headers: { ...auth, 'Content-Type': 'application/json', 'Idempotency-Key': key(), ...headers }, body: JSON.stringify(body)
  });
}

async function finished(base, response) {
  assert.equal(response.status, 202);
  const url = base + response.headers.get('location');
  for (let attempt = 0; attempt < 60; attempt++) {
    const command = (await (await fetch(url, { headers: auth })).json()).data;
    if (!['accepted', 'running'].includes(command.state)) return command;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.fail('command did not finish');
}

test('servo workspace methods are allowlisted, route-only writes with exact validation', () => {
  for (const method of ['GetServoWorkspaceStatus', 'SetServoPulses', 'ReleaseServoTorque', 'ResetServoPose', 'MoveToAssemblyPose']) {
    assert.equal(commands[method].routeOnly, 'servo-workspace', method);
  }
  assert.equal(commands.GetServoWorkspaceStatus.readOnly, true);
  for (const method of ['SetServoPulses', 'ReleaseServoTorque', 'ResetServoPose', 'MoveToAssemblyPose']) assert.equal(commands[method].readOnly, false);

  assert.deepEqual(validateCommand('GetServoWorkspaceStatus', []).params, []);
  assert.deepEqual(validateCommand('GetServoWorkspaceStatus', [[1, 2]], hardware).params, [[1, 2]]);
  assert.deepEqual(validateCommand('SetServoPulses', [[{ id: 1, pulse: 450 }]]).params, [[{ id: 1, pulse: 450 }], 500]);
  assert.deepEqual(validateCommand('MoveToAssemblyPose', []).params, [1500]);
  assert.doesNotThrow(() => validateCommand('SetServoPulses', [[{ id: 2, pulse: 0 }, { id: 16, pulse: 1000 }], 20], hardware));
  const bad = [
    [[], 500], [[{ id: 1 }], 500], [[{ id: 1, pulse: 450, extra: 1 }], 500], [[{ id: 1, pulse: 1001 }], 500],
    [[{ id: 2, pulse: -1 }], 500], [[{ id: 1, pulse: 450.5 }], 500], [[{ id: 1, pulse: 450 }, { id: 1, pulse: 460 }], 500],
    [[{ id: 0, pulse: 450 }], 500], [[{ id: 2, pulse: 450 }], 19], [[{ id: 2, pulse: 450 }], 30001], ['1:450', 500]
  ];
  for (const params of bad) assert.throws(() => validateCommand('SetServoPulses', params, hardware), { code: 'INVALID_PARAMS' }, JSON.stringify(params));
  // IDs above servo_count (16) and configured limits (servo 1: 150..850) are refused.
  assert.throws(() => validateCommand('SetServoPulses', [[{ id: 17, pulse: 500 }], 500], hardware), { code: 'INVALID_PARAMS' });
  assert.throws(() => validateCommand('SetServoPulses', [[{ id: 1, pulse: 900 }], 500], hardware), { code: 'INVALID_PARAMS' });
  for (const params of [[[]], [[1, 1]], [[17]], [[0]], ['1']]) {
    assert.throws(() => validateCommand('ReleaseServoTorque', params, hardware), { code: 'INVALID_PARAMS' }, JSON.stringify(params));
  }
  for (const params of [[99], [5001], [1500.5], ['1500']]) {
    assert.throws(() => validateCommand('MoveToAssemblyPose', params), { code: 'INVALID_PARAMS' }, JSON.stringify(params));
  }
  assert.throws(() => validateCommand('ResetServoPose', [1]), { code: 'INVALID_PARAMS' });
});

test('the generic V1 command route refuses servo workspace writes', async t => {
  const { base, calls } = await start(t);
  const response = await fetch(`${base}/api/robots/${robot.id}/commands`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ method: 'MoveToAssemblyPose', params: [1500] })
  });
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error.code, 'USE_DEDICATED_ROUTE');
  assert.equal(calls.length, 0);
});

test('PUT /servos/positions sends exactly one SetServoPulses RPC and records per-ID results', async t => {
  const { base, calls } = await start(t);
  const command = await finished(base, await send(base, 'positions', 'PUT', { duration_ms: 1000, positions: { 3: 550, 2: 450 } }));
  assert.equal(command.kind, 'servo_positions');
  assert.equal(command.state, 'succeeded');
  assert.deepEqual(command.result, { accepted: [{ id: 2, pulse: 450 }, { id: 3, pulse: 550 }], sent_ids: [2, 3], duration_ms: 1000 });
  assert.deepEqual(calls, [['SetServoPulses', [[{ id: 2, pulse: 450 }, { id: 3, pulse: 550 }], 1000]]]);
});

test('torque release and both poses require explicit confirmation and reach the Pi once', async t => {
  const { base, calls } = await start(t);
  const torque = await finished(base, await send(base, 'torque', 'PUT', { ids: [5, 4], enabled: false, physical_support_confirmed: true }));
  assert.equal(torque.state, 'succeeded');
  assert.deepEqual(torque.result, { sent_ids: [4, 5], acknowledged: false, note: 'The controller does not report torque state' });

  const initial = await finished(base, await send(base, 'pose-moves', 'POST', { pose: 'initial', physical_support_confirmed: true }));
  assert.equal(initial.kind, 'servo_pose_initial');
  assert.deepEqual(initial.result.head.targets, { servo1: 933, servo2: 1457 });

  const assembly = await finished(base, await send(base, 'pose-moves', 'POST', { pose: 'assembly', physical_support_confirmed: true, duration_ms: 2000 }));
  assert.equal(assembly.kind, 'servo_pose_assembly');
  assert.equal(assembly.result.duration_ms, 2000);
  assert.deepEqual(calls, [['ReleaseServoTorque', [[4, 5]]], ['ResetServoPose', []], ['MoveToAssemblyPose', [2000]]]);
});

test('unsafe or malformed workspace requests are refused before a command or robot request', async t => {
  const { base, calls } = await start(t);
  const cases = [
    ['positions', 'PUT', {}],
    ['positions', 'PUT', { duration_ms: 1000 }],
    ['positions', 'PUT', { duration_ms: 19, positions: { 1: 500 } }],
    ['positions', 'PUT', { duration_ms: 1000, positions: {} }],
    ['positions', 'PUT', { duration_ms: 1000, positions: { 0: 500 } }],
    ['positions', 'PUT', { duration_ms: 1000, positions: { 1: 1001 } }],
    ['positions', 'PUT', { duration_ms: 1000, positions: { 1: 500 }, extra: true }],
    ['torque', 'PUT', { ids: [1], enabled: false }],
    ['torque', 'PUT', { ids: [1], enabled: false, physical_support_confirmed: false }],
    ['torque', 'PUT', { ids: [1, 1], enabled: false, physical_support_confirmed: true }],
    ['torque', 'PUT', { ids: [], enabled: false, physical_support_confirmed: true }],
    ['pose-moves', 'POST', { pose: 'assembly' }],
    ['pose-moves', 'POST', { pose: 'assembly', physical_support_confirmed: 'yes' }],
    ['pose-moves', 'POST', { pose: 'assembly', physical_support_confirmed: true, duration_ms: 99 }],
    ['pose-moves', 'POST', { pose: 'initial', physical_support_confirmed: true, duration_ms: 1000 }],
    ['pose-moves', 'POST', { pose: 'dance', physical_support_confirmed: true }]
  ];
  for (const [resource, method, body] of cases) {
    const response = await send(base, resource, method, body);
    assert.equal(response.status, 400, `${resource} ${JSON.stringify(body)}`);
    assert.equal((await response.json()).outcome, 'not_executed');
  }
  const enable = await send(base, 'torque', 'PUT', { ids: [1], enabled: true, physical_support_confirmed: true });
  assert.equal(enable.status, 501);
  const noKey = await send(base, 'positions', 'PUT', { duration_ms: 500, positions: { 1: 500 } }, { 'Idempotency-Key': 'short' });
  assert.equal(noKey.status, 400);
  const wrong = await fetch(`${base}/api/v2/robots/${robot.id}/servos/pose-moves`, { headers: auth });
  assert.equal(wrong.status, 405);
  assert.equal(wrong.headers.get('allow'), 'POST');
  // servo_count (16) is checked against the robot inside the command: nothing is sent.
  const tooHigh = await finished(base, await send(base, 'positions', 'PUT', { duration_ms: 500, positions: { 17: 500 } }));
  assert.equal(tooHigh.state, 'failed');
  assert.equal(calls.length, 0);
});

test('a Pi refusal keeps its human-readable reason and is never marked executed', async t => {
  const { base, calls } = await start(t, {
    SetServoPulses: () => [false, { error: 'Mode 1 is running; stop it before moving servos directly' }, 'SetServoPulses']
  });
  const command = await finished(base, await send(base, 'positions', 'PUT', { duration_ms: 500, positions: { 2: 500 } }));
  assert.notEqual(command.state, 'succeeded');
  assert.notEqual(command.outcome, 'executed');
  assert.equal(command.problem.title, 'Mode 1 is running; stop it before moving servos directly');
  assert.equal(calls.length, 1, 'never retried');
});

test('an unreadable success reply is outcome unknown', async t => {
  const { base } = await start(t, { ReleaseServoTorque: () => [true, { sent: 'yes' }, 'ReleaseServoTorque'] });
  const command = await finished(base, await send(base, 'torque', 'PUT', { ids: [2], enabled: false, physical_support_confirmed: true }));
  assert.equal(command.state, 'outcome_unknown');
});
