const net = require("node:net");
const path = require('node:path');
const os = require('node:os');
const { AppError } = require("./domain/errors.cjs");

function loadConfig(env = process.env) {
  function integer(name, fallback, min, max) {
    if (env[name] === undefined || env[name] === "") return fallback;
    const value = Number(env[name]);
    if (!Number.isInteger(value) || value < min || value > max) {
      throw new Error(name + " must be an integer from " + min + " to " + max);
    }
    return value;
  }
  const broadcastAddresses = (env.DISCOVERY_BROADCAST_ADDRESSES || "")
    .split(",").map(value => value.trim()).filter(Boolean);
  const interfaceAddress = env.DISCOVERY_INTERFACE_ADDRESS || "";
  for (const ip of [...broadcastAddresses, ...(interfaceAddress ? [interfaceAddress] : [])]) {
    if (net.isIPv4(ip) === false) throw new AppError("INVALID_CONFIG", "Discovery addresses must be IPv4 addresses");
  }
  const frontendOrigin = env.FRONTEND_ORIGIN || "";
  if (frontendOrigin) {
    const url = new URL(frontendOrigin);
    if (!["http:", "https:"].includes(url.protocol) || url.origin !== frontendOrigin) {
      throw new Error("FRONTEND_ORIGIN must be an exact http or https origin");
    }
  }
  return {
    sshKeyPath: env.ROBOT_SSH_KEY || path.join(os.homedir(), '.ssh', 'codex_hiwonder_ed25519'),
    sshUser: 'pi',
    sshRobotAddress: env.ROBOT_SSH_ADDRESS || '192.168.0.205',
    host: env.HOST || "127.0.0.1",
    port: integer("PORT", 3000, 0, 65535),
    robotApiPort: integer("ROBOT_API_PORT", 9030, 1, 65535),
    // Robot camera server (MJPEG /?action=stream). Mode 2 Find ball reads one /?action=snapshot.
    cameraStreamPort: integer("CAMERA_STREAM_PORT", 8080, 1, 65535),
    snapshotTimeoutMs: integer("SNAPSHOT_TIMEOUT_MS", 4000, 500, 30000),
    // Optional file: one JSON line per held-key start/renew/stop (live walking investigation).
    movementTracePath: env.MOVEMENT_TRACE || "",
    rpcTimeoutMs: integer("RPC_TIMEOUT_MS", 5000, 100, 120000),
    discoveryPort: integer("DISCOVERY_PORT", 9027, 1, 65535),
    discoveryTimeoutMs: integer("DISCOVERY_TIMEOUT_MS", 3000, 100, 30000),
    broadcastAddresses,
    interfaceAddress,
    scanIntervalMs: integer("SCAN_INTERVAL_MS", 10000, 0, 3600000),
    robotTtlMs: integer("ROBOT_TTL_MS", 30000, 1000, 3600000),
    frontendOrigin,
    maxBodyBytes: 16384
  };
}

module.exports = { loadConfig };
