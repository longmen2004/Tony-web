const crypto = require('node:crypto');
const net = require('node:net');
const { AppError } = require('../domain/errors.cjs');

const problemCodes = {
  ROBOT_NOT_FOUND: 'robot_not_found',
  ROBOT_STALE: 'presence_stale',
  IDENTITY_CONFLICT: 'identity_conflict',
  INVALID_ROBOT_ID: 'invalid_request',
  METHOD_NOT_ALLOWED: 'invalid_request',
  INVALID_ROBOT_RESPONSE: 'outcome_unknown',
  ROBOT_UNREACHABLE: 'robot_unreachable'
};

function authorized(request, token) {
  const value = request.headers.authorization || '';
  if (!value.startsWith('Bearer ')) return false;
  const supplied = Buffer.from(value.slice(7), 'utf8');
  const expected = Buffer.from(token, 'utf8');
  return supplied.length === expected.length && crypto.timingSafeEqual(supplied, expected);
}

// RFC 9457 problem document shared by REST routes and the WebSocket handshake.
function problemFor(error) {
  const known = error instanceof AppError;
  const status = known ? error.status : 500;
  const code = known ? (problemCodes[error.code] || error.code.toLowerCase()) : 'internal_error';
  return {
    status,
    value: {
      type: 'urn:rcsa:problem:' + code,
      title: known ? error.message : 'Internal server error',
      status,
      code,
      outcome: status === 422 ? 'rejected' : status >= 500 ? 'unknown' : 'not_executed',
      retryable: status === 503 || status === 429
    }
  };
}

const LOGIN_BODY_LIMIT = 2048;

function authenticationRequired(response, title = 'Missing or invalid V2 credential') {
  response.setHeader('WWW-Authenticate', 'Bearer realm="rcsa-api-v2"');
  return new AppError('AUTHENTICATION_REQUIRED', title, 401);
}

// ---------- Localhost auto-session (V2_BROWSER_AUTO_LOCALHOST) ----------
// The page sends this fixed header. A custom header cannot be added to a
// cross-site "simple" request (form post, image, plain fetch), and adding it
// cross-origin needs a CORS preflight that this gateway never approves.
const AUTO_SESSION_HEADER = 'x-rcsa-auto-session';

// 127.0.0.0/8, ::1 and the IPv4-mapped form ::ffff:127.x.x.x.
function isLoopbackPeer(address) {
  if (typeof address !== 'string') return false;
  if (address === '::1') return true;
  const ipv4 = address.toLowerCase().startsWith('::ffff:') ? address.slice(7) : address;
  return net.isIPv4(ipv4) && ipv4.startsWith('127.');
}

// Every check must pass; each failure is a fixed 403 that names no secret.
function requireLocalAutoSession(request, browser) {
  const refuse = title => new AppError('PERMISSION_DENIED', title, 403);
  if (!isLoopbackPeer(request.socket.remoteAddress)) throw refuse('Automatic sessions are available only on this computer');
  if (request.headers[AUTO_SESSION_HEADER] !== '1') throw refuse('Automatic session header missing');
  // Fetch Metadata: browsers that send it must say the request is same-origin.
  const site = request.headers['sec-fetch-site'];
  if (site !== undefined && site !== 'same-origin') throw refuse('Cross-site request refused');
  const origin = request.headers.origin;
  if (origin !== undefined && !browser.originAllowed(origin)) throw refuse('Origin is not allowed');
  // DNS rebinding guard: the page must have been loaded from an allowed origin.
  if (!browser.hostAllowed(request.headers.host)) throw refuse('Host is not allowed');
}

// Browser session endpoints (/api/v2/auth/*). Only reached when browser
// sessions are enabled. Problem titles are fixed strings: they never echo a
// password, cookie, CSRF token or URL.
async function handleAuthRoute({ request, response, url, browser, readJson, json, cookies }) {
  const route = url.pathname.slice('/api/v2/auth/'.length);
  const routes = ['login', 'session', 'logout', ...(browser.autoLocalhost ? ['auto-session'] : [])];
  if (!routes.includes(route)) throw new AppError('NOT_FOUND', 'V2 route not found', 404);
  if (url.search) throw new AppError('INVALID_REQUEST', 'Session endpoints accept no query parameters');
  if (request.headers.authorization !== undefined) {
    throw new AppError('INVALID_REQUEST', 'Session endpoints do not accept an Authorization header');
  }
  const method = request.method === 'HEAD' ? 'GET' : request.method;
  const expected = route === 'session' ? 'GET' : 'POST';
  if (method !== expected) {
    response.setHeader('Allow', expected);
    throw new AppError('METHOD_NOT_ALLOWED', 'Method not allowed', 405);
  }
  const sessionView = session => ({
    data: {
      authenticated: true,
      csrf_token: session.csrfToken,
      expires_at: new Date(session.expiresMs).toISOString(),
      idle_expires_at: new Date(session.idleExpiresMs).toISOString()
    }
  });

  if (route === 'login') {
    // Login CSRF: only an exact allowed Origin may create a session.
    if (!browser.originAllowed(request.headers.origin)) throw new AppError('PERMISSION_DENIED', 'Origin is not allowed', 403);
    const admitted = browser.limiter.admit(request.socket.remoteAddress || 'unknown');
    if (!admitted.allowed) {
      response.setHeader('Retry-After', String(admitted.retryAfterSeconds));
      throw new AppError('TOO_MANY_REQUESTS', 'Too many login attempts', 429);
    }
    const body = await readJson(request, LOGIN_BODY_LIMIT);
    const keys = Object.keys(body);
    if (keys.length !== 1 || keys[0] !== 'password' || typeof body.password !== 'string' || body.password.length > 1024) {
      throw new AppError('INVALID_REQUEST', 'Body must be {"password": string}');
    }
    if (!browser.verifySecret(body.password)) throw authenticationRequired(response, 'Login failed');
    browser.limiter.succeeded(request.socket.remoteAddress || 'unknown');
    // Fixation prevention: a presented session is never reused or upgraded;
    // it is revoked and a fresh server-generated ID is issued.
    for (const value of cookies) browser.sessions.revoke(value);
    const session = browser.sessions.create();
    json(200, sessionView(session), { 'Set-Cookie': browser.setCookie(session.id) });
    return;
  }

  // Same session as a login, without the password: allowed only for a
  // same-origin page on this computer (requireLocalAutoSession). Body: none.
  if (route === 'auto-session') {
    requireLocalAutoSession(request, browser);
    const body = await readJson(request, LOGIN_BODY_LIMIT, true);
    if (Object.keys(body).length) throw new AppError('INVALID_REQUEST', 'Automatic session requests have no body');
    for (const value of cookies) browser.sessions.revoke(value); // never reuse a presented ID
    const session = browser.sessions.create();
    json(200, sessionView(session), { 'Set-Cookie': browser.setCookie(session.id) });
    return;
  }

  if (cookies.length > 1) throw authenticationRequired(response, 'Use exactly one V2 credential');
  const session = cookies.length ? browser.sessions.get(cookies[0]) : null;
  if (!session) {
    if (cookies.length) response.setHeader('Set-Cookie', browser.clearCookie());
    throw authenticationRequired(response);
  }
  if (route === 'session') {
    if (request.headers.origin !== undefined && !browser.originAllowed(request.headers.origin)) {
      throw new AppError('PERMISSION_DENIED', 'Origin is not allowed', 403);
    }
    json(200, sessionView(session));
    return;
  }
  // Logout changes state, so it carries the same Origin + CSRF checks.
  requireBrowserWriteChecks(request, browser, session);
  browser.sessions.revoke(cookies[0]);
  response.writeHead(204, { 'Set-Cookie': browser.clearCookie() });
  response.end();
}

function requireBrowserWriteChecks(request, browser, session) {
  if (!browser.originAllowed(request.headers.origin)) throw new AppError('PERMISSION_DENIED', 'Origin is not allowed', 403);
  const supplied = request.headers['x-csrf-token'];
  if (typeof supplied !== 'string' || !browser.csrfValid(session, supplied)) {
    throw new AppError('PERMISSION_DENIED', 'CSRF token missing or invalid', 403);
  }
}

const ROBOT_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

// ---------- Servo Workspace request bodies (exact shapes, checked before admit) ----------
// PUT  /servos/positions  { duration_ms: 20..30000, positions: { "<id>": 0..1000, ... } } -> SetServoPulses
// PUT  /servos/torque     { ids: [..], enabled: false, physical_support_confirmed: true } -> ReleaseServoTorque
// POST /servos/pose-moves { pose: "initial", physical_support_confirmed: true }           -> ResetServoPose
//                         { pose: "assembly", physical_support_confirmed: true, duration_ms?: 100..5000 } -> MoveToAssemblyPose
// servo_count and configured limits are checked against the robot by commandService.
const isServoId = value => Number.isInteger(value) && value >= 1 && value <= 253;
function exactKeys(body, required, optional = []) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return false;
  const keys = Object.keys(body);
  return required.every(key => keys.includes(key)) && keys.every(key => required.includes(key) || optional.includes(key));
}
function servoWorkspaceRequest(resource, body, robotId, servoStatus) {
  const invalid = title => new AppError('INVALID_REQUEST', title);
  if (resource === 'positions') {
    if (!exactKeys(body, ['duration_ms', 'positions'])) throw invalid('Body must contain only duration_ms and positions');
    if (!Number.isInteger(body.duration_ms) || body.duration_ms < 20 || body.duration_ms > 30000) {
      throw invalid('duration_ms must be an integer from 20 to 30000');
    }
    const positions = body.positions;
    const entries = positions && typeof positions === 'object' && !Array.isArray(positions) ? Object.entries(positions) : [];
    if (!entries.length || entries.some(([id, pulse]) => !/^[1-9][0-9]{0,2}$/.test(id) || !isServoId(Number(id)) ||
      !Number.isInteger(pulse) || pulse < 0 || pulse > 1000)) {
      throw invalid('positions must map 1 or more servo IDs (1-253) to pulses from 0 to 1000');
    }
    const changes = entries.map(([id, pulse]) => ({ id: Number(id), pulse })).sort((a, b) => a.id - b.id);
    return {
      kind: 'servo_positions',
      canonical: { duration_ms: body.duration_ms, changes },
      work: () => servoStatus.setPulses(robotId, { changes, durationMs: body.duration_ms })
    };
  }
  if (resource === 'torque') {
    if (!exactKeys(body, ['ids', 'enabled', 'physical_support_confirmed'])) {
      throw invalid('Body must contain only ids, enabled and physical_support_confirmed');
    }
    if (!Array.isArray(body.ids) || !body.ids.length || !body.ids.every(isServoId) || new Set(body.ids).size !== body.ids.length) {
      throw invalid('ids must contain 1 or more unique servo IDs from 1 to 253');
    }
    if (body.enabled !== false) {
      if (body.enabled === true) throw new AppError('CAPABILITY_UNAVAILABLE', 'Enabling torque is not available here; move the servo to a pulse instead', 501);
      throw invalid('enabled must be false');
    }
    if (body.physical_support_confirmed !== true) {
      throw new AppError('CONFIRMATION_REQUIRED', 'Confirm the robot is supported before releasing torque', 400);
    }
    const ids = [...body.ids].sort((a, b) => a - b);
    return {
      kind: 'servo_torque_release',
      canonical: { ids, enabled: false, physical_support_confirmed: true },
      work: () => servoStatus.releaseTorque(robotId, { ids })
    };
  }
  // pose-moves
  if (!exactKeys(body, ['pose', 'physical_support_confirmed'], ['duration_ms']) || !['initial', 'assembly'].includes(body.pose)) {
    throw invalid('Body must be {"pose":"initial"|"assembly","physical_support_confirmed":true} (assembly may add duration_ms)');
  }
  if (body.pose === 'initial' && Object.hasOwn(body, 'duration_ms')) throw invalid('The initial pose has no duration_ms');
  if (body.duration_ms !== undefined && (!Number.isInteger(body.duration_ms) || body.duration_ms < 100 || body.duration_ms > 5000)) {
    throw invalid('duration_ms must be an integer from 100 to 5000');
  }
  if (body.physical_support_confirmed !== true) {
    throw new AppError('CONFIRMATION_REQUIRED', 'Confirm the robot is supported before moving it to a pose', 400);
  }
  const canonical = { pose: body.pose, physical_support_confirmed: true, ...(body.duration_ms !== undefined ? { duration_ms: body.duration_ms } : {}) };
  return {
    kind: body.pose === 'initial' ? 'servo_pose_initial' : 'servo_pose_assembly',
    canonical,
    work: () => servoStatus.movePose(robotId, { pose: body.pose, durationMs: body.duration_ms })
  };
}

function createV2Routes({ config, repository, compatibility, commandStore, controlService, servoStatus, manualMovement, readJson, browserSessions = null }) {
  return async function handleV2(request, response, url) {
    if (!url.pathname.startsWith('/api/v2')) return false;
    if (!config.v2Enabled) return false;

    function problem(error) {
      const { status, value } = problemFor(error);
      response.writeHead(status, { 'Content-Type': 'application/problem+json; charset=utf-8' });
      response.end(JSON.stringify(value));
    }
    function json(status, value, headers = {}) {
      response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...headers });
      response.end(request.method === 'HEAD' ? undefined : JSON.stringify(value));
    }
    function getOnly() {
      const method = request.method === 'HEAD' ? 'GET' : request.method;
      if (method !== 'GET') {
        response.setHeader('Allow', 'GET');
        throw new AppError('METHOD_NOT_ALLOWED', 'Method not allowed', 405);
      }
    }
    try {
      let principal;
      // Browser sessions disabled: cookies are ignored entirely and the
      // /api/v2/auth/* paths behave like any other unknown V2 path.
      const cookies = browserSessions ? browserSessions.readCookies(request) : [];
      if (browserSessions && cookies.length && request.headers.authorization !== undefined) {
        throw authenticationRequired(response, 'Use exactly one V2 credential');
      }
      if (browserSessions && url.pathname.startsWith('/api/v2/auth/')) {
        await handleAuthRoute({ request, response, url, browser: browserSessions, readJson, json, cookies });
        return true;
      }
      if (cookies.length) {
        if (cookies.length > 1) throw authenticationRequired(response, 'Use exactly one V2 credential');
        const session = browserSessions.sessions.get(cookies[0]);
        if (!session) {
          response.setHeader('Set-Cookie', browserSessions.clearCookie());
          throw authenticationRequired(response);
        }
        // Defense in depth on top of SameSite=Strict: a cookie request that
        // names a foreign Origin is refused even for reads.
        if (request.headers.origin !== undefined && !browserSessions.originAllowed(request.headers.origin)) {
          throw new AppError('PERMISSION_DENIED', 'Origin is not allowed', 403);
        }
        if (request.method !== 'GET' && request.method !== 'HEAD') requireBrowserWriteChecks(request, browserSessions, session);
        principal = session.principal;
      } else {
        if (!authorized(request, config.v2ApiToken)) throw authenticationRequired(response);
        principal = crypto.createHash('sha256').update(config.v2ApiToken).digest('hex');
      }
      if (url.pathname === '/api/v2/robots') {
        getOnly();
        json(200, compatibility.listRobots());
        return true;
      }
      const boardMatch = /^\/api\/v2\/robots\/([^/]+)\/hardware\/board-channel$/.exec(url.pathname);
      if (boardMatch) {
        let robotId;
        try { robotId = decodeURIComponent(boardMatch[1]); } catch { throw new AppError('INVALID_ROBOT_ID', 'Invalid robot ID'); }
        if (!ROBOT_ID_PATTERN.test(robotId)) throw new AppError('INVALID_ROBOT_ID', 'Invalid robot ID');
        if (request.method === 'GET' || request.method === 'HEAD') {
          const result = await compatibility.getBoardChannel(robotId);
          json(200, { data: result.data }, { ETag: result.etag });
          return true;
        }
        if (request.method !== 'PUT') {
          response.setHeader('Allow', 'GET, HEAD, PUT');
          throw new AppError('METHOD_NOT_ALLOWED', 'Method not allowed', 405);
        }
        const body = await readJson(request, config.maxBodyBytes);
        if (Object.keys(body).length !== 1 || !Object.hasOwn(body, 'channel') || !['usb', 'uart'].includes(body.channel)) {
          throw new AppError('INVALID_REQUEST', 'Body must be {"channel":"usb"} or {"channel":"uart"}');
        }
        const result = await compatibility.setBoardChannel(robotId, body.channel, request.headers['if-match']);
        json(200, { data: result.data }, { ETag: result.etag });
        return true;
      }
      // Phase 4 step 5: camera config only. Preview start/stop is deferred (V1).
      const cameraMatch = /^\/api\/v2\/robots\/([^/]+)\/camera\/config$/.exec(url.pathname);
      if (cameraMatch) {
        let robotId;
        try { robotId = decodeURIComponent(cameraMatch[1]); } catch { throw new AppError('INVALID_ROBOT_ID', 'Invalid robot ID'); }
        if (!ROBOT_ID_PATTERN.test(robotId)) throw new AppError('INVALID_ROBOT_ID', 'Invalid robot ID');
        if (request.method === 'GET' || request.method === 'HEAD') {
          const result = await compatibility.getCameraConfig(robotId);
          json(200, { data: result.data }, { ETag: result.etag });
          return true;
        }
        if (request.method !== 'PUT') {
          response.setHeader('Allow', 'GET, HEAD, PUT');
          throw new AppError('METHOD_NOT_ALLOWED', 'Method not allowed', 405);
        }
        const body = await readJson(request, config.maxBodyBytes);
        const allowed = ['backend', 'width', 'height', 'fps', 'usb_device', 'csi_index'];
        const keys = body && typeof body === 'object' && !Array.isArray(body) ? Object.keys(body) : null;
        if (!keys || !['backend', 'width', 'height', 'fps'].every(key => keys.includes(key)) || keys.some(key => !allowed.includes(key)) ||
          (body.backend === 'usb' && keys.includes('csi_index')) || (body.backend === 'csi' && keys.includes('usb_device'))) {
          throw new AppError('INVALID_REQUEST', 'Body must contain backend, width, height and fps, plus only usb_device (usb) or csi_index (csi)');
        }
        const result = await compatibility.setCameraConfig(robotId, body, request.headers['if-match']);
        json(200, { data: result.data }, { ETag: result.etag });
        return true;
      }
      const modeSessionMatch = /^\/api\/v2\/robots\/([^/]+)\/mode-session$/.exec(url.pathname);
      if (modeSessionMatch) {
        let robotId;
        try { robotId = decodeURIComponent(modeSessionMatch[1]); } catch { throw new AppError('INVALID_ROBOT_ID', 'Invalid robot ID'); }
        if (!ROBOT_ID_PATTERN.test(robotId)) throw new AppError('INVALID_ROBOT_ID', 'Invalid robot ID');
        repository.requireRobot(robotId);
        if (request.method === 'GET' || request.method === 'HEAD') {
          json(200, await compatibility.getModeSession(robotId));
          return true;
        }
        if (request.method === 'PUT') {
          const body = await readJson(request, config.maxBodyBytes);
          const keys = body && typeof body === 'object' && !Array.isArray(body) ? Object.keys(body) : [];
          const method = body.input_method === undefined ? 'automatic' : body.input_method;
          if (!keys.includes('mode_id') || keys.some(key => !['mode_id', 'input_method'].includes(key)) ||
            !Number.isInteger(body.mode_id) || body.mode_id < 1 || body.mode_id > 18 ||
            !['automatic', 'manual_pc', 'gamepad'].includes(method) ||
            (body.mode_id === 1 && !['manual_pc', 'gamepad'].includes(method)) ||
            (body.mode_id !== 1 && method !== 'automatic')) {
            throw new AppError('INVALID_REQUEST', 'Body must select mode 1 with manual_pc|gamepad, or mode 2-18 with automatic');
          }
          const idempotencyKey = request.headers['idempotency-key'];
          if (typeof idempotencyKey !== 'string' || idempotencyKey.length < 16 || idempotencyKey.length > 128) {
            throw new AppError('INVALID_REQUEST', 'Idempotency-Key must contain 16 to 128 characters');
          }
          const canonical = { mode_id: body.mode_id, input_method: method };
          const path = `/api/v2/robots/${robotId}/mode-session`;
          const admitted = commandStore.admit({ principal, idempotencyKey,
            fingerprint: `PUT\n${path}\n${JSON.stringify(canonical)}`, robotId, kind: 'mode_session_start',
            work: async () => {
              await controlService.handle(robotId, { action: 'start', mode: body.mode_id,
                ...(body.mode_id === 1 ? { method: method === 'manual_pc' ? 'pc' : 'gamepad' } : {}) });
              if (body.mode_id === 1 && method === 'gamepad') {
                return compatibility.confirmModeSession(robotId, body.mode_id).catch(() => ({
                  loaded_mode_id: 1, running: true, phase: 'active', last_error: null, revision: 0, updated_at: new Date().toISOString()
                }));
              }
              return compatibility.confirmModeSession(robotId, body.mode_id);
            } });
          const commandId = admitted.command.data.id;
          json(202, admitted.command, { Location: `/api/v2/robots/${encodeURIComponent(robotId)}/commands/${commandId}`,
            ...(admitted.reused ? { 'Idempotency-Replayed': 'true' } : {}) });
          return true;
        }
        if (request.method === 'DELETE') {
          const admitted = commandStore.admit({ principal, idempotencyKey: undefined,
            fingerprint: `DELETE\n/api/v2/robots/${robotId}/mode-session\n`, robotId, kind: 'mode_session_stop',
            work: async () => {
              await controlService.handle(robotId, { action: 'stop' });
              return compatibility.confirmModeSession(robotId, null);
            } });
          const commandId = admitted.command.data.id;
          json(202, admitted.command, { Location: `/api/v2/robots/${encodeURIComponent(robotId)}/commands/${commandId}` });
          return true;
        }
        response.setHeader('Allow', 'GET, HEAD, PUT, DELETE');
        throw new AppError('METHOD_NOT_ALLOWED', 'Method not allowed', 405);
      }
      const recoveryMatch = /^\/api\/v2\/robots\/([^/]+)\/recovery$/.exec(url.pathname);
      if (recoveryMatch) {
        getOnly();
        let robotId;
        try { robotId = decodeURIComponent(recoveryMatch[1]); } catch { throw new AppError('INVALID_ROBOT_ID', 'Invalid robot ID'); }
        if (!ROBOT_ID_PATTERN.test(robotId)) throw new AppError('INVALID_ROBOT_ID', 'Invalid robot ID');
        json(200, await compatibility.getRecovery(robotId));
        return true;
      }
      const recoveryDecisionMatch = /^\/api\/v2\/robots\/([^/]+)\/recovery\/([0-9a-f]{32})\/decisions$/.exec(url.pathname);
      if (recoveryDecisionMatch) {
        if (request.method !== 'POST') {
          response.setHeader('Allow', 'POST');
          throw new AppError('METHOD_NOT_ALLOWED', 'Method not allowed', 405);
        }
        let robotId;
        try { robotId = decodeURIComponent(recoveryDecisionMatch[1]); } catch { throw new AppError('INVALID_ROBOT_ID', 'Invalid robot ID'); }
        if (!ROBOT_ID_PATTERN.test(robotId)) throw new AppError('INVALID_ROBOT_ID', 'Invalid robot ID');
        repository.requireRobot(robotId);
        const body = await readJson(request, config.maxBodyBytes);
        if (Object.keys(body).length !== 1 || !['approve', 'decline'].includes(body.decision)) {
          throw new AppError('INVALID_REQUEST', 'Body must be {"decision":"approve"} or {"decision":"decline"}');
        }
        const path = `/api/v2/robots/${robotId}/recovery/${recoveryDecisionMatch[2]}/decisions`;
        const admitted = commandStore.admit({ principal, idempotencyKey: undefined,
          fingerprint: `POST\n${path}\n${JSON.stringify(body)}`, robotId, kind: 'recovery_decision',
          work: () => compatibility.decideRecovery(robotId, recoveryDecisionMatch[2], body.decision) });
        const commandId = admitted.command.data.id;
        json(202, admitted.command, { Location: `/api/v2/robots/${encodeURIComponent(robotId)}/commands/${commandId}` });
        return true;
      }
      const actionsMatch = /^\/api\/v2\/robots\/([^/]+)\/actions$/.exec(url.pathname);
      if (actionsMatch) {
        let robotId;
        try { robotId = decodeURIComponent(actionsMatch[1]); } catch { throw new AppError('INVALID_ROBOT_ID', 'Invalid robot ID'); }
        if (!ROBOT_ID_PATTERN.test(robotId)) throw new AppError('INVALID_ROBOT_ID', 'Invalid robot ID');
        if (request.method === 'GET' || request.method === 'HEAD') {
          json(200, await compatibility.listActions(robotId));
          return true;
        }
        if (request.method !== 'POST') {
          response.setHeader('Allow', 'GET, HEAD, POST');
          throw new AppError('METHOD_NOT_ALLOWED', 'Method not allowed', 405);
        }
        const created = await compatibility.createUserAction(robotId, await readJson(request, config.maxBodyBytes));
        json(201, created, { Location: `/api/v2/robots/${encodeURIComponent(robotId)}/actions/${encodeURIComponent(created.data.name)}` });
        return true;
      }
      const servoStatusMatch = /^\/api\/v2\/robots\/([^/]+)\/servos\/status-reads$/.exec(url.pathname);
      if (servoStatusMatch) {
        if (request.method !== 'POST') {
          response.setHeader('Allow', 'POST');
          throw new AppError('METHOD_NOT_ALLOWED', 'Method not allowed', 405);
        }
        let robotId;
        try { robotId = decodeURIComponent(servoStatusMatch[1]); } catch { throw new AppError('INVALID_ROBOT_ID', 'Invalid robot ID'); }
        if (!ROBOT_ID_PATTERN.test(robotId)) throw new AppError('INVALID_ROBOT_ID', 'Invalid robot ID');
        repository.requireRobot(robotId);
        const body = await readJson(request, config.maxBodyBytes);
        if (Object.keys(body).length !== 1 || !Object.hasOwn(body, 'ids')) {
          throw new AppError('INVALID_PARAMS', 'Body must contain only ids');
        }
        const ids = body.ids;
        if (!Array.isArray(ids) || ids.length < 1 || ids.length > 253 ||
          ids.some(id => !Number.isInteger(id) || id < 1 || id > 253) || new Set(ids).size !== ids.length) {
          throw new AppError('INVALID_PARAMS', 'ids must contain 1 to 253 unique servo IDs from 1 to 253');
        }
        // Same interlock as the V1 Status page: never contend with an active
        // gait on the shared servo bus. This endpoint is read-only.
        manualMovement.checkBusRead(robotId, 'GetBusServosStatus');
        const result = await servoStatus.readPositions(robotId, ids);
        json(200, {
          data: result.servos.map(entry => {
            const responding = entry.state === 'ok' && Number.isInteger(entry.position) && entry.position >= 0 && entry.position <= 1000;
            return {
              id: entry.id,
              responding,
              ...(responding ? { position_ticks: entry.position } : {}),
              error: responding ? null : String(entry.error || 'No position reply').slice(0, 200)
            };
          })
        });
        return true;
      }
      const servoIdMatch = /^\/api\/v2\/robots\/([^/]+)\/servos\/id-changes$/.exec(url.pathname);
      if (servoIdMatch) {
        if (request.method !== 'POST') {
          response.setHeader('Allow', 'POST');
          throw new AppError('METHOD_NOT_ALLOWED', 'Method not allowed', 405);
        }
        let robotId;
        try { robotId = decodeURIComponent(servoIdMatch[1]); } catch { throw new AppError('INVALID_ROBOT_ID', 'Invalid robot ID'); }
        if (!ROBOT_ID_PATTERN.test(robotId)) throw new AppError('INVALID_ROBOT_ID', 'Invalid robot ID');
        repository.requireRobot(robotId);
        const body = await readJson(request, config.maxBodyBytes);
        const expected = ['current_id', 'new_id', 'isolated_single_servo_confirmed'];
        if (Object.keys(body).length !== expected.length || expected.some(key => !Object.hasOwn(body, key)) ||
          !Number.isInteger(body.current_id) || body.current_id < 0 || body.current_id > 253 ||
          !Number.isInteger(body.new_id) || body.new_id < 0 || body.new_id > 253 ||
          body.current_id === body.new_id || body.isolated_single_servo_confirmed !== true) {
          throw new AppError('INVALID_REQUEST', 'Body must contain different current_id and new_id values from 0 to 253 and isolated_single_servo_confirmed=true');
        }
        const idempotencyKey = request.headers['idempotency-key'];
        if (idempotencyKey !== undefined && (typeof idempotencyKey !== 'string' || idempotencyKey.length < 16 || idempotencyKey.length > 128)) {
          throw new AppError('INVALID_REQUEST', 'Idempotency-Key must contain 16 to 128 characters');
        }
        const canonical = {
          current_id: body.current_id,
          new_id: body.new_id,
          isolated_single_servo_confirmed: true
        };
        const path = `/api/v2/robots/${robotId}/servos/id-changes`;
        const admitted = commandStore.admit({
          principal, idempotencyKey, fingerprint: `POST\n${path}\n${JSON.stringify(canonical)}`,
          robotId, kind: 'servo_id_change',
          work: () => servoStatus.setId(robotId, {
            oldId: body.current_id,
            newId: body.new_id,
            confirmSingleServo: true
          })
        });
        const commandId = admitted.command.data.id;
        json(202, admitted.command, {
          Location: `/api/v2/robots/${encodeURIComponent(robotId)}/commands/${commandId}`,
          ...(admitted.reused ? { 'Idempotency-Replayed': 'true' } : {})
        });
        return true;
      }
      // Servo Workspace (Status -> Positions). Each write is one admitted
      // command reconciled by GET /commands/{id}; never retried here. The Pi
      // applies its own body-owner interlocks; this gateway adds exact body
      // shapes, explicit confirmations and the walking interlock.
      const workspaceMatch = /^\/api\/v2\/robots\/([^/]+)\/servos\/(positions|torque|pose-moves)$/.exec(url.pathname);
      if (workspaceMatch) {
        const resource = workspaceMatch[2];
        const allowedMethod = resource === 'pose-moves' ? 'POST' : 'PUT';
        if (request.method !== allowedMethod) {
          response.setHeader('Allow', allowedMethod);
          throw new AppError('METHOD_NOT_ALLOWED', 'Method not allowed', 405);
        }
        let robotId;
        try { robotId = decodeURIComponent(workspaceMatch[1]); } catch { throw new AppError('INVALID_ROBOT_ID', 'Invalid robot ID'); }
        if (!ROBOT_ID_PATTERN.test(robotId)) throw new AppError('INVALID_ROBOT_ID', 'Invalid robot ID');
        repository.requireRobot(robotId);
        const body = await readJson(request, config.maxBodyBytes);
        const { canonical, kind, work } = servoWorkspaceRequest(resource, body, robotId, servoStatus);
        const idempotencyKey = request.headers['idempotency-key'];
        if (typeof idempotencyKey !== 'string' || idempotencyKey.length < 16 || idempotencyKey.length > 128) {
          throw new AppError('INVALID_REQUEST', 'Idempotency-Key must contain 16 to 128 characters');
        }
        if (manualMovement.isWalking(robotId)) {
          throw new AppError('MOTION_ACTIVE', 'Direct servo moves wait while the robot walks. Stop the movement first.', 409);
        }
        const path = `/api/v2/robots/${robotId}/servos/${resource}`;
        const admitted = commandStore.admit({
          principal, idempotencyKey, fingerprint: `${allowedMethod}\n${path}\n${JSON.stringify(canonical)}`,
          robotId, kind, work
        });
        const commandId = admitted.command.data.id;
        json(202, admitted.command, {
          Location: `/api/v2/robots/${encodeURIComponent(robotId)}/commands/${commandId}`,
          ...(admitted.reused ? { 'Idempotency-Replayed': 'true' } : {})
        });
        return true;
      }
      const stopMatch = /^\/api\/v2\/robots\/([^/]+)\/stop$/.exec(url.pathname);
      if (stopMatch) {
        if (request.method !== 'POST') {
          response.setHeader('Allow', 'POST');
          throw new AppError('METHOD_NOT_ALLOWED', 'Method not allowed', 405);
        }
        let robotId;
        try { robotId = decodeURIComponent(stopMatch[1]); } catch { throw new AppError('INVALID_ROBOT_ID', 'Invalid robot ID'); }
        if (!/^[A-Za-z0-9_-]{1,128}$/.test(robotId)) throw new AppError('INVALID_ROBOT_ID', 'Invalid robot ID');
        repository.requireRobot(robotId);
        const body = await readJson(request, config.maxBodyBytes, true);
        if (Object.keys(body).some(key => key !== 'finish_behavior')) {
          throw new AppError('INVALID_REQUEST', 'Only finish_behavior is accepted');
        }
        const finishBehavior = body.finish_behavior === undefined ? 'hold' : body.finish_behavior;
        if (!['hold', 'stand_slow'].includes(finishBehavior)) {
          throw new AppError('INVALID_REQUEST', 'finish_behavior must be hold or stand_slow');
        }
        if (finishBehavior === 'stand_slow') {
          throw new AppError('CAPABILITY_UNAVAILABLE', 'V1 compatibility cannot verify that stand_slow is safe during a fall or recovery', 501);
        }
        const idempotencyKey = request.headers['idempotency-key'];
        if (idempotencyKey !== undefined && (typeof idempotencyKey !== 'string' || idempotencyKey.length < 16 || idempotencyKey.length > 128)) {
          throw new AppError('INVALID_REQUEST', 'Idempotency-Key must contain 16 to 128 characters');
        }
        const fingerprint = `POST\n/api/v2/robots/${robotId}/stop\n${JSON.stringify({ finish_behavior: finishBehavior })}`;
        const admitted = commandStore.admit({
          principal, idempotencyKey, fingerprint, robotId, kind: 'stop',
          work: () => controlService.handle(robotId, { action: 'stop' })
        });
        const commandId = admitted.command.data.id;
        json(202, admitted.command, {
          Location: `/api/v2/robots/${encodeURIComponent(robotId)}/commands/${commandId}`,
          ...(admitted.reused ? { 'Idempotency-Replayed': 'true' } : {})
        });
        return true;
      }
      const commandMatch = /^\/api\/v2\/robots\/([^/]+)\/commands\/([0-9a-f-]{36})$/.exec(url.pathname);
      if (commandMatch) {
        getOnly();
        let robotId;
        try { robotId = decodeURIComponent(commandMatch[1]); } catch { throw new AppError('INVALID_ROBOT_ID', 'Invalid robot ID'); }
        if (!/^[A-Za-z0-9_-]{1,128}$/.test(robotId)) throw new AppError('INVALID_ROBOT_ID', 'Invalid robot ID');
        json(200, commandStore.get(robotId, commandMatch[2]));
        return true;
      }
      // The event stream is WebSocket-only (see http/v2Events.cjs); a plain
      // HTTP request is told to upgrade instead of receiving a generic 404.
      if (/^\/api\/v2\/robots\/[^/]+\/events$/.test(url.pathname)) {
        response.setHeader('Upgrade', 'websocket');
        throw new AppError('UPGRADE_REQUIRED', 'The event stream requires a WebSocket upgrade', 426);
      }
      const match = /^\/api\/v2\/robots\/([^/]+)\/(state|capabilities)$/.exec(url.pathname);
      if (!match) throw new AppError('NOT_FOUND', 'V2 route not found', 404);
      getOnly();
      let robotId;
      try { robotId = decodeURIComponent(match[1]); } catch { throw new AppError('INVALID_ROBOT_ID', 'Invalid robot ID'); }
      if (!/^[A-Za-z0-9_-]{1,128}$/.test(robotId)) throw new AppError('INVALID_ROBOT_ID', 'Invalid robot ID');
      const value = match[2] === 'state'
        ? compatibility.getState(robotId)
        : await compatibility.getCapabilities(robotId);
      json(200, value);
      return true;
    } catch (error) {
      if (!response.headersSent) problem(error);
      return true;
    }
  };
}

module.exports = { createV2Routes, authorized, problemFor, isLoopbackPeer, ROBOT_ID_PATTERN };
