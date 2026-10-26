const test = require("node:test");
const assert = require("node:assert/strict");
const { createRobotApi } = require("../src/clients/robotApi.cjs");

test("RPC client sends the protocol envelope and unique IDs", async () => {
  const ids = [];
  const call = createRobotApi({ fetchImpl: async (url, options) => {
    assert.equal(url, "http://192.168.0.205:9030/");
    assert.equal(options.redirect, "error");
    assert.ok(options.signal instanceof AbortSignal);
    const request = JSON.parse(options.body);
    ids.push(request.id);
    return Response.json({ jsonrpc: "2.0", id: request.id, result: request.params[0] });
  } });
  assert.deepEqual(await Promise.all([call("192.168.0.205", "echo", ["a"]), call("192.168.0.205", "echo", ["b"])]), ["a", "b"]);
  assert.equal(new Set(ids).size, 2);
});

const badResponses = [
  ["HTTP failure", () => new Response("", { status: 500 }), "ROBOT_HTTP_ERROR"],
  ["invalid JSON", () => new Response("invalid"), "INVALID_ROBOT_RESPONSE"],
  ["wrong ID", () => Response.json({ jsonrpc: "2.0", id: 999, result: "ok" }), "INVALID_ROBOT_RESPONSE"],
  ["missing result", () => Response.json({ jsonrpc: "2.0", id: 1 }), "INVALID_ROBOT_RESPONSE"],
  ["RPC failure", () => Response.json({ jsonrpc: "2.0", id: 1, error: { code: -32000, message: "private-test-secret" } }), "ROBOT_RPC_ERROR"]
];
for (const [name, response, code] of badResponses) {
  test("RPC client handles " + name, async () => {
    const call = createRobotApi({ fetchImpl: async () => response() });
    await assert.rejects(call("192.168.0.205", "echo", ["hello"]), error => error.code === code && !error.message.includes("private-test-secret"));
  });
}
test("timeouts, network failures and excessive response sizes are bounded", async () => {
  for (const [name, code] of [["TimeoutError", "ROBOT_TIMEOUT"], ["TypeError", "ROBOT_UNREACHABLE"]]) {
    let calls = 0;
    const call = createRobotApi({ fetchImpl: async () => { calls += 1; const error = new Error(); error.name = name; throw error; } });
    await assert.rejects(call("192.168.0.205", "echo", ["hello"]), { code });
    assert.equal(calls, 1);
  }
  const large = createRobotApi({ maxResponseBytes: 5, fetchImpl: async () => new Response("too much data") });
  await assert.rejects(large("192.168.0.205", "echo"), { code: "INVALID_ROBOT_RESPONSE" });
});
