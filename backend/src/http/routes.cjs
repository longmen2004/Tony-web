const fs = require("node:fs/promises");
const path = require("node:path");
const commands = require("../domain/commands/index.cjs");
const { AppError } = require("../domain/errors.cjs");
const { createV2Routes } = require('./v2Routes.cjs');

function readJson(request, limit, optional = false) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let failed = false;
    request.on("error", reject);
    request.on("aborted", () => reject(new AppError("REQUEST_ABORTED", "Request was interrupted")));
    request.on("data", chunk => {
      size += chunk.length;
      if (size > limit) {
        failed = true;
        reject(new AppError("BODY_TOO_LARGE", "Request body is too large", 413));
      } else if (!failed) chunks.push(chunk);
    });
    request.on("end", () => {
      if (failed) return;
      if (!size && optional) { resolve({}); return; }
      if (!/^application\/json(?:\s*;|$)/i.test(request.headers["content-type"] || "")) {
        reject(new AppError("UNSUPPORTED_MEDIA_TYPE", "Use Content-Type: application/json", 415));
        return;
      }
      try {
        const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        if (!value || Array.isArray(value) || typeof value !== "object") throw new Error();
        resolve(value);
      } catch { reject(new AppError("INVALID_JSON", "Body must be a JSON object")); }
    });
  });
}

function createRoutes({ config, repository, robotService, commandService, manualMovement, programService, controlService, servoStatus, ballCandidates, v2Compatibility, v2CommandStore, v2BrowserSessions = null, publicDirectory }) {
  const startedAt = Date.now();
  const handleV2 = createV2Routes({
    config, repository, compatibility: v2Compatibility, commandStore: v2CommandStore,
    controlService, servoStatus, manualMovement, readJson, browserSessions: v2BrowserSessions
  });
  const assets = {
    "/": ["index.html", "text/html; charset=utf-8"],
    "/index.html": ["index.html", "text/html; charset=utf-8"],
    "/robots.html": ["index.html", "text/html; charset=utf-8"],
    "/motion.html": ["index.html", "text/html; charset=utf-8"],
    "/controls.html": ["index.html", "text/html; charset=utf-8"],
    "/control": ["index.html", "text/html; charset=utf-8"],
    "/actions": ["index.html", "text/html; charset=utf-8"],
    "/actions/pose-designer": ["index.html", "text/html; charset=utf-8"],
    "/vision": ["index.html", "text/html; charset=utf-8"],
    "/settings": ["index.html", "text/html; charset=utf-8"],
    "/settings/imu-calibration": ["index.html", "text/html; charset=utf-8"],
    "/settings/joint-calibration": ["index.html", "text/html; charset=utf-8"],
    "/settings/stand-pitch-calibration": ["index.html", "text/html; charset=utf-8"],
    "/settings/servo-setup": ["index.html", "text/html; charset=utf-8"],
    "/settings/board-connection": ["index.html", "text/html; charset=utf-8"],
    "/settings/camera": ["index.html", "text/html; charset=utf-8"],
    "/status": ["index.html", "text/html; charset=utf-8"],
    "/status/joint-test": ["index.html", "text/html; charset=utf-8"],
    "/status/set-id": ["index.html", "text/html; charset=utf-8"],
    "/status/servo-count": ["index.html", "text/html; charset=utf-8"],
    "/Style.css": ["Style.css", "text/css; charset=utf-8"],
    "/pageStyle.css": ["Style.css", "text/css; charset=utf-8"],
    "/app.js": ["app.js", "text/javascript; charset=utf-8"],
    "/ui-core.mjs": ["ui-core.mjs", "text/javascript; charset=utf-8"],
    "/views.mjs": ["views.mjs", "text/javascript; charset=utf-8"],
    "/demo.mjs": ["demo.mjs", "text/javascript; charset=utf-8"],
    "/demo-recovery.mjs": ["demo-recovery.mjs", "text/javascript; charset=utf-8"],
    "/demo-timing.mjs": ["demo-timing.mjs", "text/javascript; charset=utf-8"],
    "/tokens.css": ["tokens.css", "text/css; charset=utf-8"],
    "/control.css": ["control.css", "text/css; charset=utf-8"],
    "/status.css": ["status.css", "text/css; charset=utf-8"],
    "/pose-designer.css": ["pose-designer.css", "text/css; charset=utf-8"],
    "/studio.css": ["studio.css", "text/css; charset=utf-8"],
    "/mark.svg": ["mark.svg", "image/svg+xml"],
    "/robot-studio.svg": ["robot-studio.svg", "image/svg+xml"],
    "/robot.svg": ["robot.svg", "image/svg+xml"],
    // Robot photos for the guided IMU calibration (components/imu-calibration.mjs).
    "/imag/robot_front.jpg": ["imag/robot_front.jpg", "image/jpeg"],
    "/imag/robot_back.jpg": ["imag/robot_back.jpg", "image/jpeg"],
    "/imag/robot_left.jpg": ["imag/robot_left.jpg", "image/jpeg"],
    "/imag/robot_right.jpg": ["imag/robot_right.jpg", "image/jpeg"],
    // Settings → Board connection: controller board photos.
    "/imag/boards/hiwonder-bus-servo-controller.jpg": ["imag/boards/hiwonder-bus-servo-controller.jpg", "image/jpeg"],
    "/imag/boards/hiwonder-rasadapter.jpg": ["imag/boards/hiwonder-rasadapter.jpg", "image/jpeg"],
    "/imag/boards/waveshare-bus-servo-adapter-a.jpg": ["imag/boards/waveshare-bus-servo-adapter-a.jpg", "image/jpeg"]
  };
  // Explicit module list: serve the frontend's files without exposing other folders.
  const frontendModules = [
    'pages/overview.mjs', 'pages/control.mjs', 'pages/actions.mjs',
    'pages/vision.mjs', 'pages/settings.mjs',
    'components/robot-stage.mjs', 'components/activity-list.mjs',
    'shared/view-helpers.mjs', 'shared/connection-notice.mjs',
    'components/control-camera.mjs', 'controls/held-movement.mjs',
    'controls/modes.mjs', 'controls/head-control.mjs', 'controls/mode-controller.mjs',
    'components/mode-settings.mjs', 'controls/movement-timing.mjs',
    'components/imu-calibration.mjs', 'components/joint-calibration.mjs', 'components/stand-pitch-calibration.mjs', 'components/imu-validation.mjs',
    'controls/recovery-monitor.mjs', 'components/recovery-status.mjs', 'components/recovery-panel.mjs', 'components/feedback-panel.mjs',
    // Status page, servo setup, board connection and per-action durations.
    'pages/status.mjs', 'components/servo-diagram.mjs', 'components/servo-setup.mjs', 'components/board-communication.mjs',
    'controls/board-choice.mjs', 'components/board-select.mjs',
    'controls/servo-workspace.mjs', 'components/servo-workspace.mjs',
    'components/action-timing.mjs', 'controls/motion-quiet.mjs', 'controls/servo-status.mjs', 'controls/servo-setup.mjs', 'controls/action-timing.mjs',
    // Settings → Camera source (USB / CSI) and preview close.
    'components/camera-settings.mjs', 'controls/camera-settings.mjs', 'controls/vision-studio.mjs',
    // Actions → Sequence (redesign 2026-11) & Custom Actions Explorer folders.
    'controls/sequence.mjs', 'components/sequence-panel.mjs', 'controls/custom-folders.mjs',
    // Control → Mode 1 custom keyboard action bindings & Mode 2 ball selection.
    'controls/control-keybinds.mjs', 'controls/gamepad-binds.mjs', 'controls/ball-selection.mjs',
    // Control → Mode 3 Gesture control guide.
    'components/gesture-control.mjs',
    // Control → Mode 4 Line following panel and line selection.
    'components/line-following.mjs', 'controls/line-selection.mjs',
    // Control → Mode 6 Face detection panel.
    'components/face-detection.mjs',
    // Control → Mode 7 AprilTag detection panel.
    'components/apriltag-detection.mjs',
    // Control → Mode 8 Autonomous Transport panel.
    'components/transport.mjs',
    // Actions & dance → Pose Designer (shared joint names come from the Status mapping).
    'shared/servo-joints.mjs', 'controls/pose-designer.mjs', 'components/joint-move-table.mjs', 'components/pose-designer.mjs',
    // API V2 browser client (robot list, Stop (hold)), browser session Settings
    // controls and the sidebar status line.
    'v2/bridge.mjs', 'v2/host.mjs', 'v2/http-client.mjs', 'v2/event-transport.mjs', 'v2/robot-store.mjs',
    'v2/session-controller.mjs', 'v2/session-preference.mjs',
    'controls/global-stop.mjs', 'components/v2-status.mjs', 'components/api-session.mjs'
  ];
  for (const file of frontendModules) {
    assets['/' + file] = [file, 'text/javascript; charset=utf-8'];
  }
  return async function handle(request, response) {
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("Referrer-Policy", "no-referrer");
    response.setHeader("Content-Security-Policy", "default-src 'self'; img-src 'self' http: https: blob:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'");
    function json(status, value) {
      response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
      response.end(request.method === "HEAD" ? undefined : JSON.stringify(value));
    }
    function allow(methods) {
      const method = request.method === "HEAD" ? "GET" : request.method;
      if (!methods.includes(method)) {
        response.setHeader("Allow", methods.join(", "));
        throw new AppError("METHOD_NOT_ALLOWED", "Method not allowed", 405);
      }
    }
    try {
      const origin = request.headers.origin;
      const ownOrigin = "http://" + request.headers.host;
      // A configured V2 browser origin (e.g. the https origin of a TLS proxy) is
      // let through for /api/v2 only; V2 then checks it exactly itself. V1
      // origin handling is unchanged.
      const v2BrowserOrigin = v2BrowserSessions !== null && v2BrowserSessions.originAllowed(origin) &&
        /^\/api\/v2(?:[/?]|$)/.test(request.url || '');
      if (origin && origin !== ownOrigin && origin !== config.frontendOrigin && !v2BrowserOrigin) {
        throw new AppError("ORIGIN_NOT_ALLOWED", "Origin is not allowed", 403);
      }
      if (origin && origin === config.frontendOrigin) {
        response.setHeader("Access-Control-Allow-Origin", origin);
        response.setHeader("Vary", "Origin");
      }
      if (request.method === "OPTIONS") {
        response.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
        response.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type, Idempotency-Key, If-Match");
        response.writeHead(204);
        response.end();
        return;
      }
      const url = new URL(request.url, "http://localhost");
      const pathname = url.pathname;
      if (await handleV2(request, response, url)) return;
      // The old Sensors page moved to Settings → IMU Calibration.
      if (pathname === "/sensors" || pathname === "/sensors/") {
        allow(["GET"]);
        response.writeHead(302, { Location: "/settings/imu-calibration" });
        response.end();
        return;
      }
      if (Object.hasOwn(assets, pathname)) {
        allow(["GET"]);
        const [name, type] = assets[pathname];
        const content = await fs.readFile(path.join(publicDirectory, name));
        response.writeHead(200, { "Content-Type": type });
        response.end(request.method === "HEAD" ? undefined : content);
        return;
      }
      if (pathname === "/api/health") {
        allow(["GET"]);
        json(200, {
          status: "ok", uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000), commands: Object.keys(commands).length,
          // Present only with V2_BROWSER_AUTO_LOCALHOST=true: tells the page it may
          // ask for a localhost browser session. A boolean only, never a credential.
          ...(v2BrowserSessions?.autoLocalhost ? { v2BrowserAutoSession: true } : {})
        });
        return;
      }
      if (pathname === "/api/commands") {
        allow(["GET"]);
        const entries = Object.entries(commands).map(([method, definition]) => ({ method, ...definition }));
        json(200, { commands: entries });
        return;
      }
      if (pathname === "/api/robots" || pathname === "/api/state") {
        allow(["GET"]);
        json(200, { robots: repository.getAllRobots(), discovery: robotService.getState() });
        return;
      }
      if (pathname === "/api/discover" || pathname === "/discover") {
        allow(pathname === "/discover" ? ["GET"] : ["POST"]);
        let scan = {};
        if (request.method === "POST") {
          const body = await readJson(request, config.maxBodyBytes, true);
          const keys = Object.keys(body);
          if (keys.length && !(keys.length === 1 && keys[0] === "address")) throw new AppError("INVALID_PARAMS", "Discovery accepts only an optional address");
          if (keys.length) {
            if (!privateIPv4(body.address)) throw new AppError("INVALID_PARAMS", "Address must be a private IPv4 address (10.x, 172.16–31.x or 192.168.x)");
            scan = { address: body.address };
          }
        }
        const robots = await robotService.discoverAndSaveRobots(scan);
        const value = { robots, discovery: robotService.getState() };
        if (pathname === "/discover") value.ips = robots.filter(robot => robot.online && robot.status !== "conflict").map(robot => robot.ip);
        json(200, value);
        return;
      }
      const match = /^\/api\/robots\/([^/]+)(?:\/(commands|health|manual-movement|movement-timing|control|program-status|servo-status|servo-setup|ball-candidate|snapshot))?$/.exec(pathname);
      if (match) {
        let id;
        try { id = decodeURIComponent(match[1]); } catch { throw new AppError("INVALID_ROBOT_ID", "Invalid robot ID"); }
        if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) throw new AppError("INVALID_ROBOT_ID", "Invalid robot ID");
        if (match[2] === 'program-status') {
          allow(['GET']);
          json(200, await programService.run(id, 'status'));
        } else if (match[2] === 'control') {
          allow(['POST']);
          repository.requireRobot(id);
          json(200, await controlService.handle(id, await readJson(request, config.maxBodyBytes)));
        } else if (match[2] === 'servo-status') {
          // Measured positions for the Status page: batched, never overlapping.
          allow(['POST']);
          repository.requireRobot(id);
          const body = await readJson(request, config.maxBodyBytes);
          if (Object.keys(body).some(key => key !== 'ids')) throw new AppError('INVALID_PARAMS', 'Only ids is accepted');
          manualMovement.checkBusRead(id, 'GetBusServosPulse'); // same servo bus as the gait
          json(200, await servoStatus.readPositions(id, body.ids));
        } else if (match[2] === 'ball-candidate') {
          // Mode 2 Automatic: read-only color search in one camera snapshot. Body { color }.
          // Sends no robot command and does not take the movement/write lock.
          allow(['POST']);
          json(200, await ballCandidates.find(id, await readJson(request, config.maxBodyBytes)));
        } else if (match[2] === 'snapshot') {
          // Vision Studio: read-only JPEG snapshot proxy from the robot's camera server.
          allow(['GET']);
          repository.requireRobot(id);
          const bytes = await ballCandidates.snapshot(id);
          response.writeHead(200, {
            'Content-Type': 'image/jpeg',
            'Content-Length': bytes.length,
            'Cache-Control': 'no-store'
          });
          response.end(bytes);
        } else if (match[2] === 'servo-setup') {
          // Isolated single-servo diagnostic and ID change (USB + confirmation checked here).
          allow(['POST']);
          repository.requireRobot(id);
          json(200, await servoStatus.setup(id, await readJson(request, config.maxBodyBytes)));
        } else if (match[2] === 'movement-timing') {
          // Save Slow/Normal/Fast multipliers: stops movement and waits for idle first.
          allow(['POST']);
          repository.requireRobot(id);
          const body = await readJson(request, config.maxBodyBytes);
          if (Object.keys(body).some(key => key !== 'profiles')) throw new AppError('INVALID_PARAMS', 'Only profiles is accepted');
          json(200, await manualMovement.saveTiming(id, body.profiles));
        } else if (match[2] === 'manual-movement') {
          allow(['POST']);
          repository.requireRobot(id);
          json(200, await manualMovement.handle(id, await readJson(request, config.maxBodyBytes)));
        } else if (match[2] === "commands") {
          allow(["POST"]);
          const body = await readJson(request, config.maxBodyBytes);
          if (Object.keys(body).some(key => !["method", "params"].includes(key))) {
            throw new AppError("INVALID_PARAMS", "Only method and params are accepted");
          }
          // Some methods need the checks of their own route (see routeOnly in the catalog).
          const routeOnly = typeof body.method === "string" && Object.hasOwn(commands, body.method) && commands[body.method].routeOnly;
          if (routeOnly) throw new AppError("USE_DEDICATED_ROUTE", body.method + " is only available through /api/robots/:id/" + routeOnly);
          manualMovement.checkBusRead(id, body.method); // joint reads wait while a key walks
          const result = await commandService.sendCommand(id, body.method, body.params === undefined ? [] : body.params);
          json(200, { robotId: id, method: body.method, result });
        } else if (match[2] === "health") {
          allow(["GET"]);
          json(200, { robotId: id, ...await commandService.checkHealth(id) });
        } else {
          allow(["GET"]);
          const robot = repository.getRobot(id);
          if (!robot) throw new AppError("ROBOT_NOT_FOUND", "Robot not found", 404);
          json(200, { robot });
        }
        return;
      }
      throw new AppError("NOT_FOUND", "Route not found", 404);
    } catch (error) {
      if (response.destroyed || response.headersSent) return;
      const known = error instanceof AppError;
      const value = { error: {
        code: known ? error.code : "INTERNAL_ERROR",
        message: known ? error.message : "Internal server error"
      } };
      if (known && error.details !== undefined) value.error.details = error.details;
      json(known ? error.status : 500, value);
    }
  };
}

// Private LAN addresses only (RFC 1918): the gateway never probes public hosts.
function privateIPv4(value) {
  if (typeof value !== "string" || !/^\d{1,3}(\.\d{1,3}){3}$/.test(value)) return false;
  const p = value.split(".").map(Number);
  if (p.some(n => n > 255)) return false;
  if (p[3] === 0 || p[3] === 255) return false;
  return p[0] === 10 || (p[0] === 172 && p[1] >= 16 && p[1] <= 31) || (p[0] === 192 && p[1] === 168);
}
module.exports = { createRoutes, readJson };
