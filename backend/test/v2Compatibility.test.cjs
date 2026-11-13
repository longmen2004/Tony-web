const test = require('node:test');
const assert = require('node:assert/strict');
const { createApplication } = require('../src/app.cjs');
const { loadConfig } = require('../src/config.cjs');
const { robot, hardware } = require('./fixtures.cjs');

const token = 'phase-one-test-token-32-characters-minimum';

async function start(t, enabled = true, overrides = {}) {
  const calls = [];
  const app = createApplication({
    config: loadConfig({
      PORT: '0', SCAN_INTERVAL_MS: '0',
      V2_ENABLED: enabled ? 'true' : 'false',
      V2_API_TOKEN: enabled ? token : '',
      V2_DB_PATH: overrides.dbPath || ':memory:'
    }),
    discover: async () => overrides.robots || [robot],
    ...(overrides.controlService ? { controlService: overrides.controlService } : {}),
    callRobot: overrides.callRobot || (async (_ip, method) => {
      calls.push(method);
      if (method === 'GetHardwareConfig') return hardware;
      return [true, {}, method];
    })
  });
  const address = await app.start();
  if (!overrides.manualClose) t.after(() => app.close());
  return { app, calls, base: `http://127.0.0.1:${address.port}` };
}

const auth = { Authorization: `Bearer ${token}` };

test('V2 is dark by default and leaves every V1 route unchanged', async t => {
  const { base } = await start(t, false);
  assert.equal((await fetch(base + '/api/v2/robots')).status, 404);
  assert.equal((await fetch(base + '/api/health')).status, 200);
});

test('V2 requires a bearer token and returns RFC 9457 problems', async t => {
  const { base } = await start(t);
  for (const headers of [{}, { Authorization: 'Bearer wrong' }]) {
    const response = await fetch(base + '/api/v2/robots', { headers });
    assert.equal(response.status, 401);
    assert.match(response.headers.get('content-type'), /application\/problem\+json/);
    assert.match(response.headers.get('www-authenticate'), /^Bearer/);
    const problem = await response.json();
    assert.equal(problem.type, 'urn:rcsa:problem:authentication_required');
    assert.equal(problem.outcome, 'not_executed');
  }
});

test('read-only V2 compatibility resources expose observed truth without guessing mode state', async t => {
  const { base, calls } = await start(t);
  await fetch(base + '/api/discover', { method: 'POST' });

  const robots = await (await fetch(base + '/api/v2/robots', { headers: auth })).json();
  assert.equal(robots.data[0].id, robot.id);
  assert.equal(robots.data[0].status, 'online');

  const stateResponse = await fetch(base + `/api/v2/robots/${robot.id}/state`, { headers: auth });
  assert.equal(stateResponse.status, 200);
  const state = (await stateResponse.json()).data;
  assert.equal(state.source, 'v1_compatibility');
  assert.equal(state.mode.loaded_mode_id, null);
  assert.equal(state.mode.running, null);
  assert.equal(state.mode.phase, 'unknown');
  assert.ok(!calls.includes('GetRunningFunc'));

  const capabilities = (await (await fetch(base + `/api/v2/robots/${robot.id}/capabilities`, { headers: auth })).json()).data;
  assert.equal(capabilities.servo_count, 16);
  assert.equal(capabilities.modes.length, 18);
  assert.deepEqual(capabilities.modes.filter(mode => mode.recovery_supported).map(mode => mode.id), [1, 2, 3, 4]);
  assert.equal(capabilities.modes[7].web_ui, true);
  assert.equal(capabilities.modes[8].web_ui, false);
  assert.deepEqual(calls, ['GetHardwareConfig']);
});

test('V2 validation and method failures are problem documents', async t => {
  const { base } = await start(t);
  await fetch(base + '/api/discover', { method: 'POST' });
  const badId = await fetch(base + '/api/v2/robots/%20/state', { headers: auth });
  assert.equal(badId.status, 400);
  assert.equal((await badId.json()).code, 'invalid_request');
  const wrongMethod = await fetch(base + '/api/v2/robots', { method: 'POST', headers: auth });
  assert.equal(wrongMethod.status, 405);
  assert.equal((await wrongMethod.json()).code, 'invalid_request');
});

test('V2 servo status reads reuse the safe batched service and return the contracted envelope', async t => {
  const robotCalls = [];
  const { base } = await start(t, true, {
    callRobot: async (_ip, method, params) => {
      robotCalls.push([method, params]);
      if (method !== 'GetBusServosStatus') return [true, {}, method];
      return [true, {
        servos: [
          { id: 1, responding: true, position_ticks: 501, sampled_at: 100 },
          { id: 2, responding: false, error: 'timeout waiting for reply', sampled_at: 101 }
        ]
      }, method];
    }
  });
  await fetch(base + '/api/discover', { method: 'POST' });
  const response = await fetch(base + `/api/v2/robots/${robot.id}/servos/status-reads`, {
    method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ ids: [1, 2] })
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { data: [
    { id: 1, responding: true, position_ticks: 501, error: null },
    { id: 2, responding: false, error: 'timeout waiting for reply' }
  ] });
  assert.deepEqual(robotCalls, [['GetBusServosStatus', [[1, 2]]]]);
});

test('V2 servo status validation refuses unsafe IDs and wrong methods before the robot', async t => {
  let robotCalls = 0;
  const { base } = await start(t, true, {
    callRobot: async () => { robotCalls++; return [true, {}, 'unexpected']; }
  });
  await fetch(base + '/api/discover', { method: 'POST' });
  const url = base + `/api/v2/robots/${robot.id}/servos/status-reads`;
  const headers = { ...auth, 'Content-Type': 'application/json' };
  for (const body of [{}, { ids: [] }, { ids: [0] }, { ids: [254] }, { ids: [1, 1] }, { ids: [1], extra: true }]) {
    const response = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body) });
    assert.equal(response.status, 400, JSON.stringify(body));
    assert.equal((await response.json()).outcome, 'not_executed');
  }
  const wrongMethod = await fetch(url, { headers: auth });
  assert.equal(wrongMethod.status, 405);
  assert.equal(wrongMethod.headers.get('allow'), 'POST');
  assert.equal(robotCalls, 0);
});

test('V2 servo ID change is admitted once and preserves the existing USB single-servo interlocks', async t => {
  const calls = [];
  const { base } = await start(t, true, {
    callRobot: async (_ip, method, params) => {
      calls.push([method, params]);
      if (method === 'GetBoardCommunication') return [true, {
        active: { channel: 'usb', transport: 'usb_hid', port: '/dev/hiwonder-bus' },
        configured: { channel: 'usb' }, restart_required: false
      }, method];
      if (method === 'SetBusServoID') return [true, { verified: true, observed_id: params[1] }, method];
      return [true, {}, method];
    }
  });
  await fetch(base + '/api/discover', { method: 'POST' });
  const url = base + `/api/v2/robots/${robot.id}/servos/id-changes`;
  const headers = { ...auth, 'Content-Type': 'application/json', 'Idempotency-Key': 'servo-id-change-key-0001' };
  const body = JSON.stringify({ current_id: 17, new_id: 18, isolated_single_servo_confirmed: true });
  const first = await fetch(url, { method: 'POST', headers, body });
  const replay = await fetch(url, { method: 'POST', headers, body });
  assert.equal(first.status, 202);
  assert.equal(replay.status, 202);
  assert.equal(replay.headers.get('idempotency-replayed'), 'true');
  assert.equal((await first.clone().json()).data.id, (await replay.json()).data.id);
  const command = await waitForCommand(base + first.headers.get('location'), auth);
  assert.equal(command.state, 'succeeded');
  assert.equal(command.outcome, 'executed');
  assert.deepEqual(calls, [
    ['GetBoardCommunication', []],
    ['SetBusServoID', [17, 18, true]]
  ]);
});

test('V2 servo ID change rejects unsafe input before a command or robot request', async t => {
  let calls = 0;
  const { base } = await start(t, true, { callRobot: async () => { calls++; return [true, {}, 'unexpected']; } });
  await fetch(base + '/api/discover', { method: 'POST' });
  const url = base + `/api/v2/robots/${robot.id}/servos/id-changes`;
  const headers = { ...auth, 'Content-Type': 'application/json' };
  const invalid = [
    {},
    { current_id: 17, new_id: 18 },
    { current_id: 17, new_id: 18, isolated_single_servo_confirmed: false },
    { current_id: 17, new_id: 17, isolated_single_servo_confirmed: true },
    { current_id: -1, new_id: 18, isolated_single_servo_confirmed: true },
    { current_id: 17, new_id: 254, isolated_single_servo_confirmed: true },
    { current_id: 17, new_id: 18, isolated_single_servo_confirmed: true, extra: true }
  ];
  for (const value of invalid) {
    const response = await fetch(url, { method: 'POST', headers, body: JSON.stringify(value) });
    assert.equal(response.status, 400, JSON.stringify(value));
    assert.equal((await response.json()).outcome, 'not_executed');
  }
  const badKey = await fetch(url, {
    method: 'POST', headers: { ...headers, 'Idempotency-Key': 'short' },
    body: JSON.stringify({ current_id: 17, new_id: 18, isolated_single_servo_confirmed: true })
  });
  assert.equal(badKey.status, 400);
  const wrongMethod = await fetch(url, { headers: auth });
  assert.equal(wrongMethod.status, 405);
  assert.equal(wrongMethod.headers.get('allow'), 'POST');
  assert.equal(calls, 0);
});

test('V2 board channel reads and conditionally saves through the existing Pi RPC', async t => {
  const calls = [];
  let configured = 'usb';
  const board = () => ({
    active: { channel: 'usb', transport: 'usb_hid', port: '/dev/hiwonder-bus' },
    configured: { channel: configured, transport: configured === 'usb' ? 'usb_hid' : 'uart' },
    restart_required: configured !== 'usb'
  });
  const { base } = await start(t, true, {
    callRobot: async (_ip, method, params) => {
      calls.push([method, params]);
      if (method === 'GetBoardCommunication') return [true, board(), method];
      if (method === 'SetBoardCommunication') { configured = params[0]; return [true, board(), method]; }
      return [true, {}, method];
    }
  });
  await fetch(base + '/api/discover', { method: 'POST' });
  const url = base + `/api/v2/robots/${robot.id}/hardware/board-channel`;
  const read = await fetch(url, { headers: auth });
  assert.equal(read.status, 200);
  assert.deepEqual(await read.json(), { data: { saved: 'usb', active: 'usb', restart_required: false } });
  const etag = read.headers.get('etag');
  assert.match(etag, /^"board-[A-Za-z0-9_-]+"$/);

  const saved = await fetch(url, {
    method: 'PUT', headers: { ...auth, 'Content-Type': 'application/json', 'If-Match': etag },
    body: JSON.stringify({ channel: 'uart' })
  });
  assert.equal(saved.status, 200);
  assert.deepEqual(await saved.json(), { data: { saved: 'uart', active: 'usb', restart_required: true } });
  assert.notEqual(saved.headers.get('etag'), etag);
  assert.deepEqual(calls, [
    ['GetBoardCommunication', []],
    ['GetBoardCommunication', []],
    ['SetBoardCommunication', ['gpio']]
  ]);
});

test('V2 board channel requires a current ETag and validates before writing', async t => {
  const calls = [];
  const value = { active: { channel: 'gpio' }, configured: { channel: 'gpio' }, restart_required: false };
  const { base } = await start(t, true, {
    callRobot: async (_ip, method, params) => { calls.push([method, params]); return [true, value, method]; }
  });
  await fetch(base + '/api/discover', { method: 'POST' });
  const url = base + `/api/v2/robots/${robot.id}/hardware/board-channel`;
  const headers = { ...auth, 'Content-Type': 'application/json' };
  for (const [body, ifMatch, status, code] of [
    [{ channel: 'gpio' }, '"x"', 400, 'invalid_request'],
    [{ channel: 'usb', extra: true }, '"x"', 400, 'invalid_request'],
    [{ channel: 'usb' }, undefined, 400, 'invalid_request']
  ]) {
    const response = await fetch(url, { method: 'PUT', headers: { ...headers, ...(ifMatch ? { 'If-Match': ifMatch } : {}) }, body: JSON.stringify(body) });
    assert.equal(response.status, status);
    assert.equal((await response.json()).code, code);
  }
  assert.equal(calls.length, 0, 'invalid bodies and a missing precondition never reach the robot');

  const stale = await fetch(url, { method: 'PUT', headers: { ...headers, 'If-Match': '"stale"' }, body: JSON.stringify({ channel: 'usb' }) });
  assert.equal(stale.status, 412);
  assert.equal((await stale.json()).code, 'precondition_failed');
  assert.deepEqual(calls, [['GetBoardCommunication', []]], 'a stale ETag reads but never writes');
});

// ---------- Camera config (Phase 4 step 5) ----------
// A small fake Pi camera: saved config, live status, and a scriptable SetCameraConfig.
function fakeCamera({ status = {}, onSet } = {}) {
  const calls = [];
  const robotState = {
    saved: { backend: 'usb', usb_device: 'auto', width: 640, height: 480, fps: 30 },
    status: { preview_active: false, camera_open: false, running_func: 0, active_camera: null, ...status }
  };
  const callRobot = async (_ip, method, params) => {
    calls.push([method, params]);
    if (method === 'GetCameraConfig') return [true, { camera: robotState.saved }, method];
    if (method === 'GetCameraStatus') return [true, robotState.status, method];
    if (method === 'SetCameraConfig') {
      if (onSet) return onSet(params[0], robotState);
      robotState.saved = { ...params[0] };
      return [true, { camera: robotState.saved }, method];
    }
    return [true, {}, method];
  };
  return { calls, robotState, callRobot, sets: () => calls.filter(([method]) => method === 'SetCameraConfig').length };
}
const csi = { backend: 'csi', csi_index: 'auto', width: 1280, height: 720, fps: 15 };

async function cameraSetup(t, options) {
  const camera = fakeCamera(options);
  const { base } = await start(t, true, { callRobot: camera.callRobot });
  await fetch(base + '/api/discover', { method: 'POST' });
  camera.calls.length = 0;
  const url = base + `/api/v2/robots/${robot.id}/camera/config`;
  const read = await fetch(url, { headers: auth });
  const put = (body, etag = read.headers.get('etag')) => fetch(url, {
    method: 'PUT', headers: { ...auth, 'Content-Type': 'application/json', ...(etag ? { 'If-Match': etag } : {}) }, body: JSON.stringify(body)
  });
  return { camera, url, read, put };
}

test('V2 camera config reads saved/applied and saves once with readback', async t => {
  const { camera, read, put } = await cameraSetup(t);
  assert.equal(read.status, 200);
  const etag = read.headers.get('etag');
  assert.match(etag, /^"camera-[A-Za-z0-9_-]+"$/);
  const saved = { backend: 'usb', usb_device: 'auto', width: 640, height: 480, fps: 30 };
  assert.deepEqual(await read.json(), { data: { saved, applied: saved, restart_required: false } });

  const response = await put(csi);
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).data.saved, csi);
  assert.notEqual(response.headers.get('etag'), etag);
  assert.equal(camera.sets(), 1);
  assert.deepEqual(camera.calls.map(([method]) => method).slice(-3), ['SetCameraConfig', 'GetCameraConfig', 'GetCameraStatus'],
    'the save is confirmed by reading the saved config back');
});

test('V2 camera config validates the body and requires a current ETag before writing', async t => {
  const { camera, put } = await cameraSetup(t);
  camera.calls.length = 0;
  for (const body of [
    { backend: 'usb', width: 640, height: 480 },                                  // fps missing
    { backend: 'usb', width: 641, height: 480, fps: 30 },                         // odd width
    { backend: 'hdmi', width: 640, height: 480, fps: 30 },                        // unknown source
    { backend: 'usb', width: 640, height: 480, fps: 30, extra: 1 },               // unknown field
    { backend: 'usb', csi_index: 0, width: 640, height: 480, fps: 30 },           // wrong source field
    { backend: 'usb', width: 640, height: 480, fps: 0 }                           // fps must be > 0
  ]) {
    const response = await put(body);
    assert.equal(response.status, 400, JSON.stringify(body));
    assert.equal((await response.json()).code, 'invalid_request');
  }
  const noEtag = await put(csi, null);
  assert.equal(noEtag.status, 400);
  assert.equal(camera.calls.length, 0, 'invalid bodies and a missing If-Match never reach the robot');

  const stale = await put(csi, '"camera-stale"');
  assert.equal(stale.status, 412);
  assert.equal((await stale.json()).code, 'precondition_failed');
  assert.equal(camera.sets(), 0, 'a stale ETag reads but never writes');
});

test('V2 camera config refuses while a mode runs or the camera is open, without writing', async t => {
  for (const [status, code] of [
    [{ running_func: 3 }, 'mode_not_idle'],
    [{ preview_active: true, camera_open: true }, 'camera_in_use'],
    [{ camera_open: true }, 'camera_in_use']
  ]) {
    const { camera, put } = await cameraSetup(t, { status });
    const response = await put(csi);
    assert.equal(response.status, 409, code);
    const problem = await response.json();
    assert.equal(problem.code, code);
    assert.equal(problem.outcome, 'not_executed');
    assert.equal(camera.sets(), 0, 'Settings never writes while the camera is held');
  }
});

test('V2 camera config: certain refusals, recovered lost answers and unconfirmed saves are never resent', async t => {
  // Certain Pi refusal.
  let setup = await cameraSetup(t, { onSet: () => [false, { error: 'camera is open' }, 'SetCameraConfig'] });
  let response = await setup.put(csi);
  assert.equal(response.status, 422);
  assert.equal((await response.json()).outcome, 'rejected');
  assert.equal(setup.camera.sets(), 1);

  // The Pi reports a camera timeout, but the readback shows the new config: saved.
  setup = await cameraSetup(t, { onSet: (settings, robotState) => { robotState.saved = { ...settings }; return [false, { error: 'camera request timed out' }, 'SetCameraConfig']; } });
  response = await setup.put(csi);
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).data.saved, csi);
  assert.equal(setup.camera.sets(), 1);

  // Timeout and the readback still shows the old config: uncertain, not resent.
  setup = await cameraSetup(t, { onSet: () => [false, { error: 'camera request timed out' }, 'SetCameraConfig'] });
  response = await setup.put(csi);
  assert.equal(response.status, 504);
  const problem = await response.json();
  assert.equal(problem.code, 'outcome_unknown');
  assert.equal(problem.outcome, 'unknown');
  assert.equal(setup.camera.sets(), 1);

  // The Pi said OK but saved something else: unconfirmed, not resent.
  setup = await cameraSetup(t, { onSet: (_settings, robotState) => [true, { camera: robotState.saved }, 'SetCameraConfig'] });
  response = await setup.put(csi);
  assert.equal(response.status, 504);
  assert.equal(setup.camera.sets(), 1);

  // Core dimensions match but the CSI selector does not: still unconfirmed.
  setup = await cameraSetup(t, { onSet: (settings, robotState) => {
    robotState.saved = { ...settings, csi_index: 0 };
    return [true, { camera: robotState.saved }, 'SetCameraConfig'];
  } });
  response = await setup.put(csi);
  assert.equal(response.status, 504);
  assert.equal(setup.camera.sets(), 1);
});

test('V2 camera config allows only GET, HEAD and PUT', async t => {
  const { camera, url } = await cameraSetup(t);
  camera.calls.length = 0;
  const response = await fetch(url, { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify(csi) });
  assert.equal(response.status, 405);
  assert.equal(response.headers.get('allow'), 'GET, HEAD, PUT');
  assert.equal(camera.calls.length, 0);
});

test('V2 actions lists measured UserActions and creates one through the existing Pi validation', async t => {
  const calls = [];
  const frames = [{ duration_ms: 300, servos: { '1': 500 } }, { duration_ms: 700, servos: { '1': 520 } }];
  const { base } = await start(t, true, { callRobot: async (_ip, method, params) => {
    calls.push([method, params]);
    if (method === 'ListUserActions') return [true, { actions: [{ name: 'wave' }] }, method];
    if (method === 'GetUserAction') return [true, { schema_version: 1, name: params[0], frames }, method];
    if (method === 'SaveUserAction') return [true, { saved: true, name: params[0] }, method];
    return [true, {}, method];
  } });
  await fetch(base + '/api/discover', { method: 'POST' });
  const url = base + `/api/v2/robots/${robot.id}/actions`;
  const listed = await fetch(url, { headers: auth });
  assert.equal(listed.status, 200);
  assert.deepEqual(await listed.json(), { data: [{ name: 'wave', library: 'UserActions', frame_count: 2, duration_ms: 1000 }] });
  const created = await fetch(url, { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'test_pose', frames, overwrite: false }) });
  assert.equal(created.status, 201);
  assert.match(created.headers.get('location'), /\/actions\/test_pose$/);
  assert.deepEqual((await created.json()).data, { name: 'test_pose', library: 'UserActions', frame_count: 2, duration_ms: 1000,
    result: { saved: true, name: 'test_pose' } });
  assert.deepEqual(calls, [['ListUserActions', []], ['GetUserAction', ['wave']], ['SaveUserAction', ['test_pose', frames, false]]]);
});

test('V2 action creation rejects unsafe names, frames and fields before the robot', async t => {
  let calls = 0;
  const { base } = await start(t, true, { callRobot: async () => { calls++; return [true, {}, 'unexpected']; } });
  await fetch(base + '/api/discover', { method: 'POST' });
  const url = base + `/api/v2/robots/${robot.id}/actions`;
  const headers = { ...auth, 'Content-Type': 'application/json' };
  for (const body of [{}, { name: '../bad', frames: [] }, { name: 'x', frames: [] },
    { name: 'x', frames: [{ duration_ms: 99, servos: { '1': 500 } }] },
    { name: 'x', frames: [{ duration_ms: 500, servos: { '254': 500 } }] },
    { name: 'x', frames: [{ duration_ms: 500, servos: { '1': 500 } }], overwrite: 'yes' },
    { name: 'x', frames: [{ duration_ms: 500, servos: { '1': 500 } }], extra: true }]) {
    const response = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body) });
    assert.equal(response.status, 400, JSON.stringify(body));
  }
  assert.equal(calls, 0);
});

test('V2 mode session reads authoritative Pi state and starts once with idempotency', async t => {
  let session = { loaded_mode_id: null, running: false, phase: 'idle', last_error: null, revision: 0, updated_at: 100 };
  const controls = [];
  const controlService = { async handle(id, body) {
    controls.push([id, body]);
    session = { loaded_mode_id: body.mode, running: true, phase: 'active', last_error: null, revision: 4, updated_at: 101 };
    return { started: true };
  } };
  const calls = [];
  const { base } = await start(t, true, { controlService, callRobot: async (_ip, method, params) => {
    calls.push([method, params]);
    if (method === 'GetModeSession') return [true, session, method];
    return [true, {}, method];
  } });
  await fetch(base + '/api/discover', { method: 'POST' });
  const url = base + `/api/v2/robots/${robot.id}/mode-session`;
  const read = await fetch(url, { headers: auth });
  assert.equal(read.status, 200);
  assert.deepEqual((await read.json()).data, session);

  const headers = { ...auth, 'Content-Type': 'application/json', 'Idempotency-Key': 'mode-session-start-key-01' };
  const body = JSON.stringify({ mode_id: 1, input_method: 'manual_pc' });
  const first = await fetch(url, { method: 'PUT', headers, body });
  const replay = await fetch(url, { method: 'PUT', headers, body });
  assert.equal(first.status, 202); assert.equal(replay.status, 202);
  assert.equal(replay.headers.get('idempotency-replayed'), 'true');
  const command = await waitForCommand(base + first.headers.get('location'), auth);
  assert.equal(command.state, 'succeeded'); assert.equal(command.outcome, 'executed');
  assert.equal(command.result.phase, 'active');
  assert.deepEqual(controls, [[robot.id, { action: 'start', mode: 1, method: 'pc' }]]);
  assert.deepEqual(calls, [['GetModeSession', []], ['GetModeSession', []]]);
});

test('V2 mode session DELETE stops through the existing control interlocks and confirms idle', async t => {
  let session = { loaded_mode_id: 4, running: true, phase: 'active', last_error: null, revision: 4, updated_at: 100 };
  const controls = [];
  const { base } = await start(t, true, {
    controlService: { async handle(id, body) { controls.push([id, body]); session = { loaded_mode_id: null, running: false, phase: 'idle', last_error: null, revision: 8, updated_at: 102 }; } },
    callRobot: async (_ip, method) => method === 'GetModeSession' ? [true, session, method] : [true, {}, method]
  });
  await fetch(base + '/api/discover', { method: 'POST' });
  const response = await fetch(base + `/api/v2/robots/${robot.id}/mode-session`, { method: 'DELETE', headers: auth });
  assert.equal(response.status, 202);
  const command = await waitForCommand(base + response.headers.get('location'), auth);
  assert.equal(command.state, 'succeeded'); assert.equal(command.result.phase, 'idle');
  assert.deepEqual(controls, [[robot.id, { action: 'stop' }]]);
});

test('V2 mode session validates method, body and required idempotency before control work', async t => {
  let controls = 0, robotCalls = 0;
  const { base } = await start(t, true, {
    controlService: { async handle() { controls++; } },
    callRobot: async () => { robotCalls++; return [true, {}, 'unexpected']; }
  });
  await fetch(base + '/api/discover', { method: 'POST' });
  const url = base + `/api/v2/robots/${robot.id}/mode-session`;
  const headers = { ...auth, 'Content-Type': 'application/json' };
  for (const [body, key] of [
    [{ mode_id: 1, input_method: 'automatic' }, 'mode-session-key-0001'],
    [{ mode_id: 4, input_method: 'gamepad' }, 'mode-session-key-0002'],
    [{ mode_id: 19, input_method: 'automatic' }, 'mode-session-key-0003'],
    [{ mode_id: 4, input_method: 'automatic', extra: true }, 'mode-session-key-0004'],
    [{ mode_id: 4, input_method: 'automatic' }, undefined]
  ]) {
    const response = await fetch(url, { method: 'PUT', headers: { ...headers, ...(key ? { 'Idempotency-Key': key } : {}) }, body: JSON.stringify(body) });
    assert.equal(response.status, 400, JSON.stringify(body));
  }
  const wrong = await fetch(url, { method: 'POST', headers, body: '{}' });
  assert.equal(wrong.status, 405); assert.equal(wrong.headers.get('allow'), 'GET, HEAD, PUT, DELETE');
  assert.equal(controls, 0); assert.equal(robotCalls, 0);
});

async function waitForCommand(url, headers) {
  for (let attempt = 0; attempt < 30; attempt++) {
    const response = await fetch(url, { headers });
    assert.equal(response.status, 200);
    const command = await response.json();
    if (!['accepted', 'running'].includes(command.data.state)) return command.data;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.fail('command did not reach a terminal state');
}

test('V2 recovery maps the Pi recovery state without losing UI reconciliation details', async t => {
  const calls = [];
  const recoveryId = '0123456789abcdef0123456789abcdef';
  const { base } = await start(t, true, {
    callRobot: async (_ip, method, params) => {
      calls.push([method, params]);
      return [true, {
        enabled: true, phase: 'standing_up', recovery_id: recoveryId,
        attempt: 2, max_attempts: 3, recovering: true, awaiting_approval: false,
        controls_held: true, requires_fresh_input: true,
        resume_requires_fresh_target: true, supported_modes: [1, 2, 3, 4],
        last_error: null, last_decision: null
      }, method];
    }
  });
  await fetch(base + '/api/discover', { method: 'POST' });
  const response = await fetch(base + `/api/v2/robots/${robot.id}/recovery`, { headers: auth });
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).data, {
    enabled: true, supported: true, phase: 'standing', recovery_id: recoveryId,
    attempt: 2, max_attempts: 3, recovering: true, awaiting_approval: false,
    controls_held: true, requires_fresh_input: true,
    resume_requires_fresh_target: true, supported_modes: [1, 2, 3, 4],
    last_error: null, last_decision: null, source_phase: 'standing_up'
  });
  assert.deepEqual(calls, [['GetAutoStandUpStatus', []]]);
});

test('V2 recovery decisions execute exactly once and remain reconcilable as commands', async t => {
  const calls = [];
  const ids = ['0123456789abcdef0123456789abcdef', 'fedcba9876543210fedcba9876543210'];
  const { base } = await start(t, true, {
    callRobot: async (_ip, method, params) => {
      calls.push([method, params]);
      return [true, {
        enabled: true, phase: method === 'ApproveRecovery' ? 'resuming' : 'cancelled',
        recovery_id: params[0], attempt: 1, max_attempts: 3,
        recovering: false, awaiting_approval: false, controls_held: false,
        requires_fresh_input: true, resume_requires_fresh_target: false,
        supported_modes: [1, 2, 3, 4],
        last_decision: { recovery_id: params[0], decision: method === 'ApproveRecovery' ? 'approve' : 'decline' }
      }, method];
    }
  });
  await fetch(base + '/api/discover', { method: 'POST' });
  for (const [index, decision] of ['approve', 'decline'].entries()) {
    const response = await fetch(base + `/api/v2/robots/${robot.id}/recovery/${ids[index]}/decisions`, {
      method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ decision })
    });
    assert.equal(response.status, 202);
    const command = await waitForCommand(base + response.headers.get('location'), auth);
    assert.equal(command.state, 'succeeded');
    assert.equal(command.outcome, 'executed');
    assert.equal(command.result.last_decision.decision, decision);
  }
  assert.deepEqual(calls, [
    ['ApproveRecovery', [ids[0]]],
    ['DeclineRecovery', [ids[1]]]
  ]);
});

test('V2 recovery rejects malformed decisions and methods before reaching the Pi', async t => {
  let calls = 0;
  const recoveryId = '0123456789abcdef0123456789abcdef';
  const { base } = await start(t, true, {
    callRobot: async () => { calls++; return [true, {}, 'unexpected']; }
  });
  await fetch(base + '/api/discover', { method: 'POST' });
  const url = base + `/api/v2/robots/${robot.id}/recovery/${recoveryId}/decisions`;
  const headers = { ...auth, 'Content-Type': 'application/json' };
  for (const body of [{}, { decision: 'continue' }, { decision: 'approve', extra: true }]) {
    const response = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body) });
    assert.equal(response.status, 400, JSON.stringify(body));
    assert.equal((await response.json()).outcome, 'not_executed');
  }
  const wrongMethod = await fetch(url, { method: 'PUT', headers, body: JSON.stringify({ decision: 'approve' }) });
  assert.equal(wrongMethod.status, 405);
  assert.equal(wrongMethod.headers.get('allow'), 'POST');
  assert.equal(calls, 0);
});

test('V2 stale recovery refusal becomes a terminal failed command and is not retried', async t => {
  let calls = 0;
  const recoveryId = '0123456789abcdef0123456789abcdef';
  const { base } = await start(t, true, {
    callRobot: async () => {
      calls++;
      return [false, { error: 'Recovery request is no longer current' }, 'ApproveRecovery'];
    }
  });
  await fetch(base + '/api/discover', { method: 'POST' });
  const response = await fetch(base + `/api/v2/robots/${robot.id}/recovery/${recoveryId}/decisions`, {
    method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ decision: 'approve' })
  });
  assert.equal(response.status, 202);
  const command = await waitForCommand(base + response.headers.get('location'), auth);
  assert.equal(command.state, 'rejected');
  assert.equal(command.outcome, 'rejected');
  assert.equal(calls, 1);
});

test('V2 Stop admits without a key, records a command, and can be reconciled', async t => {
  const stops = [];
  const controlService = { async handle(id, body) { stops.push([id, body]); return { stopped: true }; } };
  const { base } = await start(t, true, { controlService });
  await fetch(base + '/api/discover', { method: 'POST' });
  const response = await fetch(base + `/api/v2/robots/${robot.id}/stop`, {
    method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: '{}'
  });
  assert.equal(response.status, 202);
  assert.match(response.headers.get('location'), /\/commands\/[0-9a-f-]{36}$/);
  const command = await waitForCommand(base + response.headers.get('location'), auth);
  assert.equal(command.state, 'succeeded');
  assert.equal(command.outcome, 'executed');
  assert.deepEqual(stops, [[robot.id, { action: 'stop' }]]);
});

test('V2 Stop idempotency replays one command and rejects cross-resource key reuse', async t => {
  const second = { ...robot, id: 'TEST_ROBOT_002', ip: '192.168.0.206' };
  let count = 0;
  const controlService = { async handle() { count++; return { stopped: true }; } };
  const { base } = await start(t, true, { controlService, robots: [robot, second] });
  await fetch(base + '/api/discover', { method: 'POST' });
  const headers = { ...auth, 'Content-Type': 'application/json', 'Idempotency-Key': 'one-stop-request-key-0001' };
  const first = await fetch(base + `/api/v2/robots/${robot.id}/stop`, { method: 'POST', headers, body: '{}' });
  const replay = await fetch(base + `/api/v2/robots/${robot.id}/stop`, { method: 'POST', headers, body: '{"finish_behavior":"hold"}' });
  assert.equal(first.status, 202);
  assert.equal(replay.status, 202);
  assert.equal(replay.headers.get('idempotency-replayed'), 'true');
  assert.equal((await first.json()).data.id, (await replay.json()).data.id);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(count, 1);

  const conflict = await fetch(base + `/api/v2/robots/${second.id}/stop`, { method: 'POST', headers, body: '{}' });
  assert.equal(conflict.status, 409);
  assert.equal((await conflict.json()).code, 'idempotency_conflict');
  assert.equal(count, 1);
});

test('V2 Stop: concurrent identical idempotent requests execute Stop once', async t => {
  let count = 0;
  const controlService = { async handle() { count++; await new Promise(resolve => setTimeout(resolve, 20)); return { stopped: true }; } };
  const { base } = await start(t, true, { controlService });
  await fetch(base + '/api/discover', { method: 'POST' });
  const headers = { ...auth, 'Content-Type': 'application/json', 'Idempotency-Key': 'concurrent-stop-key-0001' };
  const responses = await Promise.all(Array.from({ length: 12 }, () =>
    fetch(base + `/api/v2/robots/${robot.id}/stop`, { method: 'POST', headers, body: '{}' })));
  const bodies = await Promise.all(responses.map(response => response.json()));
  assert.ok(responses.every(response => response.status === 202));
  assert.equal(new Set(bodies.map(body => body.data.id)).size, 1);
  assert.equal(responses.filter(response => response.headers.get('idempotency-replayed') === 'true').length, 11);
  await waitForCommand(base + responses[0].headers.get('location'), auth);
  assert.equal(count, 1);
});

test('V2 commands and idempotency survive a gateway restart; in-flight Stop becomes outcome_unknown', async t => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rcsa-v2-http-'));
  const dbPath = path.join(dir, 'commands.sqlite');
  const headers = { ...auth, 'Content-Type': 'application/json' };

  // One ordered cleanup owner: every app (HTTP server + SQLite handle) is closed,
  // newest first, before the temp directory is removed — also when an assertion
  // throws. app.close() is idempotent, so apps the test already closed are safe
  // to close again. Cleanup errors are reported, never swallowed.
  const apps = [];
  const open = async controlService => {
    const started = await start(t, true, { controlService, dbPath, manualClose: true });
    apps.push(started.app);
    return started;
  };
  const cleanup = async () => {
    const errors = [];
    for (const app of [...apps].reverse()) {
      try { await app.close(); } catch (error) { errors.push(error); }
    }
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (error) { errors.push(error); }
    return errors;
  };

  let failure;
  try {
    let calls = 0;
    const finishing = { async handle() { calls++; return { stopped: true }; } };
    const first = await open(finishing);
    await fetch(first.base + '/api/discover', { method: 'POST' });
    const done = await fetch(first.base + `/api/v2/robots/${robot.id}/stop`, {
      method: 'POST', headers: { ...headers, 'Idempotency-Key': 'restart-finished-key-01' }, body: '{}'
    });
    const doneLocation = done.headers.get('location');
    assert.equal((await waitForCommand(first.base + doneLocation, auth)).state, 'succeeded');
    await first.app.close();

    // A Stop whose robot call never returns before the gateway goes away.
    const hanging = { handle() { calls++; return new Promise(() => {}); } };

    const second = await open(hanging);
    await fetch(second.base + '/api/discover', { method: 'POST' });
    const stuck = await fetch(second.base + `/api/v2/robots/${robot.id}/stop`, {
      method: 'POST', headers: { ...headers, 'Idempotency-Key': 'restart-inflight-key-01' }, body: '{}'
    });
    const stuckLocation = stuck.headers.get('location');
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(calls, 2);
    await second.app.v2CommandStore.close({ waitMs: 0 }); // abandon in-flight work unrecorded
    await second.app.close();

    const third = await open(hanging);
    await fetch(third.base + '/api/discover', { method: 'POST' });
    assert.equal((await waitForCommand(third.base + doneLocation, auth)).outcome, 'executed');
    const reconciled = await waitForCommand(third.base + stuckLocation, auth);
    assert.equal(reconciled.state, 'outcome_unknown');
    assert.equal(reconciled.outcome, 'unknown');
    assert.equal(reconciled.problem.code, 'outcome_unknown');
    const replay = await fetch(third.base + `/api/v2/robots/${robot.id}/stop`, {
      method: 'POST', headers: { ...headers, 'Idempotency-Key': 'restart-inflight-key-01' }, body: '{}'
    });
    assert.equal(replay.status, 202);
    assert.equal(replay.headers.get('idempotency-replayed'), 'true');
    assert.equal(replay.headers.get('location'), stuckLocation);
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(calls, 2, 'reconciled command must not be rerun');
  } catch (error) {
    failure = error;
  }
  const cleanupErrors = await cleanup();
  if (failure) {
    if (cleanupErrors.length) failure.cleanupErrors = cleanupErrors;
    throw failure;
  }
  if (cleanupErrors.length === 1) throw cleanupErrors[0];
  if (cleanupErrors.length > 1) throw new AggregateError(cleanupErrors, 'restart test cleanup failed');
});

test('V2 Stop refuses unsafe stand_slow and records an unconfirmed stop as unknown', async t => {
  const error = Object.assign(new Error('Check the robot'), { code: 'STOP_UNCONFIRMED', status: 502 });
  let calls = 0;
  const controlService = { async handle() { calls++; throw error; } };
  const { base } = await start(t, true, { controlService });
  await fetch(base + '/api/discover', { method: 'POST' });
  const url = base + `/api/v2/robots/${robot.id}/stop`;
  const unsafe = await fetch(url, {
    method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ finish_behavior: 'stand_slow' })
  });
  assert.equal(unsafe.status, 501);
  assert.equal((await unsafe.json()).code, 'capability_unavailable');
  assert.equal(calls, 0);

  const accepted = await fetch(url, { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: '{}' });
  const command = await waitForCommand(base + accepted.headers.get('location'), auth);
  assert.equal(command.state, 'outcome_unknown');
  assert.equal(command.outcome, 'unknown');
  assert.equal(command.problem.code, 'stop_unconfirmed');
  assert.equal(calls, 1);
});
