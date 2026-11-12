// V2 WebSocket event stream: /api/v2/robots/{robotId}/events (Phase 1).
//
// Contract: contracts/asyncapi-v0.1.yaml. WebSocket framing is delegated to the
// maintained `ws` package; this module only authenticates the handshake, builds
// the snapshot/replay and fans out events that the durable command store has
// already committed.
//
// Safety and truth rules:
// - Read-only. Nothing here starts, retries or reruns robot work. Command events
//   come only from persisted store transitions (see v2CommandStore.cjs).
// - Presence is the gateway discovery repository's confirmed view. Mode state is
//   reported as unknown; GetRunningFunc is never called or trusted.
// - Exactly one credential per handshake: `Authorization: Bearer` (unchanged
//   for native clients) or, only when browser sessions are enabled, exactly one
//   session cookie together with an exact allowed Origin (Phase 3 step 2). A
//   credential in the URL or any Sec-WebSocket-Protocol is refused, and no
//   header or URL is ever logged.
// - A cookie-authenticated socket never outlives its session: it is closed
//   1008 the moment the session ends (logout, rotation, eviction, expiry), at
//   the session's absolute deadline, and whenever heartbeat revalidation fails.
//   Only the session's opaque ref (a SHA-256 hash) is kept, never its ID.
// - Publishing never waits for a client. A client that stays over its queue
//   bound, stops completing sends, or reaches the hard ceiling is closed (1013)
//   so it cannot slow commands or other clients. See "Delivery" below.
const crypto = require('node:crypto');
const http = require('node:http');
const { AppError } = require('../domain/errors.cjs');
const { authorized, problemFor, ROBOT_ID_PATTERN } = require('./v2Routes.cjs');

const EVENTS_PATH = /^\/api\/v2\/robots\/([^/]+)\/events$/;
const CREDENTIAL_PARAMS = ['access_token', 'token', 'bearer', 'authorization', 'auth'];

const CLOSE = {
  GOING_AWAY: 1001,
  UNSUPPORTED_DATA: 1003,
  POLICY_VIOLATION: 1008,
  INTERNAL_ERROR: 1011,
  TRY_AGAIN_LATER: 1013
};
const BEARER_CHALLENGE = { 'WWW-Authenticate': 'Bearer realm="rcsa-api-v2"' };
const MAX_TIMER_MS = 2 ** 31 - 1;

function unauthenticated(title, headers) {
  return Object.assign(new AppError('AUTHENTICATION_REQUIRED', title, 401), { headers });
}

// Hard per-client ceiling as a multiple of the configured queue bound. Within
// the ceiling a burst may briefly exceed the bound while the socket drains.
const BURST_FACTOR = 4;

function loadWs() {
  try {
    return require('ws');
  } catch (error) {
    throw new Error('The V2 event stream needs the "ws" package; run npm install in backend/: ' + error.message);
  }
}

function parseSince(url) {
  const keys = [...new Set(url.searchParams.keys())];
  if (keys.some(key => CREDENTIAL_PARAMS.includes(key.toLowerCase()))) {
    throw new AppError('INVALID_REQUEST', 'Credentials must be sent only in the Authorization header');
  }
  const unknown = keys.filter(key => key !== 'since');
  if (unknown.length) throw new AppError('INVALID_REQUEST', 'Only the since query parameter is accepted');
  const values = url.searchParams.getAll('since');
  if (!values.length) return undefined;
  if (values.length > 1 || !/^\d{1,16}$/.test(values[0])) {
    throw new AppError('INVALID_REQUEST', 'since must be a single non-negative integer');
  }
  const since = Number(values[0]);
  if (!Number.isSafeInteger(since)) throw new AppError('INVALID_REQUEST', 'since is out of range');
  return since;
}

function createV2EventStream({
  config, repository, compatibility, commandStore,
  browserSessions = null,
  closeGraceMs = 1000,
  now = Date.now,
  WebSocketServer = loadWs().WebSocketServer
}) {
  const wss = new WebSocketServer({
    noServer: true, clientTracking: false, perMessageDeflate: false, maxPayload: 1024
  });
  const maxClients = config.v2EventMaxClients;
  const maxQueueBytes = config.v2EventClientQueueBytes;
  const maxQueueMessages = config.v2EventClientQueueMessages;
  const hardQueueBytes = maxQueueBytes * BURST_FACTOR;
  const hardQueueMessages = maxQueueMessages * BURST_FACTOR;
  const drainMs = config.v2EventClientDrainMs;
  const clients = new Map(); // ws -> subscribed client
  const sockets = new Set(); // every upgraded ws until 'close', incl. ones being dropped
  const lastPresence = new Map();
  // Cookie-authenticated clients by session ref, so a session that ends closes
  // exactly its own sockets (bounded by V2_EVENT_MAX_CLIENTS) without a scan.
  const sessionClients = new Map(); // ref -> Set<client>
  let closing = false;

  // ---- Authentication ---------------------------------------------------------
  // Returns { kind: 'bearer' } or { kind: 'session', ref, expiresMs }; throws an
  // AppError (with response headers for 401) otherwise. With browser sessions
  // disabled cookies are ignored entirely, exactly as before.
  function authenticate(request) {
    const cookies = browserSessions ? browserSessions.readCookies(request) : [];
    if (!cookies.length) {
      if (!authorized(request, config.v2ApiToken)) throw unauthenticated('Missing or invalid V2 credential', BEARER_CHALLENGE);
      return { kind: 'bearer' };
    }
    if (request.headers.authorization !== undefined || cookies.length > 1) {
      throw unauthenticated('Use exactly one V2 credential', BEARER_CHALLENGE);
    }
    // Cross-site WebSocket hijacking: SameSite=Strict already keeps the cookie
    // off cross-site handshakes; an exact Origin is required on top of it. The
    // session is not even looked up (or slid) for a foreign or missing Origin.
    if (!browserSessions.originAllowed(request.headers.origin)) {
      throw new AppError('PERMISSION_DENIED', 'Origin is not allowed', 403);
    }
    const session = browserSessions.sessions.get(cookies[0]);
    if (!session) {
      throw unauthenticated('Missing or invalid V2 credential', { ...BEARER_CHALLENGE, 'Set-Cookie': browserSessions.clearCookie() });
    }
    return { kind: 'session', ref: session.ref, expiresMs: session.expiresMs };
  }

  function release(client) {
    if (client.expiryTimer) { clearTimeout(client.expiryTimer); client.expiryTimer = null; }
    if (!client.session) return;
    const set = sessionClients.get(client.session.ref);
    if (!set) return;
    set.delete(client);
    if (!set.size) sessionClients.delete(client.session.ref);
  }

  const offSessionEnd = browserSessions?.sessions.onEnd((ref, reason) => {
    const set = sessionClients.get(ref);
    if (!set) return;
    sessionClients.delete(ref);
    for (const client of [...set]) {
      drop(client, CLOSE.POLICY_VIOLATION, reason === 'expired' ? 'session_expired' : 'session_revoked');
    }
  }) || null;

  // ---- Handshake -------------------------------------------------------------
  function reject(socket, error, headers = {}) {
    const { status, value } = problemFor(error);
    const body = JSON.stringify(value);
    const lines = [
      `HTTP/1.1 ${status} ${http.STATUS_CODES[status] || 'Error'}`,
      'Connection: close',
      'Cache-Control: no-store',
      'Content-Type: application/problem+json; charset=utf-8',
      `Content-Length: ${Buffer.byteLength(body)}`,
      ...Object.entries(headers).map(([name, header]) => `${name}: ${header}`)
    ];
    if (!socket.writable) { socket.destroy(); return; }
    socket.end(lines.join('\r\n') + '\r\n\r\n' + body, () => socket.destroy());
  }

  function handleUpgrade(request, socket, head) {
    socket.on('error', () => { /* client went away during the handshake */ });
    let url;
    try { url = new URL(request.url, 'http://gateway.invalid'); } catch {
      reject(socket, new AppError('INVALID_REQUEST', 'Invalid request target'));
      return;
    }
    const match = EVENTS_PATH.exec(url.pathname);
    if (!match) {
      reject(socket, new AppError('NOT_FOUND', 'No WebSocket endpoint at this path', 404));
      return;
    }
    try {
      if (closing) throw new AppError('SERVICE_UNAVAILABLE', 'The gateway is shutting down', 503);
      // A credential in the URL is refused before anything else so it cannot be
      // mistaken for a supported mechanism.
      const since = parseSince(url);
      // No subprotocol is defined. Refusing every offer keeps a token from
      // being smuggled in Sec-WebSocket-Protocol (a common browser workaround).
      if (request.headers['sec-websocket-protocol'] !== undefined) {
        throw new AppError('INVALID_REQUEST', 'WebSocket subprotocols are not supported; credentials are never accepted there');
      }
      const auth = authenticate(request);
      let robotId;
      try { robotId = decodeURIComponent(match[1]); } catch { throw new AppError('INVALID_ROBOT_ID', 'Invalid robot ID'); }
      if (!ROBOT_ID_PATTERN.test(robotId)) throw new AppError('INVALID_ROBOT_ID', 'Invalid robot ID');
      repository.requireRobot(robotId); // unknown 404, conflict 409, stale 503
      if (clients.size >= maxClients) throw new AppError('SERVICE_UNAVAILABLE', 'Too many event stream clients', 503);
      wss.handleUpgrade(request, socket, head, ws => attach(ws, robotId, since, auth));
    } catch (error) {
      reject(socket, error, error?.headers || {});
    }
  }

  // ---- Delivery --------------------------------------------------------------
  //
  // ws buffers a send and invokes its callback once the frame has been flushed
  // to the socket, which is always asynchronous. A count of uncompleted sends
  // therefore measures how far the consumer is behind, but a single synchronous
  // publish burst (e.g. several commands admitted at once) momentarily raises it
  // even on a healthy socket. So the configured bound is a *sustained* bound:
  //
  // - Live backlog over V2_EVENT_CLIENT_QUEUE_MESSAGES / _BYTES for
  //   V2_EVENT_CLIENT_DRAIN_MS without getting back under it -> 1013.
  // - Any send outstanding with no send completing for V2_EVENT_CLIENT_DRAIN_MS
  //   (the consumer has stalled, even below the bound) -> 1013.
  // - Live backlog reaching BURST_FACTOR x the bound -> 1013 immediately, so
  //   per-client memory stays bounded no matter how fast events are published.
  //
  // Events are handed to ws in publish order and never skipped or reordered;
  // a client that cannot keep up is closed rather than given a gapped stream,
  // and resumes with ?since=. Nothing here awaits, so publishing never blocks.
  function stopWatch(client) {
    if (client.timer) { clearTimeout(client.timer); client.timer = null; }
  }

  function drop(client, code, reason) {
    if (client.closed) return;
    client.closed = true;
    stopWatch(client);
    release(client);
    clients.delete(client.ws);
    try { client.ws.close(code, reason); } catch { client.ws.terminate(); }
    // The close frame may sit behind a full backlog; never wait on it for long.
    const timer = setTimeout(() => client.ws.terminate(), closeGraceMs);
    timer.unref();
    client.ws.once('close', () => clearTimeout(timer));
  }

  function watch(client) {
    if (client.closed) return;
    if (client.pending === 0) { client.overSince = null; stopWatch(client); return; }
    const t = now();
    const over = client.live > maxQueueMessages || client.liveBytes > maxQueueBytes;
    if (!over) client.overSince = null;
    else if (client.overSince === null) client.overSince = t;
    const deadline = Math.min(
      client.lastProgress + drainMs,
      over ? client.overSince + drainMs : Infinity
    );
    if (t >= deadline) { drop(client, CLOSE.TRY_AGAIN_LATER, 'slow_consumer'); return; }
    stopWatch(client);
    client.timer = setTimeout(() => { client.timer = null; watch(client); }, deadline - t);
    client.timer.unref();
  }

  // Every send is tracked for stall detection. Only `live` messages count
  // against the queue bound; the initial snapshot and replay burst is bounded
  // separately by V2_EVENT_REPLAY_LIMIT.
  function send(client, event, live) {
    const { ws } = client;
    if (client.closed || ws.readyState !== ws.OPEN) return;
    const payload = JSON.stringify(event);
    const size = Buffer.byteLength(payload);
    if (live && (client.live + 1 > hardQueueMessages || client.liveBytes + size > hardQueueBytes)) {
      drop(client, CLOSE.TRY_AGAIN_LATER, 'slow_consumer');
      return;
    }
    if (client.pending === 0) client.lastProgress = now();
    client.pending++;
    if (live) { client.live++; client.liveBytes += size; }
    ws.send(payload, () => {
      // Called on flush or on failure; either way the bytes are released.
      client.pending--;
      if (live) { client.live--; client.liveBytes -= size; }
      client.lastProgress = now();
      watch(client);
    });
    watch(client);
  }

  function dispatch(event) {
    if (closing) return;
    for (const client of [...clients.values()]) {
      if (client.robotId === event.robot_id) send(client, event, true);
    }
  }

  function attach(ws, robotId, since, auth = { kind: 'bearer' }) {
    sockets.add(ws);
    ws.on('close', () => { sockets.delete(ws); clients.delete(ws); });
    ws.on('error', () => { clients.delete(ws); ws.terminate(); });
    if (closing) { ws.close(CLOSE.GOING_AWAY, 'server_shutdown'); return; }
    // The session may have ended while the upgrade completed.
    if (auth.kind === 'session' && !browserSessions.sessions.peek(auth.ref)) {
      ws.close(CLOSE.POLICY_VIOLATION, 'session_expired');
      return;
    }
    checkPresence();
    let state, opened;
    try {
      // Both reads are synchronous, and the client is registered in the same
      // tick, so no committed event can fall between snapshot and live delivery.
      state = compatibility.getState(robotId).data;
      opened = commandStore.events.openStream(robotId, since);
    } catch {
      ws.close(CLOSE.INTERNAL_ERROR, 'snapshot_unavailable');
      return;
    }
    const client = {
      ws, robotId, alive: true, closed: false,
      pending: 0, live: 0, liveBytes: 0, lastProgress: now(), overSince: null, timer: null,
      session: auth.kind === 'session' ? { ref: auth.ref } : null, expiryTimer: null
    };
    clients.set(ws, client);
    ws.on('close', () => { client.closed = true; stopWatch(client); release(client); });
    if (client.session) {
      let set = sessionClients.get(auth.ref);
      if (!set) { set = new Set(); sessionClients.set(auth.ref, set); }
      set.add(client);
      // The absolute TTL never moves, so the socket can be closed exactly then
      // instead of waiting for the next heartbeat.
      const remaining = Math.max(0, auth.expiresMs - browserSessions.now());
      client.expiryTimer = setTimeout(() => {
        client.expiryTimer = null;
        drop(client, CLOSE.POLICY_VIOLATION, 'session_expired');
      }, Math.min(remaining, MAX_TIMER_MS));
      client.expiryTimer.unref();
    }
    ws.on('pong', () => { client.alive = true; });
    // The stream is server-to-client only.
    ws.on('message', () => drop(client, CLOSE.UNSUPPORTED_DATA, 'client_messages_not_supported'));

    const data = {
      latest_sequence: opened.latest,
      state: {
        ...state,
        commands: { source: 'gateway_command_store', active: opened.activeCommands }
      }
    };
    if (opened.replay) {
      data.resume = {
        requested_after: opened.replay.requested_after,
        replay_available: opened.replay.available,
        replay_from: opened.replay.from
      };
    }
    send(client, {
      specversion: '1.0', id: crypto.randomUUID(), type: 'robot.state.snapshot',
      source: `/api/v2/robots/${encodeURIComponent(robotId)}/state`,
      time: new Date().toISOString(), robot_id: robotId, sequence: opened.sequence, data
    }, false);
    for (const event of opened.replay?.events || []) send(client, { ...event, replayed: true }, false);
  }

  // ---- Presence (confirmed discovery repository state only) ------------------
  function checkPresence() {
    if (closing) return;
    let robots;
    try { robots = compatibility.listRobots().data; } catch { return; }
    for (const robot of robots) {
      if (!ROBOT_ID_PATTERN.test(robot.id)) continue;
      // last_seen changes on every scan and is not a presence transition.
      const key = JSON.stringify([robot.status, robot.ip ?? null, robot.model ?? null, robot.version ?? null]);
      const previous = lastPresence.get(robot.id);
      if (previous?.key === key) continue;
      try {
        commandStore.events.append(robot.id, 'robot.presence.changed', `/api/v2/robots/${encodeURIComponent(robot.id)}`, {
          robot, previous_status: previous ? previous.status : null, source: 'gateway_discovery'
        });
        lastPresence.set(robot.id, { key, status: robot.status });
      } catch { /* store closed or busy: the next poll retries */ }
    }
  }

  // ---- Heartbeat ---------------------------------------------------------------
  function heartbeat() {
    for (const client of [...clients.values()]) {
      if (client.closed) continue;
      if (!client.alive) {
        client.closed = true;
        stopWatch(client);
        release(client);
        clients.delete(client.ws);
        client.ws.terminate(); // missed a full ping interval
        continue;
      }
      // Revalidate cookie sessions. A live, answering socket counts as activity
      // and slides the idle deadline, but never past the absolute TTL. A session
      // that has ended closes the socket (usually already done by onEnd).
      if (client.session && !browserSessions.sessions.refresh(client.session.ref)) {
        drop(client, CLOSE.POLICY_VIOLATION, 'session_expired');
        continue;
      }
      client.alive = false;
      try { client.ws.ping(); } catch { /* close event follows */ }
    }
  }

  const unsubscribe = commandStore.events.subscribe(dispatch);
  const heartbeatTimer = setInterval(heartbeat, config.v2EventPingIntervalMs);
  heartbeatTimer.unref();
  const presenceTimer = setInterval(checkPresence, config.v2EventPresencePollMs);
  presenceTimer.unref();

  let closePromise;
  function close({ graceMs = closeGraceMs } = {}) {
    if (closePromise) return closePromise;
    closing = true;
    clearInterval(heartbeatTimer);
    clearInterval(presenceTimer);
    unsubscribe();
    offSessionEnd?.();
    for (const client of clients.values()) { client.closed = true; stopWatch(client); release(client); }
    clients.clear();
    sessionClients.clear();
    closePromise = Promise.all([...sockets].map(ws => new Promise(resolve => {
      if (ws.readyState === ws.CLOSED) { resolve(); return; }
      const timer = setTimeout(() => ws.terminate(), graceMs);
      ws.once('close', () => { clearTimeout(timer); resolve(); });
      try { ws.close(CLOSE.GOING_AWAY, 'server_shutdown'); } catch { ws.terminate(); }
    }))).then(() => new Promise(resolve => wss.close(() => resolve())));
    return closePromise;
  }

  return {
    handleUpgrade, close, checkPresence,
    get clientCount() { return clients.size; },
    get sessionClientCount() { let count = 0; for (const set of sessionClients.values()) count += set.size; return count; }
  };
}

module.exports = { createV2EventStream, parseSince };
