const test = require("node:test");
const assert = require("node:assert/strict");
const { createApplication } = require("../src/app.cjs");
const { loadConfig } = require("../src/config.cjs");
const commands = require("../src/domain/commands/index.cjs");
const { robot, hardware, validParams } = require("./fixtures.cjs");

async function start(t) {
  const calls = [];
  const app = createApplication({
    config: loadConfig({ PORT: "0", SCAN_INTERVAL_MS: "0" }),
    discover: async () => [robot],
    callRobot: async (ip, method, params) => {
      calls.push(method);
      if (method === "GetHardwareConfig") return hardware;
      if (method === "echo") return params[0];
      if (method === "add") return params[0] + params[1];
      // Shared Walking speed: forward 1.0 s with a 0.5 s original -> keyboard factor 2.0.
      if (method === "GetJoystickMovementTiming") return [true, { revision: "r1", actions: { go_forward: { duration_seconds: 1, original_seconds: 0.5 }, left_move: { duration_seconds: 1.3, original_seconds: 1.3 } } }, method];
      if (method === "GetMovementTiming") return [true, { profiles: { slow: 1.35, normal: 1, fast: 0.85 } }, method];
      return [true, { mock: true }, method];
    }
  });
  const address = await app.start();
  t.after(() => app.close());
  const base = "http://127.0.0.1:" + address.port;
  return { app, base, calls };
}
function post(body) {
  return { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
}

test("HTTP exposes discovery, robots, catalog, health and command workflow", async t => {
  const { base, calls } = await start(t);
  assert.equal((await (await fetch(base + "/api/health")).json()).commands, 116);
  assert.equal((await (await fetch(base + "/api/commands")).json()).commands.length, 116);
  const discovery = await fetch(base + "/api/discover", { method: "POST" });
  assert.equal(discovery.status, 200);
  assert.equal((await discovery.json()).robots[0].id, robot.id);
  const result = await fetch(base + "/api/robots/" + robot.id + "/commands", post({ method: "add", params: [10, 20] }));
  assert.equal((await result.json()).result, 30);
  const health = await fetch(base + "/api/robots/" + robot.id + "/health");
  assert.equal((await health.json()).reachable, true);
  assert.ok(!calls.includes("Heartbeat"));
  const legacy = await fetch(base + "/discover");
  assert.deepEqual((await legacy.json()).ips, [robot.ip]);
  for (const asset of ["/", "/index.html", "/robots.html", "/motion.html", "/controls.html", "/control", "/actions", "/actions/pose-designer", "/pose-designer.css", "/studio.css", "/controls/board-choice.mjs", "/components/board-select.mjs", "/imag/boards/hiwonder-rasadapter.jpg", "/controls/sequence.mjs", "/components/sequence-panel.mjs", "/vision", "/settings", "/settings/imu-calibration", "/settings/board-connection", "/settings/camera", "/status", "/status/set-id", "/status/servo-count", "/status.css", "/demo-timing.mjs", "/app.js", "/ui-core.mjs", "/views.mjs", "/demo.mjs", "/Style.css", "/tokens.css", "/pageStyle.css", "/robot.svg", "/robot-studio.svg", "/mark.svg"]) {
    const response = await fetch(base + asset);
    assert.equal(response.status, 200);
    assert.ok((await response.text()).length > 0);
    if (asset.endsWith('.mjs')) assert.match(response.headers.get('content-type'), /javascript/);
  }
});

test("calibration photos are served, including the renamed robot_front.jpg", async t => {
  const { base } = await start(t);
  for (const name of ["robot_front", "robot_back", "robot_left", "robot_right"]) {
    const response = await fetch(base + "/imag/" + name + ".jpg");
    assert.equal(response.status, 200, name);
    assert.equal(response.headers.get("content-type"), "image/jpeg");
  }
  assert.equal((await fetch(base + "/imag/Gemini_Generated_Image_dte1bsdte1bsdte1.jpg")).status, 404, "old name removed");
});

test("the old Sensors address redirects to Settings → IMU Calibration", async t => {
  const { base } = await start(t);
  for (const path of ["/sensors", "/sensors/"]) {
    const response = await fetch(base + path, { redirect: "manual" });
    assert.equal(response.status, 302, path);
    assert.equal(response.headers.get("location"), "/settings/imu-calibration");
  }
  const followed = await fetch(base + "/sensors");
  assert.equal(followed.status, 200);
  assert.ok(followed.url.endsWith("/settings/imu-calibration"));
  assert.equal((await fetch(base + "/sensors", { method: "POST" })).status, 405);
});

test("the browser can load the entire frontend module graph", async t => {
  const { base, calls } = await start(t);
  const pending = [base + '/app.js'];
  const visited = new Set();
  while (pending.length) {
    const url = pending.pop();
    if (visited.has(url)) continue;
    visited.add(url);
    const response = await fetch(url);
    assert.equal(response.status, 200, url);
    assert.match(response.headers.get('content-type'), /javascript/, url);
    const source = await response.text();
    for (const match of source.matchAll(/(?:from|import)\s*['"]([^'"]+)['"]/g)) {
      if (!match[1].startsWith('.')) continue;
      pending.push(new URL(match[1], url).href);
    }
  }
  for (const page of ['overview', 'control', 'actions', 'vision', 'status', 'settings']) {
    assert.ok(visited.has(base + '/pages/' + page + '.mjs'), page);
  }
  for (const part of ['imu-calibration', 'recovery-panel', 'feedback-panel', 'servo-diagram', 'servo-setup', 'board-communication', 'action-timing', 'camera-settings']) {
    assert.ok(visited.has(base + '/components/' + part + '.mjs'), part);
  }
  assert.equal((await fetch(base + '/pages/sensors.mjs')).status, 404, 'old Sensors module is gone');
  assert.ok(visited.has(base + '/controls/ball-selection.mjs'), 'Mode 2 ball selection module');
  assert.ok(visited.has(base + '/components/apriltag-detection.mjs'), 'Mode 7 AprilTag panel module');
  assert.ok(visited.has(base + '/components/transport.mjs'), 'Mode 8 Transport panel module');
  for (const part of ['/shared/servo-joints.mjs', '/controls/pose-designer.mjs', '/components/pose-designer.mjs']) {
    assert.ok(visited.has(base + part), 'Pose Designer module ' + part);
  }
  for (const part of ['/v2/host.mjs', '/v2/bridge.mjs', '/v2/http-client.mjs', '/v2/event-transport.mjs', '/v2/robot-store.mjs', '/v2/session-controller.mjs', '/v2/session-preference.mjs', '/controls/global-stop.mjs', '/components/v2-status.mjs', '/components/api-session.mjs']) {
    assert.ok(visited.has(base + part), 'API V2 module ' + part);
  }
  assert.equal((await fetch(base + '/v2/not-a-module.mjs')).status, 404, 'only listed V2 modules are served');
  assert.deepEqual(calls, []);
});

test('manual movement HTTP workflow uses the Pi PC movement API and rejects invalid requests', async t => {
  const { base, calls } = await start(t);
  await fetch(base + '/api/discover', { method: 'POST' });
  const url = base + '/api/robots/' + robot.id + '/manual-movement';
  const started = await fetch(url, post({ action: 'start', token: 'test-one-token', direction: 'shift_left' }));
  assert.equal(started.status, 200);
  const reply = await started.json();
  assert.equal(reply.active, true);
  assert.equal(reply.timing.factor, 1, 'shift_left 1.3 s / 1.3 s original');
  assert.equal((await fetch(url, post({ action: 'renew', token: 'test-one-token' }))).status, 200);
  assert.equal((await fetch(url, post({ action: 'stop', token: 'test-one-token' }))).status, 200);
  assert.deepEqual(calls.filter(m => m.includes('PCMovement') && m !== 'GetPCMovementStatus'), ['StartPCMovement', 'RenewPCMovement', 'StopPCMovement']);
  assert.ok(!calls.includes('RunActionFrom') && !calls.includes('StopActionGroup'), 'no legacy action loop or extra stand');
  assert.equal((await fetch(url, post({ action: 'start', token: 'test-one-token', direction: 'forward' }))).status, 409);
  assert.equal((await fetch(url, post({ action: 'start', token: 'test-two-token', direction: 'left' }))).status, 400);
  assert.equal((await fetch(url, post({ action: 'start', token: 'test-two-token', direction: 'forward', speed: 'fast' }))).status, 400, 'speed comes from Walking speed');
  assert.equal((await fetch(url, { ...post({ action: 'stop', token: 'test-one-token' }), headers: { 'Content-Type': 'application/json', Origin: 'http://untrusted.invalid' } })).status, 403);
  assert.equal((await fetch(base + '/control.css')).status, 200);
  const timing = base + '/api/robots/' + robot.id + '/movement-timing';
  assert.equal((await fetch(timing, post({ profiles: { slow: 2, normal: 1, fast: 0.85 } }))).status, 200);
  assert.ok(calls.includes('SetMovementTiming'));
  assert.equal((await fetch(timing, post({ profiles: { slow: 1, normal: 2, fast: 0.85 } }))).status, 400);
  assert.equal((await fetch(timing, post({ profiles: { slow: 2, normal: 1, fast: 0.85 }, extra: 1 }))).status, 400);
});

test("every registered method routes to the API client using simulated robots", async t => {
  const { base } = await start(t);
  await fetch(base + "/api/discover", { method: "POST" });
  for (const [method, params] of Object.entries(validParams)) {
    const response = await fetch(base + "/api/robots/" + robot.id + "/commands", post({ method, params }));
    // routeOnly methods need the checks of their own route (servo-status, servo-setup, manual-movement).
    const expected = commands[method].routeOnly ? 400 : commands[method].unsupportedBackends ? 501 : 200;
    assert.equal(response.status, expected, method);
    if (commands[method].routeOnly) assert.equal((await response.json()).error.code, "USE_DEDICATED_ROUTE");
    else if (commands[method].unsupportedBackends) assert.equal((await response.json()).error.code, "UNSUPPORTED_HARDWARE");
    else assert.equal((await response.json()).method, method);
  }
});

test("HTTP rejects malformed, oversized, wrong-method and cross-origin requests", async t => {
  const { base, calls } = await start(t);
  await fetch(base + "/api/discover", { method: "POST" });
  const url = base + "/api/robots/" + robot.id + "/commands";
  const cases = [
    [url, post({ method: "add", params: [10, "20"] }), 400],
    [url, post({ method: "add", params: null }), 400],
    [url, post({ method: "toString" }), 400],
    [url, post({ method: "add", params: [1, 2], ip: "1.2.3.4" }), 400],
    [url, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{" }, 400],
    [url, { method: "POST", headers: { "Content-Type": "text/plain" }, body: "{}" }, 415],
    [url, post({ method: "echo", params: ["x".repeat(17000)] }), 413],
    [url, { ...post({ method: "add", params: [1, 2] }), headers: { "Content-Type": "application/json", Origin: "http://untrusted.invalid" } }, 403],
    [base + "/api/robots/UNKNOWN/commands", post({ method: "echo", params: ["hello"] }), 404],
    [base + "/api/discover", {}, 405],
    [base + "/missing", {}, 404],
    [base + "/%2e%2e/package.json", {}, 404]
  ];
  for (const [target, options, status] of cases) {
    const response = await fetch(target, options);
    assert.equal(response.status, status, target);
    assert.equal(typeof (await response.json()).error.code, "string");
  }
  assert.deepEqual(calls, []);
});

test("discovery by address: one private IPv4 only, passed to the scan; anything else is refused", async t => {
  const scans = [];
  const app = createApplication({
    config: loadConfig({ PORT: "0", SCAN_INTERVAL_MS: "0" }),
    discover: async scan => { scans.push(scan); return [robot]; },
    callRobot: async () => [true, {}, "x"]
  });
  const address = await app.start();
  t.after(() => app.close());
  const base = "http://127.0.0.1:" + address.port;
  const ok = await fetch(base + "/api/discover", post({ address: "192.168.0.205" }));
  assert.equal(ok.status, 200);
  assert.deepEqual(scans.at(-1), { address: "192.168.0.205" });
  for (const bad of [{ address: "8.8.8.8" }, { address: "192.168.0.255" }, { address: "192.168.0" }, { address: 5 }, { address: "10.0.0.2", extra: 1 }, { host: "10.0.0.2" }]) {
    const response = await fetch(base + "/api/discover", post(bad));
    assert.equal(response.status, 400, JSON.stringify(bad));
  }
  assert.equal(scans.length, 1, "refused requests never scan");
  await fetch(base + "/api/discover", { method: "POST" });
  assert.deepEqual(scans.at(-1), {}, "plain discovery is the LAN broadcast");
});
