const fs = require("node:fs");
const path = require("node:path");
const { loadConfig } = require("./config.cjs");
const createWebServer = require("./server.cjs");
const { createRobotApi } = require("./clients/robotApi.cjs");
const { discoverRobots } = require("./clients/discovery.cjs");
const { createRobotRepository } = require("./repositories/robotRepository.cjs");
const { createRobotService } = require("./services/robotService.cjs");
const { createCommandService } = require("./services/commandService.cjs");
const { createRoutes } = require("./http/routes.cjs");
const { createManualMovementService } = require('./services/manualMovementService.cjs');
const { createRobotProgramService } = require('./services/robotProgramService.cjs');
const { createControlService } = require('./services/controlService.cjs');
const { createServoStatusService } = require('./services/servoStatusService.cjs');
const { createBallCandidateService } = require('./services/ballCandidateService.cjs');

function createApplication(options = {}) {
  const config = options.config || loadConfig();
  const repository = options.repository || createRobotRepository({ ttlMs: config.robotTtlMs });
  const callRobot = options.callRobot || createRobotApi({ port: config.robotApiPort, timeoutMs: config.rpcTimeoutMs });
  const discover = options.discover || (() => discoverRobots({
    port: config.discoveryPort,
    timeoutMs: config.discoveryTimeoutMs,
    broadcastAddresses: config.broadcastAddresses,
    interfaceAddress: config.interfaceAddress
  }));
  const robotService = createRobotService({ repository, discover });
  const commandService = createCommandService({ repository, callRobot, rpcTimeoutMs: config.rpcTimeoutMs });
  const traceFile = config.movementTracePath ? fs.createWriteStream(config.movementTracePath, { flags: "a" }) : null;
  const trace = traceFile ? event => traceFile.write(JSON.stringify(event) + "\n") : null;
  const manualMovement = createManualMovementService({ commandService, trace });
  const programService = options.programService || createRobotProgramService({ config, repository });
  const controlService = createControlService({ commandService, manualMovement, programService });
  const servoStatus = createServoStatusService({ commandService });
  // Mode 2 Find ball: one camera snapshot, decoded and searched here (read-only).
  const ballCandidates = options.ballCandidates || createBallCandidateService({
    repository, cameraPort: config.cameraStreamPort, timeoutMs: config.snapshotTimeoutMs, ...(options.fetchSnapshot ? { fetchImpl: options.fetchSnapshot } : {})
  });
  const server = createWebServer(createRoutes({
    config, repository, robotService, commandService, manualMovement, programService, controlService, servoStatus, ballCandidates,
    publicDirectory: path.join(__dirname, "../../frontend/public")
  }));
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
    await manualMovement.close();
    traceFile?.end();
    if (server.listening) await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await robotService.waitForScan();
  }
  return { config, server, repository, robotService, commandService, start, close };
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
