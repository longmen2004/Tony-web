const test = require("node:test");
const assert = require("node:assert/strict");
const { loadConfig } = require("../src/config.cjs");

test("configuration defaults are local and environment overrides are validated", () => {
  assert.equal(loadConfig({}).host, "127.0.0.1");
  assert.equal(loadConfig({}).port, 3000);
  assert.equal(loadConfig({ PORT: "0" }).port, 0);
  assert.equal(loadConfig({}).v2Enabled, false);
  assert.equal(loadConfig({ V2_ENABLED: 'true', V2_API_TOKEN: 'x'.repeat(32) }).v2Enabled, true);
  assert.equal(loadConfig({}).v2DatabasePath, require('node:path').resolve(__dirname, '..', 'data', 'v2-commands.sqlite'));
  assert.equal(loadConfig({ V2_DB_PATH: ':memory:' }).v2DatabasePath, ':memory:');
  assert.equal(loadConfig({}).v2DbBusyTimeoutMs, 5000);
  assert.throws(() => loadConfig({ V2_DB_BUSY_TIMEOUT_MS: '-1' }));
  assert.deepEqual(loadConfig({ DISCOVERY_BROADCAST_ADDRESSES: "192.168.0.255,10.0.0.255" }).broadcastAddresses,
    ["192.168.0.255", "10.0.0.255"]);
  for (const env of [{ PORT: "wrong" }, { ROBOT_TTL_MS: "-1" }, { DISCOVERY_BROADCAST_ADDRESSES: "invalid" },
    { FRONTEND_ORIGIN: "http://localhost:5173/path" }, { V2_ENABLED: 'yes' },
    { V2_ENABLED: 'true', V2_API_TOKEN: 'too-short' }]) {
    assert.throws(() => loadConfig(env));
  }
});
