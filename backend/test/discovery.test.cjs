const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { discoverRobots, discoveryTargets, broadcastAddress, parseReply, PAYLOAD } = require("../src/clients/discovery.cjs");

const interfaces = { WiFi: [{ family: "IPv4", internal: false, address: "192.168.0.10", netmask: "255.255.255.0" }] };

class FakeSocket extends EventEmitter {
  constructor(onSend) { super(); this.sends = []; this.closes = 0; this.onSend = onSend; }
  bind(port, address, done) { this.bound = { port, address }; queueMicrotask(done); }
  setBroadcast(value) { this.broadcast = value; }
  send(payload, port, ip, done) {
    this.sends.push({ payload, port, ip });
    done(null);
    this.onSend?.(this);
  }
  close() { this.closes += 1; }
}
function options(socket, extra = {}) {
  return { timeoutMs: 25, interfaces, createSocket: () => socket, ...extra };
}

test("broadcast calculation respects subnet masks and adapter selection", () => {
  assert.equal(broadcastAddress("10.20.18.5", "255.255.252.0"), "10.20.19.255");
  assert.deepEqual(discoveryTargets({}, interfaces), ["192.168.0.255"]);
  assert.throws(() => discoveryTargets({ interfaceAddress: "10.1.1.1" }, interfaces), { code: "INVALID_INTERFACE" });
  assert.throws(() => discoveryTargets({ interfaceAddress: "192.168.0.10", broadcastAddresses: ["10.1.1.255"] }, interfaces), { code: "INVALID_CONFIG" });
  assert.throws(() => discoveryTargets({}, {}), { code: "NO_LAN_INTERFACE" });
});

test("reply parsing rejects malformed data and wrong source ports", () => {
  const sender = { address: "192.168.0.205", port: 9027 };
  assert.deepEqual(parseReply(Buffer.from("RCSA_BOT_2.0:ID01\n"), sender),
    { id: "ID01", model: "RCSA_BOT", version: "2.0", ip: sender.address });
  for (const text of ["hello", "BOT:ID", "BOT_2.0:", "BOT_2.0:ID:EXTRA", "BOT_2.0:../../bad"]) {
    assert.equal(parseReply(Buffer.from(text), sender), null);
  }
  assert.equal(parseReply(Buffer.from("BOT_2.0:ID"), { ...sender, port: 9999 }), null);
  for (const address of ["0.0.0.0", "127.0.0.1", "255.255.255.255"]) {
    assert.equal(parseReply(Buffer.from("BOT_2.0:ID"), { ...sender, address }), null);
  }
});

test("discovery sends the exact packet, collects robots, and retains duplicate identities", async () => {
  const socket = new FakeSocket(current => {
    for (const [id, ip] of [["ID1", "192.168.0.205"], ["ID1", "192.168.0.205"], ["ID1", "192.168.0.206"], ["ID2", "192.168.0.207"]]) {
      current.emit("message", Buffer.from("RCSABOTPRO_2.0:" + id), { address: ip, port: 9027 });
    }
  });
  const robots = await discoverRobots(options(socket));
  assert.equal(robots.length, 3);
  assert.equal(socket.broadcast, true);
  assert.deepEqual(socket.sends[0], { payload: PAYLOAD, port: 9027, ip: "192.168.0.255" });
  assert.equal(socket.closes, 1);
  socket.emit("error", new Error("late error"));
  assert.equal(socket.closes, 1);
});

test("discovery retries and cleans up after send and socket failures", async () => {
  const retry = new FakeSocket();
  await discoverRobots(options(retry, { timeoutMs: 1100 }));
  assert.equal(retry.sends.length, 3);
  assert.equal(retry.closes, 1);
  const broken = new FakeSocket(socket => socket.emit("error", new Error("failed")));
  await assert.rejects(discoverRobots(options(broken)), { code: "DISCOVERY_FAILED" });
  assert.equal(broken.closes, 1);
  const denied = new FakeSocket();
  denied.send = (payload, port, ip, done) => done(new Error("network denied"));
  await assert.rejects(discoverRobots(options(denied)), { code: "DISCOVERY_FAILED" });
  assert.equal(denied.closes, 1);
});
