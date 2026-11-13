// Explicit live integration test for API V2 mode sessions.
//
// This bypasses UDP discovery only for this short-lived process. The supplied
// robot is registered in memory, Mode 1 Manual PC is started, its authoritative
// Pi state is checked, and the mode is stopped again. No movement command is
// sent. The normal application and its persistent configuration are untouched.

const net = require('node:net');

const address = process.env.ROBOT_ADDRESS;
const robotId = process.env.ROBOT_ID;
const inputMethod = process.env.MODE_INPUT_METHOD || 'manual_pc';
if (!net.isIPv4(address || '')) throw new Error('Set ROBOT_ADDRESS to the robot IPv4 address');
if (!/^[A-Za-z0-9_-]{1,128}$/.test(robotId || '')) throw new Error('Set ROBOT_ID to the discovery robot ID');
if (!['manual_pc', 'gamepad'].includes(inputMethod)) throw new Error('MODE_INPUT_METHOD must be manual_pc or gamepad');

process.env.HOST = '127.0.0.1';
process.env.PORT = '0';
process.env.SCAN_INTERVAL_MS = '0';
process.env.V2_ENABLED = 'true';
process.env.V2_API_TOKEN = 'mode-session-live-smoke-token-only';
process.env.V2_DB_PATH = ':memory:';

const { createApplication } = require('../src/app.cjs');

const terminal = new Set(['succeeded', 'failed', 'outcome_unknown', 'cancelled', 'rejected']);

async function json(response, step = 'request') {
  const body = await response.json().catch(() => null);
  if (!response.ok) throw new Error(`${step}: ${response.status} ${body?.error?.code || body?.code || 'HTTP_ERROR'}: ${body?.error?.message || body?.title || 'Request failed'}`);
  return body;
}

async function waitForCommand(base, headers, id) {
  const deadline = Date.now() + 45000;
  while (Date.now() < deadline) {
    const command = (await json(await fetch(`${base}/api/v2/robots/${robotId}/commands/${id}`, { headers }), 'poll command')).data;
    if (!command || command.id !== id) throw new Error(`poll command: gateway returned the wrong command`);
    if (terminal.has(command.state)) return command;
    await new Promise(resolve => setTimeout(resolve, 400));
  }
  throw new Error(`Command ${id} did not become terminal in time`);
}

async function main() {
  const app = createApplication({
    discover: async () => [{ id: robotId, model: 'RCSABOTPRO', version: 'live-smoke', ip: address }]
  });
  let started = false;
  let modeMayBeRunning = false;
  let base;
  let headers;
  let path;
  try {
    const listening = await app.start();
    started = true;
    await app.robotService.discoverAndSaveRobots({ address });
    base = `http://127.0.0.1:${listening.port}`;
    headers = { Authorization: `Bearer ${process.env.V2_API_TOKEN}` };
    path = `${base}/api/v2/robots/${robotId}/mode-session`;

    const before = (await json(await fetch(path, { headers }), 'read initial mode session')).data;
    const admittedStart = (await json(await fetch(path, {
      method: 'PUT',
      headers: { ...headers, 'Content-Type': 'application/json', 'Idempotency-Key': `mode-live-${Date.now()}-start` },
      body: JSON.stringify({ mode_id: 1, input_method: inputMethod })
    }), 'admit mode start')).data;
    modeMayBeRunning = true;
    const start = await waitForCommand(base, headers, admittedStart.id);
    const active = (await json(await fetch(path, { headers }), 'read active mode session')).data;

    const admittedStop = (await json(await fetch(path, { method: 'DELETE', headers }), 'admit mode stop')).data;
    const stop = await waitForCommand(base, headers, admittedStop.id);
    const idle = (await json(await fetch(path, { headers }), 'read idle mode session')).data;
    modeMayBeRunning = false;

    const passed = start.state === 'succeeded' && start.outcome === 'executed'
      && active.phase === 'active' && active.running === true && active.loaded_mode_id === 1
      && stop.state === 'succeeded' && stop.outcome === 'executed'
      && idle.phase === 'idle' && idle.running === false && idle.loaded_mode_id === null;
    console.log(JSON.stringify({ passed, input_method: inputMethod, before, start: { state: start.state, outcome: start.outcome }, active,
      stop: { state: stop.state, outcome: stop.outcome }, idle }, null, 2));
    if (!passed) process.exitCode = 1;
  } finally {
    // If anything failed after the PUT may have left this process, make one
    // best-effort V2 Stop before closing the temporary gateway. Never resend
    // the Start.
    if (modeMayBeRunning && base && headers && path) {
      try {
        const admitted = (await json(await fetch(path, { method: 'DELETE', headers }), 'cleanup mode stop')).data;
        await waitForCommand(base, headers, admitted.id);
      } catch (error) {
        console.error('MODE_SESSION_LIVE_SMOKE_CLEANUP_UNCONFIRMED', error.message);
      }
    }
    if (started) await app.close();
  }
}

main().catch(error => {
  console.error('MODE_SESSION_LIVE_SMOKE_FAILED', error.message);
  process.exitCode = 1;
});
