// Live walking probe. READ-ONLY: it only calls GetPCMovementStatus and never moves the robot.
//
//   node backend/scripts/walk-probe.cjs <robot-ip> [interval-ms]
//
// Run it in a second terminal, then hold W in the website. Every change of the Pi's
// movement state (active / phase / direction / error / token) is printed with the time
// since the previous change, so you can see whether the Pi itself ends the walk while
// the key is still held (lease lapse, "renewal_timeout", error) or keeps reporting
// "walking" while the robot visibly pauses (then the pause is inside the Pi's gait player,
// not in the website). Slow status replies are printed too. Ctrl+C prints a summary.
const { createRobotApi } = require("../src/clients/robotApi.cjs");

const ip = process.argv[2];
const intervalMs = Number(process.argv[3] || 150);
if (!ip || !Number.isInteger(intervalMs) || intervalMs < 50) {
  console.error("Usage: node backend/scripts/walk-probe.cjs <robot-ip> [interval-ms >= 50]");
  process.exit(2);
}
const callRobot = createRobotApi({ timeoutMs: 2000 });
const started = Date.now();
const t = () => ((Date.now() - started) / 1000).toFixed(2).padStart(8) + "s";
const summary = { polls: 0, failures: 0, maxRpcMs: 0, slowReplies: 0, changes: 0 };
let previous = null, changedAt = Date.now(), stopping = false;

// Only the fields that describe the walk; lease/profiles are printed but not compared.
const key = s => JSON.stringify([s?.active, s?.phase, s?.direction, s?.speed, s?.error, s?.token]);

async function poll() {
  const sent = Date.now();
  try {
    const raw = await callRobot(ip, "GetPCMovementStatus", []);
    const ms = Date.now() - sent;
    summary.polls++; summary.maxRpcMs = Math.max(summary.maxRpcMs, ms);
    if (ms > 300) { summary.slowReplies++; console.log(`${t()}  slow status reply: ${ms} ms`); }
    const status = Array.isArray(raw) && typeof raw[0] === "boolean" ? raw[1] : raw;
    if (key(status) !== key(previous)) {
      const held = Date.now() - changedAt;
      changedAt = Date.now(); summary.changes++;
      const { active, phase, direction, speed, error, lease_ms, ...rest } = status || {};
      console.log(`${t()}  active=${active} phase=${phase} direction=${direction} speed=${speed} error=${error ?? null} lease_ms=${lease_ms}  (previous state lasted ${held} ms)`);
      const extra = Object.keys(rest).filter(name => name !== "profiles");
      if (extra.length) console.log(`          other fields: ${JSON.stringify(Object.fromEntries(extra.map(name => [name, rest[name]])))}`);
      previous = status;
    }
  } catch (error) {
    summary.failures++;
    console.log(`${t()}  status request failed after ${Date.now() - sent} ms: ${error.code || error.name} ${error.message}`);
  }
}

async function loop() {
  console.log(`Polling GetPCMovementStatus on ${ip} every ${intervalMs} ms (read-only). Ctrl+C to finish.`);
  while (!stopping) {
    const begun = Date.now();
    await poll();
    await new Promise(resolve => setTimeout(resolve, Math.max(0, intervalMs - (Date.now() - begun))));
  }
}

process.once("SIGINT", () => {
  stopping = true;
  console.log("\nSummary:", JSON.stringify(summary));
  process.exit(0);
});
loop();
