const dgram = require("node:dgram");
const os = require("node:os");
const net = require("node:net");
const { AppError } = require("../domain/errors.cjs");

const PAYLOAD = "LOBOT_NET_DISCOVER";

function toNumber(ip) {
  return ip.split(".").reduce((value, part) => (value * 256 + Number(part)) >>> 0, 0);
}
function broadcastAddress(ip, mask) {
  const value = (toNumber(ip) | ~toNumber(mask)) >>> 0;
  return [24, 16, 8, 0].map(shift => (value >>> shift) & 255).join(".");
}
function discoveryTargets(options = {}, interfaces = os.networkInterfaces()) {
  const adapters = Object.values(interfaces).flat().filter(item =>
    item && !item.internal && (item.family === "IPv4" || item.family === 4) &&
    net.isIPv4(item.address) && net.isIPv4(item.netmask) &&
    !item.address.startsWith("169.254.") && item.netmask !== "255.255.255.255"
  );
  if (options.interfaceAddress && !adapters.some(item => item.address === options.interfaceAddress)) {
    throw new AppError("INVALID_INTERFACE", "The discovery interface is not an active local IPv4 address", 503);
  }
  const selected = options.interfaceAddress ? adapters.filter(item => item.address === options.interfaceAddress) : adapters;
  const targets = options.broadcastAddresses?.length
    ? options.broadcastAddresses
    : selected.map(item => broadcastAddress(item.address, item.netmask));
  if (!targets.length) throw new AppError("NO_LAN_INTERFACE", "No usable IPv4 LAN adapter was found", 503);
  for (const target of targets) {
    if (!net.isIPv4(target)) throw new AppError("INVALID_CONFIG", "Invalid discovery broadcast address");
    if (options.interfaceAddress && target !== "255.255.255.255" &&
      !selected.some(item => broadcastAddress(item.address, item.netmask) === target)) {
      throw new AppError("INVALID_CONFIG", "Broadcast address does not match the selected interface");
    }
  }
  return [...new Set(targets)];
}
function parseReply(message, sender, port = 9027) {
  if (sender.port !== port || !net.isIPv4(sender.address) || message.length > 512) return null;
  const firstOctet = Number(sender.address.split(".")[0]);
  if (firstOctet === 0 || firstOctet === 127 || firstOctet >= 224) return null;
  const parts = /^([A-Za-z0-9_-]+)_([A-Za-z0-9.-]+):([A-Za-z0-9_-]{1,128})$/.exec(message.toString("utf8").trim());
  if (!parts) return null;
  return { id: parts[3], model: parts[1], version: parts[2], ip: sender.address };
}

function discoverRobots(options = {}) {
  return new Promise((resolve, reject) => {
    let targets;
    try { targets = discoveryTargets(options, options.interfaces); }
    catch (error) { reject(error); return; }
    const socket = (options.createSocket || dgram.createSocket)("udp4");
    const port = options.port || 9027;
    const timeoutMs = options.timeoutMs || 3000;
    const robots = new Map();
    const timers = [];
    let complete = false;
    let successfulSends = 0;
    let lastSendError;
    function finish(error) {
      if (complete) return;
      complete = true;
      timers.forEach(clearTimeout);
      try { socket.close(); } catch {}
      if (error) reject(error);
      else resolve([...robots.values()]);
    }
    socket.on("message", (message, sender) => {
      if (complete) return;
      const robot = parseReply(message, sender, port);
      // Preserve duplicate IDs at different addresses for conflict detection.
      if (robot) robots.set(robot.id + "@" + robot.ip, robot);
    });
    socket.on("error", error => finish(new AppError("DISCOVERY_FAILED", error.message, 503)));
    timers.push(setTimeout(() => {
      if (!successfulSends && lastSendError) {
        finish(new AppError("DISCOVERY_FAILED", lastSendError.message, 503));
      } else finish();
    }, timeoutMs));
    function send() {
      if (complete) return;
      for (const target of targets) {
        try {
          socket.send(PAYLOAD, port, target, error => {
            if (error) lastSendError = error;
            else successfulSends += 1;
          });
        } catch (error) { lastSendError = error; }
      }
    }
    try {
      socket.bind(0, options.interfaceAddress || "0.0.0.0", () => {
        if (complete) return;
        try {
          socket.setBroadcast(true);
          send();
          for (const delay of [500, 1000]) {
            if (delay < timeoutMs) timers.push(setTimeout(send, delay));
          }
        } catch (error) { finish(new AppError("DISCOVERY_FAILED", error.message, 503)); }
      });
    } catch (error) { finish(new AppError("DISCOVERY_FAILED", error.message, 503)); }
  });
}

module.exports = { discoverRobots, discoveryTargets, broadcastAddress, parseReply, PAYLOAD };
