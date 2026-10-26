const test = require("node:test");
const assert = require("node:assert/strict");
const { loadConfig } = require("../src/config.cjs");

test("configuration defaults are local and environment overrides are validated", () => {
  assert.equal(loadConfig({}).host, "127.0.0.1");
  assert.equal(loadConfig({}).port, 3000);
  assert.equal(loadConfig({ PORT: "0" }).port, 0);
  assert.deepEqual(loadConfig({ DISCOVERY_BROADCAST_ADDRESSES: "192.168.0.255,10.0.0.255" }).broadcastAddresses,
    ["192.168.0.255", "10.0.0.255"]);
  for (const env of [{ PORT: "wrong" }, { ROBOT_TTL_MS: "-1" }, { DISCOVERY_BROADCAST_ADDRESSES: "invalid" },
    { FRONTEND_ORIGIN: "http://localhost:5173/path" }]) {
    assert.throws(() => loadConfig(env));
  }
});
