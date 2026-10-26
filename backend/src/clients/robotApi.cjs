const net = require("node:net");
const { AppError } = require("../domain/errors.cjs");

function createRobotApi({ fetchImpl = globalThis.fetch, port = 9030, timeoutMs = 5000, maxResponseBytes = 1048576 } = {}) {
  let nextId = 0;
  return async function callRobot(ip, method, params = [], requestTimeoutMs = timeoutMs) {
    if (!net.isIPv4(ip)) throw new AppError("INVALID_ROBOT_ADDRESS", "Robot address must be IPv4");
    const id = ++nextId;
    try {
      const response = await fetchImpl("http://" + ip + ":" + port + "/", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", method, params, id }),
        signal: AbortSignal.timeout(requestTimeoutMs),
        redirect: "error"
      });
      if (!response.ok) throw new AppError("ROBOT_HTTP_ERROR", "Robot HTTP error: " + response.status, 502);
      const chunks = [];
      let size = 0;
      if (response.body) {
        for await (const chunk of response.body) {
          size += chunk.length;
          if (size > maxResponseBytes) throw new AppError("INVALID_ROBOT_RESPONSE", "Robot response is too large", 502);
          chunks.push(Buffer.from(chunk));
        }
      }
      let data;
      try { data = JSON.parse(Buffer.concat(chunks).toString("utf8")); }
      catch { throw new AppError("INVALID_ROBOT_RESPONSE", "Robot returned invalid JSON", 502); }
      if (!data || Array.isArray(data) || data.jsonrpc !== "2.0" || data.id !== id) {
        throw new AppError("INVALID_ROBOT_RESPONSE", "Unexpected JSON-RPC response", 502);
      }
      if (data.error) {
        // Do not relay arbitrary upstream messages that might contain API keys.
        const details = Number.isInteger(data.error.code) ? { rpcCode: data.error.code } : undefined;
        throw new AppError("ROBOT_RPC_ERROR", "Robot JSON-RPC request failed", 502, details);
      }
      if (!Object.hasOwn(data, "result")) throw new AppError("INVALID_ROBOT_RESPONSE", "Robot response has no result", 502);
      return data.result;
    } catch (error) {
      if (error instanceof AppError) throw error;
      if (error.name === "TimeoutError" || error.name === "AbortError") {
        throw new AppError("ROBOT_TIMEOUT", "Robot API request timed out", 504);
      }
      throw new AppError("ROBOT_UNREACHABLE", "Could not reach the robot API", 502);
    }
  };
}

module.exports = createRobotApi();
module.exports.createRobotApi = createRobotApi;
