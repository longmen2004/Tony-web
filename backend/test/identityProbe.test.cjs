const test = require("node:test");
const assert = require("node:assert/strict");
const { AppError } = require("../src/domain/errors.cjs");
const { METHOD, parseIdentityResult, probeRobotIdentity, withIdentityFallback } = require("../src/clients/identityProbe.cjs");

const IP = "192.168.0.205";
const identity = { id: "ID01", model: "RCSA_BOT", version: "2.0", machine_type: "humanoid" };
const good = [true, identity, METHOD];

test("identity parsing accepts the contract shape and drops machine_type", () => {
  assert.deepEqual(parseIdentityResult(good, IP), { id: "ID01", model: "RCSA_BOT", version: "2.0", ip: IP });
  const { machine_type: _unused, ...withoutType } = identity;
  assert.deepEqual(parseIdentityResult([true, withoutType, METHOD], IP), { id: "ID01", model: "RCSA_BOT", version: "2.0", ip: IP });
});

test("identity parsing refuses anything outside the contract", () => {
  const bad = [
    null, {}, "ID01", [], [true, identity], [true, identity, METHOD, "extra"],
    [false, identity, METHOD], ["true", identity, METHOD], [true, identity, "GetHardwareConfig"],
    [true, null, METHOD], [true, [identity], METHOD],
    [true, { ...identity, id: "../../bad" }, METHOD], [true, { ...identity, id: "" }, METHOD],
    [true, { ...identity, id: "x".repeat(129) }, METHOD], [true, { ...identity, id: 7 }, METHOD],
    [true, { ...identity, model: "RCSA BOT" }, METHOD], [true, { ...identity, model: undefined }, METHOD],
    [true, { ...identity, version: "2.0;rm" }, METHOD], [true, { ...identity, version: "" }, METHOD],
    [true, { ...identity, machine_type: "<script>" }, METHOD], [true, { ...identity, machine_type: 3 }, METHOD]
  ];
  for (const result of bad) assert.equal(parseIdentityResult(result, IP), null, JSON.stringify(result));
});

test("the probe makes one fixed read-only call and treats every failure as no reply", async () => {
  const calls = [];
  const robot = await probeRobotIdentity(async (...args) => { calls.push(args); return good; }, IP, 1500);
  assert.deepEqual(calls, [[IP, METHOD, [], 1500]]);
  assert.equal(robot.id, "ID01");
  for (const error of [new AppError("ROBOT_TIMEOUT", "t", 504), new AppError("ROBOT_RPC_ERROR", "m", 502), new Error("boom")]) {
    assert.equal(await probeRobotIdentity(async () => { throw error; }, IP, 100), null);
  }
});

test("the probe never calls a public, broadcast or malformed address", async () => {
  let called = false;
  const callRobot = async () => { called = true; return good; };
  for (const ip of ["8.8.8.8", "127.0.0.1", "192.168.0.255", "192.168.0.0", "192.168.0", 5, undefined]) {
    assert.equal(await probeRobotIdentity(callRobot, ip, 100), null);
  }
  assert.equal(called, false);
});

test("fallback: broadcast scans never probe; a UDP reply from the address skips the probe", async () => {
  let probes = 0;
  const callRobot = async () => { probes += 1; return good; };
  const udpRobot = { id: "U1", model: "BOT", version: "1", ip: IP };
  const discover = withIdentityFallback({ discoverUdp: async () => [udpRobot], callRobot, timeoutMs: 100 });
  assert.deepEqual(await discover(), [udpRobot]);
  assert.deepEqual(await discover({ address: IP }), [udpRobot]);
  assert.equal(probes, 0);
});

test("fallback: no UDP reply from the address uses the identity answer", async () => {
  const other = { id: "U2", model: "BOT", version: "1", ip: "192.168.0.9" };
  const discover = withIdentityFallback({ discoverUdp: async () => [other], callRobot: async () => good, timeoutMs: 100 });
  assert.deepEqual(await discover({ address: IP }), [other, { id: "ID01", model: "RCSA_BOT", version: "2.0", ip: IP }]);
});

test("fallback: a failed probe keeps the UDP outcome (empty list or the original error)", async () => {
  const fails = async () => { throw new AppError("ROBOT_UNREACHABLE", "x", 502); };
  assert.deepEqual(await withIdentityFallback({ discoverUdp: async () => [], callRobot: fails, timeoutMs: 100 })({ address: IP }), []);
  const udpError = new AppError("DISCOVERY_FAILED", "no route", 503);
  await assert.rejects(withIdentityFallback({ discoverUdp: async () => { throw udpError; }, callRobot: fails, timeoutMs: 100 })({ address: IP }), udpError);
  // A working probe still finds the robot when UDP sending failed.
  const found = await withIdentityFallback({ discoverUdp: async () => { throw udpError; }, callRobot: async () => good, timeoutMs: 100 })({ address: IP });
  assert.equal(found[0].id, "ID01");
});

// ---------------------------------------------------------------------------
// Version and field rules match the UDP reply parser.

const { parseReply } = require("../src/clients/discovery.cjs");

test("identity fields follow exactly the UDP parseReply rules (fictional version 2.0)", () => {
  const udp = (model, version, id) => {
    const reply = parseReply(Buffer.from(model + "_" + version + ":" + id), { address: IP, port: 9027 }, 9027);
    return Boolean(reply && reply.model === model && reply.version === version && reply.id === id);
  };
  const viaIdentity = (model, version, id) => parseIdentityResult([true, { id, model, version }, METHOD], IP) !== null;
  const versions = ["2.0", "2", "2.0.1", "2.0-rc1", "v2.0", "2.0.", "-2.0", "2_0", "2 0", " 2.0", "2.0 ", "2.0;rm", "2.0/1", "2.0:1", "", "２.0", "9".repeat(32), "9".repeat(33), "9".repeat(400)];
  for (const version of versions) assert.equal(viaIdentity("RCSA_BOT", version, "ID01"), udp("RCSA_BOT", version, "ID01"), "version " + JSON.stringify(version));
  const models = ["RCSA_BOT", "BOT", "BOT-2", "BOT_", "_BOT", "BOT.2", "BOT 2", "", "M".repeat(64), "M".repeat(65)];
  for (const model of models) assert.equal(viaIdentity(model, "2.0", "ID01"), udp(model, "2.0", "ID01"), "model " + JSON.stringify(model));
  const ids = ["ID01", "ID_01", "ID-01", "ID.01", "ID 01", "ID01\n", "", "x".repeat(128), "x".repeat(129)];
  for (const id of ids) assert.equal(viaIdentity("RCSA_BOT", "2.0", id), udp("RCSA_BOT", "2.0", id), "id " + JSON.stringify(id));
  // The common cases really are accepted / refused by both.
  assert.equal(viaIdentity("RCSA_BOT", "2.0", "ID01"), true);
  assert.equal(viaIdentity("RCSA_BOT", "2_0", "ID01"), false);
  // Over the UDP 512-byte reply limit is refused, as it is for UDP.
  assert.equal(viaIdentity("M".repeat(300), "9".repeat(300), "ID01"), false);
});

// ---------------------------------------------------------------------------
// Config: IDENTITY_PROBE_TIMEOUT_MS.

const { loadConfig } = require("../src/config.cjs");

test("IDENTITY_PROBE_TIMEOUT_MS defaults to 2000 and is validated (100..30000)", () => {
  assert.equal(loadConfig({}).identityProbeTimeoutMs, 2000);
  assert.equal(loadConfig({ IDENTITY_PROBE_TIMEOUT_MS: "100" }).identityProbeTimeoutMs, 100);
  assert.equal(loadConfig({ IDENTITY_PROBE_TIMEOUT_MS: "30000" }).identityProbeTimeoutMs, 30000);
  for (const value of ["99", "30001", "0", "-1", "abc", "1.5", "2000ms"]) {
    assert.throws(() => loadConfig({ IDENTITY_PROBE_TIMEOUT_MS: value }), undefined, value);
  }
});

// ---------------------------------------------------------------------------
// Application/HTTP integration: real createApplication wiring, real repository,
// real robot JSON-RPC client and POST /api/discover. Only UDP discovery and the
// network fetch underneath the JSON-RPC client are faked.

const { createApplication } = require("../src/app.cjs");
const { createRobotApi } = require("../src/clients/robotApi.cjs");

const TARGET = "192.168.0.205";
const OTHER = "192.168.0.10";
const PROBE_TIMEOUT_MS = 750;

// rpc(request, signal) decides the fake robot's answer for each JSON-RPC request.
async function startApp(t, { udp = async () => [], rpc } = {}) {
  const udpScans = [];
  const fetches = [];
  const callArgs = [];
  const realCallRobot = createRobotApi({
    port: 9030,
    timeoutMs: 5000,
    fetchImpl: async (url, init) => {
      const request = JSON.parse(init.body);
      fetches.push({ url, request });
      const answer = await rpc(request, init.signal);
      return answer instanceof Response ? answer : Response.json({ jsonrpc: "2.0", id: request.id, ...answer });
    }
  });
  const app = createApplication({
    config: loadConfig({ PORT: "0", SCAN_INTERVAL_MS: "0", IDENTITY_PROBE_TIMEOUT_MS: String(PROBE_TIMEOUT_MS) }),
    discoverUdp: async scan => { udpScans.push(scan); return udp(scan); },
    callRobot: (...args) => { callArgs.push(args); return realCallRobot(...args); }
  });
  const address = await app.start();
  t.after(() => app.close());
  const base = "http://127.0.0.1:" + address.port;
  const discover = async body => {
    const response = await fetch(base + "/api/discover", body === undefined
      ? { method: "POST" }
      : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  };
  return { app, base, discover, udpScans, fetches, callArgs };
}

const identityAnswer = { result: [true, { id: "ID01", model: "RCSA_BOT", version: "2.0", machine_type: "humanoid" }, METHOD] };
const neverCalled = async () => { throw new Error("identity RPC must not be called"); };

test("app: a targeted UDP reply from the address registers the robot with no RPC identity call", async t => {
  const udpRobot = { id: "ID01", model: "RCSA_BOT", version: "2.0", ip: TARGET };
  const ctx = await startApp(t, { udp: async () => [udpRobot], rpc: neverCalled });
  const { status, body } = await ctx.discover({ address: TARGET });
  assert.equal(status, 200);
  assert.deepEqual(ctx.udpScans, [{ address: TARGET }]);
  assert.equal(ctx.fetches.length, 0);
  assert.equal(ctx.callArgs.length, 0);
  assert.equal(body.robots.length, 1);
  assert.equal(body.robots[0].ip, TARGET);
  assert.equal(body.robots[0].status, "online");
});

test("app: zero UDP replies makes exactly one GetRobotIdentity([]) call with the configured timeout and registers the robot online", async t => {
  const ctx = await startApp(t, { rpc: async () => identityAnswer });
  const { status, body } = await ctx.discover({ address: TARGET });
  assert.equal(status, 200);
  assert.deepEqual(ctx.udpScans, [{ address: TARGET }]);
  assert.deepEqual(ctx.callArgs, [[TARGET, METHOD, [], PROBE_TIMEOUT_MS]]);
  assert.equal(ctx.fetches.length, 1);
  assert.equal(ctx.fetches[0].url, "http://" + TARGET + ":9030/");
  assert.equal(ctx.fetches[0].request.method, METHOD);
  assert.deepEqual(ctx.fetches[0].request.params, []);
  assert.equal(body.robots.length, 1);
  const [found] = body.robots;
  assert.deepEqual({ id: found.id, model: found.model, version: found.version, ip: found.ip, ips: found.ips, online: found.online, status: found.status },
    { id: "ID01", model: "RCSA_BOT", version: "2.0", ip: TARGET, ips: [TARGET], online: true, status: "online" });
  assert.equal(found.machine_type, undefined);
  assert.equal(ctx.app.repository.getRobot("ID01").online, true);
  assert.equal(body.discovery.lastError, null);
});

test("app: broadcast scans never use the identity fallback", async t => {
  const ctx = await startApp(t, { rpc: neverCalled });
  for (const request of [() => ctx.discover(), () => ctx.discover({})]) {
    const { status, body } = await request();
    assert.equal(status, 200);
    assert.deepEqual(body.robots, []);
  }
  const legacy = await fetch(ctx.base + "/discover");
  assert.equal(legacy.status, 200);
  assert.deepEqual((await legacy.json()).ips, []);
  assert.deepEqual(ctx.udpScans, [{}, {}, {}]);
  assert.equal(ctx.callArgs.length, 0);
  assert.equal(ctx.fetches.length, 0);
});

test("app: every failed identity answer means no registration and the usual no-reply response", async t => {
  const answers = {
    "method missing": async () => ({ error: { code: -32601, message: "Method not found" } }),
    "rejected": async () => ({ result: [false, "not allowed", METHOD] }),
    "timed out": (_request, signal) => new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true })),
    "network error": async () => { throw new TypeError("fetch failed"); },
    "HTTP error": async () => new Response("no", { status: 500 }),
    "invalid JSON": async () => new Response("{not json", { status: 200 }),
    "malformed identity": async () => ({ result: [true, { id: "../ID01", model: "RCSA_BOT", version: "2.0" }, METHOD] }),
    "malformed version": async () => ({ result: [true, { id: "ID01", model: "RCSA_BOT", version: "2_0" }, METHOD] }),
    "wrong result shape": async () => ({ result: { id: "ID01", model: "RCSA_BOT", version: "2.0" } }),
    "wrong method": async () => ({ result: [true, { id: "ID01", model: "RCSA_BOT", version: "2.0" }, "GetHardwareConfig"] })
  };
  for (const [name, rpc] of Object.entries(answers)) {
    await t.test(name, async st => {
      const ctx = await startApp(st, { rpc });
      const started = Date.now();
      const { status, body } = await ctx.discover({ address: TARGET });
      assert.equal(status, 200);
      assert.deepEqual(body.robots, []);
      assert.equal(body.discovery.lastError, null);
      assert.equal(body.discovery.scanning, false);
      assert.deepEqual(ctx.callArgs, [[TARGET, METHOD, [], PROBE_TIMEOUT_MS]], "one call, no retry");
      assert.equal(ctx.fetches.length, 1);
      assert.deepEqual(ctx.app.repository.getAllRobots(), []);
      if (name === "timed out") assert.ok(Date.now() - started < PROBE_TIMEOUT_MS + 2000, "bounded by the probe timeout");
    });
  }
});

test("app: the same ID found at two addresses keeps the repository conflict behaviour", async t => {
  const udpRobot = { id: "ID01", model: "RCSA_BOT", version: "2.0", ip: OTHER };
  const ctx = await startApp(t, { udp: async scan => scan.address ? [] : [udpRobot], rpc: async () => identityAnswer });
  const first = await ctx.discover();
  assert.equal(first.body.robots[0].status, "online");
  assert.equal(ctx.callArgs.length, 0);
  const { status, body } = await ctx.discover({ address: TARGET });
  assert.equal(status, 200);
  assert.equal(ctx.callArgs.length, 1);
  assert.equal(body.robots.length, 1);
  const [robot] = body.robots;
  assert.equal(robot.id, "ID01");
  assert.equal(robot.status, "conflict");
  assert.equal(robot.ip, null);
  assert.deepEqual([...robot.ips].sort(), [OTHER, TARGET].sort());
  const command = await fetch(ctx.base + "/api/robots/ID01/commands", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ method: "GetHardwareConfig", params: [] }) });
  assert.equal(command.status, 409);
  assert.equal((await command.json()).error.code, "IDENTITY_CONFLICT");
  assert.equal(ctx.callArgs.length, 1, "no robot call for a conflicting identity");
});

test("app: options.discover still replaces the whole discovery step", async t => {
  const calls = [];
  const app = createApplication({
    config: loadConfig({ PORT: "0", SCAN_INTERVAL_MS: "0" }),
    discover: async scan => { calls.push(scan); return []; },
    discoverUdp: async () => { throw new Error("must not run"); },
    callRobot: async () => { throw new Error("must not run"); }
  });
  const address = await app.start();
  t.after(() => app.close());
  const response = await fetch("http://127.0.0.1:" + address.port + "/api/discover", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ address: TARGET }) });
  assert.equal(response.status, 200);
  assert.deepEqual(calls, [{ address: TARGET }]);
});
