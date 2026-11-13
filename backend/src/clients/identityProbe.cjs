// Direct-address discovery fallback.
//
// "Find by address" first sends the normal UDP discovery packet to the one
// address. Some networks drop that UDP traffic. When no reply comes back from
// that address, the gateway asks the robot itself over its JSON-RPC API with
// one fixed, read-only call:
//
//   GetRobotIdentity([])  ->  [true, {id, model, version, machine_type}, "GetRobotIdentity"]
//
// Rules that keep this safe:
// - Only the gateway picks the method name and parameters. The browser supplies
//   only the address, and routes.cjs has already limited it to private IPv4.
//   The check is repeated here as a second guard.
// - The answer is checked with the same character rules as a UDP reply, so a
//   robot found this way looks the same as one found by broadcast.
// - Any failure (timeout, refused, RPC error, odd answer) counts as "no reply".
//   Nothing the robot says is passed on to the browser.
const net = require("node:net");
const { parseReply } = require("./discovery.cjs");

const METHOD = "GetRobotIdentity";
const MACHINE_TYPE_PATTERN = /^[A-Za-z0-9_.-]{1,64}$/;
const UDP_PORT = 9027;

function isPrivateIPv4(value) {
  if (typeof value !== "string" || !net.isIPv4(value)) return false;
  const p = value.split(".").map(Number);
  if (p[3] === 0 || p[3] === 255) return false;
  return p[0] === 10 || (p[0] === 172 && p[1] >= 16 && p[1] <= 31) || (p[0] === 192 && p[1] === 168);
}

// Returns a discovery record {id, model, version, ip} or null.
function parseIdentityResult(result, ip) {
  if (!Array.isArray(result) || result.length !== 3) return null;
  const [ok, identity, method] = result;
  if (ok !== true || method !== METHOD) return null;
  if (!identity || typeof identity !== "object" || Array.isArray(identity)) return null;
  const { id, model, version, machine_type: machineType } = identity;
  if (typeof id !== "string" || typeof model !== "string" || typeof version !== "string") return null;
  // Same rules as a UDP reply: rebuild the "MODEL_VERSION:ID" line and run it
  // through the UDP parser. It must come back with exactly the same three values
  // (this also applies the UDP 512-byte limit and refuses surrounding spaces).
  const reply = parseReply(Buffer.from(model + "_" + version + ":" + id, "utf8"), { address: ip, port: UDP_PORT }, UDP_PORT);
  if (!reply || reply.id !== id || reply.model !== model || reply.version !== version) return null;
  // machine_type is checked so a bad answer is refused. It is not stored,
  // because the robot record has no field for it.
  if (machineType !== undefined && (typeof machineType !== "string" || !MACHINE_TYPE_PATTERN.test(machineType))) return null;
  return { id, model, version, ip };
}

async function probeRobotIdentity(callRobot, ip, timeoutMs) {
  if (!isPrivateIPv4(ip)) return null;
  try {
    return parseIdentityResult(await callRobot(ip, METHOD, [], timeoutMs), ip);
  } catch {
    return null;
  }
}

// Wraps the UDP discovery function. Broadcast scans pass straight through.
// An address scan uses the identity call only when no UDP reply came from
// that exact address.
function withIdentityFallback({ discoverUdp, callRobot, timeoutMs }) {
  return async function discover(scan = {}) {
    if (!scan.address) return discoverUdp(scan);
    let robots = [];
    let udpError = null;
    try { robots = await discoverUdp(scan); }
    catch (error) { udpError = error; }
    if (robots.some(robot => robot.ip === scan.address)) return robots;
    const robot = await probeRobotIdentity(callRobot, scan.address, timeoutMs);
    if (robot) return [...robots, robot];
    if (udpError) throw udpError;
    return robots;
  };
}

module.exports = { METHOD, parseIdentityResult, probeRobotIdentity, withIdentityFallback, isPrivateIPv4 };
