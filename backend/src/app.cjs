const fs = require("node:fs");
const path = require("node:path");
const { loadConfig } = require("./config.cjs");
const createWebServer = require("./server.cjs");
const { createRobotApi } = require("./clients/robotApi.cjs");
const { discoverRobots } = require("./clients/discovery.cjs");
const { withIdentityFallback } = require("./clients/identityProbe.cjs");
const { createRobotRepository } = require("./repositories/robotRepository.cjs");
const { createRobotService } = require("./services/robotService.cjs");
const { createCommandService } = require("./services/commandService.cjs");
const { createRoutes } = require("./http/routes.cjs");
const { createManualMovementService } = require('./services/manualMovementService.cjs');
const { createRobotProgramService } = require('./services/robotProgramService.cjs');
const { createControlService } = require('./services/controlService.cjs');
const { createServoStatusService } = require('./services/servoStatusService.cjs');
const { createBallCandidateService } = require('./services/ballCandidateService.cjs');
const { createV2CompatibilityService } = require('./services/v2CompatibilityService.cjs');
const { createV2CommandStore } = require('./services/v2CommandStore.cjs');

function createApplication(options = {}) {
  const config = options.config || loadConfig();
  const repository = options.repository || createRobotRepository({ ttlMs: config.robotTtlMs });
  const callRobot = options.callRobot || createRobotApi({ port: config.robotApiPort, timeoutMs: config.rpcTimeoutMs });
  // "Add by address" (Connect page) sends the same discovery packet to one private IPv4
  // address instead of the LAN broadcast; the robot's own reply identifies it.
  // When UDP gets no reply from that address, the read-only GetRobotIdentity
  // JSON-RPC call is tried instead (see clients/identityProbe.cjs).
  // options.discover replaces the whole discovery step (fallback included);
  // options.discoverUdp replaces only the UDP part, so tests keep the real fallback.
  const discoverUdp = options.discoverUdp || ((scan = {}) => discoverRobots({
    port: config.discoveryPort,
    timeoutMs: config.discoveryTimeoutMs,
    broadcastAddresses: scan.address ? [scan.address] : config.broadcastAddresses,
    interfaceAddress: scan.address ? undefined : config.interfaceAddress
  }));
  const discover = options.discover || withIdentityFallback({
    discoverUdp,
    callRobot,
    timeoutMs: config.identityProbeTimeoutMs
  });
  const robotService = createRobotService({ repository, discover });
  const commandService = createCommandService({ repository, callRobot, rpcTimeoutMs: config.rpcTimeoutMs });
  const traceFile = config.movementTracePath ? fs.createWriteStream(config.movementTracePath, { flags: "a" }) : null;
  const trace = traceFile ? event => traceFile.write(JSON.stringify(event) + "\n") : null;
  const manualMovement = createManualMovementService({ commandService, trace });
  const programService = options.programService || createRobotProgramService({ config, repository });
  const controlService = options.controlService || createControlService({ commandService, manualMovement, programService });
  const servoStatus = createServoStatusService({ commandService });
  const v2Compatibility = createV2CompatibilityService({ repository, commandService });
  // Opened only when V2 is enabled, so V1-only deployments never create or lock
  // the database file.
  const v2CommandStore = options.v2CommandStore || (config.v2Enabled
    ? createV2CommandStore({
      databasePath: config.v2DatabasePath,
      busyTimeoutMs: config.v2DbBusyTimeoutMs,
      eventReplayLimit: config.v2EventReplayLimit
    })
    : null);
  // Phase 3 browser sessions for the V2 HTTP API: created only when explicitly
  // enabled (config refuses it without V2_ENABLED), otherwise completely dark.
  const v2BrowserSessions = config.v2Enabled && config.v2BrowserSessionsEnabled
    ? require('./services/v2BrowserSessions.cjs').createV2BrowserSessions({ config, ...(options.clock ? { now: options.clock } : {}) })
    : null;
  // Mode 2 Find ball: one camera snapshot, decoded and searched here (read-only).
  const ballCandidates = options.ballCandidates || createBallCandidateService({
    repository, cameraPort: config.cameraStreamPort, timeoutMs: config.snapshotTimeoutMs, ...(options.fetchSnapshot ? { fetchImpl: options.fetchSnapshot } : {})
  });
  const server = createWebServer(createRoutes({
    config, repository, robotService, commandService, manualMovement, programService, controlService, servoStatus, ballCandidates, v2Compatibility, v2CommandStore, v2BrowserSessions,
    publicDirectory: path.join(__dirname, "../../frontend/public")
  }));
  // V2 WebSocket events. With V2 disabled no upgrade listener is attached and
  // the `ws` package is never loaded, so the feature is completely dark.
  const v2Events = config.v2Enabled && v2CommandStore
    ? require('./http/v2Events.cjs').createV2EventStream({
      config, repository, compatibility: v2Compatibility, commandStore: v2CommandStore,
      // null unless browser sessions are enabled: cookies are then ignored.
      browserSessions: v2BrowserSessions
    })
    : null;
  if (v2Events) server.on('upgrade', v2Events.handleUpgrade);
  let scanTimer;
  async function start() {
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(config.port, config.host, () => {
        server.removeListener("error", reject);
        resolve();
      });
    });
    if (config.scanIntervalMs > 0) {
      const scan = () => robotService.discoverAndSaveRobots().catch(() => {});
      scan();
      scanTimer = setInterval(scan, config.scanIntervalMs);
      scanTimer.unref();
    }
    return server.address();
  }
  async function close() {
    clearInterval(scanTimer);
    // First: stop admitting event clients and close open streams (1001) so the
    // HTTP server is not held open by upgraded sockets.
    await v2Events?.close();
    // Revoke every browser session and stop the cleanup timer.
    v2BrowserSessions?.close();
    await manualMovement.close();
    traceFile?.end();
    if (server.listening) await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await robotService.waitForScan();
    // Last: lets in-flight V2 commands record their outcome (bounded wait).
    await v2CommandStore?.close();
  }
  return { config, server, repository, robotService, commandService, v2Compatibility, v2CommandStore, v2Events, v2BrowserSessions, start, close };
}

if (require.main === module) {
  let app;
  try { app = createApplication(); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
  if (app) {
    app.start().then(address => {
      console.log("RCSABOT backend: http://" + app.config.host + ":" + address.port);
    }).catch(error => {
      console.error("Cannot start backend:", error.message);
      process.exitCode = 1;
    });
    let stopping = false;
    const stop = async () => {
      if (stopping) return;
      stopping = true;
      await app.close();
    };
    for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => stop().catch(error => {
      console.error(error.message);
      process.exitCode = 1;
    }));
  }
}

module.exports = { createApplication };
