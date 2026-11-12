// V2 event transport abstraction (Phase 2, step 2; Phase 3 step 2). Contract:
// contracts/asyncapi-v0.1.yaml, phase1-compatibility.md "Event stream" and
// phase3-browser-sessions.md "WebSocket".
//
// When a browser WebSocket is used: ONLY in browser session mode (host auth
// 'session') and only to the page's own origin. The gateway's HttpOnly,
// SameSite=Strict session cookie and the browser's Origin header authenticate
// the handshake. The socket is opened with the URL alone: no credential, CSRF
// token or Bearer value in the URL or a subprotocol, and nothing is ever sent
// on it (the stream is server-to-client).
//
// Bearer mode (tests / non-browser hosts) never opens a browser WebSocket: the
// browser API cannot set an Authorization header, and every workaround would
// put the token in a URL, a subprotocol or storage. It polls instead.
//
// Session WebSocket rules (createSessionEventTransport):
// - Every connection starts with a snapshot; events before it are ignored.
// - A per-robot cursor only moves forward. Events at or below it are dropped,
//   and reconnects ask for `?since=<cursor>` so the gateway replays the gap
//   (or says replay is unavailable, and the snapshot is authoritative).
// - Reconnect uses bounded exponential backoff with jitter. While the socket is
//   down, state is polled over HTTP. After WEBSOCKET_MAX_ATTEMPTS consecutive
//   failures the socket is given up for this selection; polling continues.
// - Close 1008 (the session was revoked or expired) is final: the transport
//   reports `unauthorized` and stops; it does not poll or reconnect.
//

// Polling fallback rules:
// - Each poll is GET /state through the V2 HTTP client (header auth only) and is
//   delivered as a sequence-less snapshot. No event is ever inferred, so the
//   store stays honest about what it does not know (realtime: false).
// - One request at a time, a bounded interval and exponential backoff after
//   errors. 401/403 or a missing credential stop polling; nothing hammers the
//   gateway with a bad credential.
// - Reads only. Nothing here sends a robot command.
//
// Every transport has the same shape: start(), stop(), subscribe(listener) and
// read-only kind/realtime. Listeners receive frozen messages:
//   { type: 'status', status, reason }
//   { type: 'snapshot', snapshot }   (snapshot as accepted by the robot store)
//   { type: 'event', event }         (a CloudEvents envelope; stream transports)
// Messages never contain the credential, and nothing here logs.
export const BROWSER_WEBSOCKET_UNAVAILABLE = 'browser_websocket_cannot_authenticate';
export const WEBSOCKET_UNSUPPORTED = 'websocket_unsupported';
export const WEBSOCKET_CROSS_ORIGIN = 'websocket_cross_origin';
export const WEBSOCKET_RECONNECTING = 'websocket_reconnecting';
export const WEBSOCKET_GAVE_UP = 'websocket_unavailable';
export const SESSION_ENDED = 'session_ended';
export const MIN_POLL_INTERVAL_MS = 1000;
export const MAX_POLL_INTERVAL_MS = 60000;
export const WEBSOCKET_RECONNECT_BASE_MS = 1000;
export const WEBSOCKET_RECONNECT_MAX_MS = 30000;
export const WEBSOCKET_MAX_ATTEMPTS = 6;
export const MAX_EVENT_CHARS = 262144;
const POLICY_VIOLATION = 1008;
const ROBOT_ID = /^[A-Za-z0-9_-]{1,128}$/;

function originOf(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.origin : null;
  } catch { return null; }
}

// Whether this page may open the V2 event stream. Only browser session mode,
// a WebSocket implementation and a gateway on the page's own origin qualify.
// Bearer mode (and no mode) is unavailable by design.
export function browserEventStreamSupport({
  auth = null,
  origin = globalThis.location?.origin,
  pageOrigin = globalThis.location?.origin,
  WebSocketImpl = globalThis.WebSocket
} = {}) {
  if (auth !== 'session') return Object.freeze({ available: false, reason: BROWSER_WEBSOCKET_UNAVAILABLE });
  if (typeof WebSocketImpl !== 'function') return Object.freeze({ available: false, reason: WEBSOCKET_UNSUPPORTED });
  const target = originOf(origin);
  if (!target || target !== originOf(pageOrigin)) return Object.freeze({ available: false, reason: WEBSOCKET_CROSS_ORIGIN });
  return Object.freeze({ available: true, reason: null });
}

// ws(s)://<origin>/api/v2/robots/<id>/events[?since=<n>]. Nothing else can be
// added: the robot ID is validated and since must be a safe non-negative integer.
export function eventStreamUrl(origin, robotId, since = null) {
  const base = originOf(origin);
  if (!base) throw new TypeError('A valid http or https origin is required');
  if (typeof robotId !== 'string' || !ROBOT_ID.test(robotId)) throw new TypeError('Invalid robot ID');
  const url = new URL(`/api/v2/robots/${encodeURIComponent(robotId)}/events`, base);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  if (since !== null) {
    if (!Number.isSafeInteger(since) || since < 0) throw new TypeError('since must be a non-negative integer');
    url.search = '?since=' + since;
  }
  return url.href;
}

function emitter() {
  const listeners = new Set();
  let last = null;
  return {
    emit(message) {
      const frozen = Object.freeze(message);
      if (frozen.type === 'status') last = frozen;
      for (const listener of [...listeners]) {
        try { listener(frozen); } catch (error) { queueMicrotask(() => { throw error; }); }
      }
    },
    subscribe(listener) {
      listeners.add(listener);
      // Late subscribers learn the current status immediately.
      if (last) { try { listener(last); } catch (error) { queueMicrotask(() => { throw error; }); } }
      return () => listeners.delete(listener);
    }
  };
}

export function createUnavailableTransport({ reason = BROWSER_WEBSOCKET_UNAVAILABLE } = {}) {
  const events = emitter();
  return Object.freeze({
    kind: 'unavailable',
    realtime: false,
    start() { events.emit({ type: 'status', status: 'unavailable', reason }); },
    stop() { events.emit({ type: 'status', status: 'stopped', reason: null }); },
    subscribe: events.subscribe
  });
}

function clampInterval(value, fallback) {
  const number = Number.isFinite(value) ? value : fallback;
  return Math.min(MAX_POLL_INTERVAL_MS, Math.max(MIN_POLL_INTERVAL_MS, number));
}

export function createPollingTransport({
  client, robotId,
  intervalMs = 2000,
  maxBackoffMs = 30000,
  pollingReason = BROWSER_WEBSOCKET_UNAVAILABLE,
  setTimer = setTimeout,
  clearTimer = clearTimeout
} = {}) {
  if (!client || typeof client.getState !== 'function') throw new TypeError('A V2 client is required');
  const interval = clampInterval(intervalMs, 2000);
  const maxBackoff = Math.max(interval, clampInterval(maxBackoffMs, 30000));
  const events = emitter();
  let generation = 0;
  let running = false;
  let timer = null;
  let controller = null;
  let failures = 0;

  function schedule(delay, gen) {
    timer = setTimer(() => { timer = null; poll(gen); }, delay);
  }

  function halt(status, reason) {
    running = false;
    generation++;
    events.emit({ type: 'status', status, reason });
  }

  async function poll(gen) {
    if (!running || gen !== generation) return;
    controller = new AbortController();
    let state;
    try {
      state = await client.getState(robotId, { signal: controller.signal });
    } catch (error) {
      if (gen !== generation) return; // stopped meanwhile; ignore late result
      const status = error?.status;
      const code = typeof error?.code === 'string' ? error.code : 'network_error';
      if (status === 401 || status === 403) { halt('unauthorized', code); return; }
      if (code === 'credential_unavailable' || code === 'invalid_request') { halt('unavailable', code); return; }
      failures++;
      events.emit({ type: 'status', status: 'error', reason: code });
      schedule(Math.min(maxBackoff, interval * 2 ** Math.min(failures, 10)), gen);
      return;
    } finally {
      controller = null;
    }
    if (gen !== generation) return;
    failures = 0;
    events.emit({ type: 'snapshot', snapshot: { state, source: 'http_polling' } });
    events.emit({ type: 'status', status: 'polling', reason: pollingReason });
    schedule(interval, gen);
  }

  return Object.freeze({
    kind: 'polling',
    realtime: false,
    start() {
      if (running) return;
      running = true;
      failures = 0;
      const gen = ++generation;
      events.emit({ type: 'status', status: 'connecting', reason: null });
      poll(gen);
    },
    stop() {
      if (!running) return;
      if (timer !== null) { clearTimer(timer); timer = null; }
      controller?.abort();
      halt('stopped', null);
    },
    subscribe: events.subscribe
  });
}

// Parses one stream frame. Anything that is not a bounded JSON CloudEvents
// envelope for this robot with a safe sequence is ignored.
function parseFrame(data, robotId) {
  if (typeof data !== 'string' || data.length > MAX_EVENT_CHARS) return null;
  let event;
  try { event = JSON.parse(data); } catch { return null; }
  if (!event || typeof event !== 'object' || Array.isArray(event)) return null;
  if (event.specversion !== '1.0' || typeof event.type !== 'string' || event.robot_id !== robotId) return null;
  if (!Number.isSafeInteger(event.sequence) || event.sequence < 0) return null;
  return event;
}

// Browser session mode only (see the header). Never sends a frame, never sends
// a robot command, and never carries a credential in the URL or a subprotocol.
export function createSessionEventTransport({
  client, robotId,
  origin = globalThis.location?.origin,
  WebSocketImpl = globalThis.WebSocket,
  intervalMs = 10000,
  maxBackoffMs = 30000,
  reconnectBaseMs = WEBSOCKET_RECONNECT_BASE_MS,
  reconnectMaxMs = WEBSOCKET_RECONNECT_MAX_MS,
  maxAttempts = WEBSOCKET_MAX_ATTEMPTS,
  random = Math.random,
  setTimer = setTimeout,
  clearTimer = clearTimeout
} = {}) {
  if (!client || typeof client.getState !== 'function') throw new TypeError('A V2 client is required');
  if (typeof WebSocketImpl !== 'function') throw new TypeError('A WebSocket implementation is required');
  eventStreamUrl(origin, robotId); // validates the origin and robot ID up front
  const base = Math.max(100, Number.isFinite(reconnectBaseMs) ? reconnectBaseMs : WEBSOCKET_RECONNECT_BASE_MS);
  const cap = Math.max(base, Math.min(300000, Number.isFinite(reconnectMaxMs) ? reconnectMaxMs : WEBSOCKET_RECONNECT_MAX_MS));
  const attemptLimit = Math.max(1, Math.min(100, Number.isInteger(maxAttempts) ? maxAttempts : WEBSOCKET_MAX_ATTEMPTS));
  const events = emitter();
  let running = false;
  let generation = 0;
  let socket = null;
  let live = false;
  let cursor = null;     // highest sequence applied; only moves forward within a stream
  let failures = 0;      // consecutive connections that ended without a snapshot
  let gaveUp = false;
  let reconnectTimer = null;
  let poller = null;     // { transport, off } while the HTTP fallback runs

  const status = (value, reason) => events.emit({ type: 'status', status: value, reason });

  function startPolling() {
    if (poller) return;
    const gen = generation;
    const transport = createPollingTransport({ client, robotId, intervalMs, maxBackoffMs, setTimer, clearTimer });
    const current = { transport, off: null };
    poller = current;
    current.off = transport.subscribe(message => {
      if (gen !== generation || poller !== current) return;
      if (message.type === 'snapshot') { if (!live) events.emit({ type: 'snapshot', snapshot: message.snapshot }); return; }
      if (message.type !== 'status') return;
      // A refused session over HTTP ends everything, including reconnects.
      if (message.status === 'unauthorized' || message.status === 'unavailable') { halt(message.status, message.reason); return; }
      if (live) return;
      if (message.status === 'polling') status('polling', gaveUp ? WEBSOCKET_GAVE_UP : WEBSOCKET_RECONNECTING);
      else if (message.status === 'error') status('error', message.reason);
    });
    transport.start();
  }
  function stopPolling() {
    if (!poller) return;
    const current = poller;
    poller = null;
    current.off?.();
    current.transport.stop();
  }
  function clearReconnect() {
    if (reconnectTimer !== null) { clearTimer(reconnectTimer); reconnectTimer = null; }
  }
  function closeSocket() {
    const ws = socket;
    socket = null;
    live = false;
    if (!ws) return;
    ws.onopen = ws.onmessage = ws.onerror = ws.onclose = null;
    try { ws.close(); } catch { /* already closed */ }
  }
  function halt(value, reason) {
    if (!running) return;
    running = false;
    generation++;
    clearReconnect();
    closeSocket();
    stopPolling();
    status(value, reason);
  }

  // Sets the cursor from a snapshot. After a resume with replay available, the
  // replayed events (cursor+1 .. latest) still follow, so the cursor stays put.
  // Otherwise the snapshot is the new baseline.
  function acceptSnapshot(event) {
    const data = event.data;
    if (!data || typeof data !== 'object' || !Number.isSafeInteger(data.latest_sequence)) return false;
    const resume = data.resume && typeof data.resume === 'object' ? data.resume : null;
    const replaying = cursor !== null && resume?.replay_available === true
      && resume.requested_after === cursor && resume.replay_from !== null;
    if (!replaying) cursor = event.sequence;
    return true;
  }

  function lost(gen, code) {
    if (!running || gen !== generation) return;
    if (code === POLICY_VIOLATION) { halt('unauthorized', SESSION_ENDED); return; }
    failures++;
    if (failures >= attemptLimit) gaveUp = true;
    // HTTP keeps the state fresh meanwhile and detects a refused session (401),
    // which the browser WebSocket API cannot report.
    if (!poller) { status('connecting', WEBSOCKET_RECONNECTING); startPolling(); }
    else if (gaveUp) status('polling', WEBSOCKET_GAVE_UP);
    if (!running || gen !== generation || gaveUp) return;
    const ceiling = Math.min(cap, base * 2 ** Math.min(failures - 1, 20));
    const jitter = Math.min(1, Math.max(0, Number(random()) || 0));
    const delay = Math.round(ceiling / 2 + (ceiling / 2) * jitter);
    reconnectTimer = setTimer(() => { reconnectTimer = null; connect(gen); }, delay);
  }

  function connect(gen) {
    if (!running || gen !== generation) return;
    let ws;
    // The URL is the only argument: no subprotocol, nothing secret.
    try { ws = new WebSocketImpl(eventStreamUrl(origin, robotId, cursor)); } catch { lost(gen, null); return; }
    socket = ws;
    let synced = false;
    ws.onmessage = message => {
      if (socket !== ws || gen !== generation) return;
      const event = parseFrame(message?.data, robotId);
      if (!event) return;
      if (event.type === 'robot.state.snapshot') {
        if (!acceptSnapshot(event)) return;
        synced = true;
        failures = 0;
        events.emit({ type: 'event', event });
        if (!live) { live = true; stopPolling(); status('live', null); }
        return;
      }
      if (!synced || event.sequence <= cursor) return; // before the snapshot, or a duplicate
      cursor = event.sequence;
      events.emit({ type: 'event', event });
    };
    ws.onerror = () => { /* a close event always follows */ };
    ws.onclose = closeEvent => {
      if (socket !== ws) return;
      socket = null;
      live = false;
      lost(gen, closeEvent?.code);
    };
  }

  return Object.freeze({
    get kind() { return live || !poller ? 'websocket' : 'polling'; },
    get realtime() { return live; },
    start() {
      if (running) return;
      running = true;
      failures = 0;
      gaveUp = false;
      const gen = ++generation;
      status('connecting', null);
      connect(gen);
    },
    stop() { halt('stopped', null); },
    subscribe: events.subscribe
  });
}

// Picks the safest transport available. A session WebSocket only in browser
// session mode on the page's own origin; otherwise polling (with a client) or
// unavailable (without one).
export function selectEventTransport({ client, robotId, auth, origin, pageOrigin, WebSocketImpl, ...options } = {}) {
  if (!client) return createUnavailableTransport();
  if (browserEventStreamSupport({ auth, origin, pageOrigin, WebSocketImpl }).available) {
    return createSessionEventTransport({ client, robotId, origin, WebSocketImpl, ...options });
  }
  return createPollingTransport({ client, robotId, ...options });
}

// Feeds transport messages into a robot store (see robot-store.mjs).
export function connectTransportToStore(transport, store, robotId) {
  return transport.subscribe(message => {
    if (message.type === 'status') {
      store.dispatch({ type: 'connection/status', status: message.status, reason: message.reason, transport: transport.kind, realtime: transport.realtime });
    } else if (message.type === 'snapshot') {
      store.dispatch({ type: 'snapshot/received', robotId, snapshot: message.snapshot });
    } else if (message.type === 'event') {
      store.dispatch({ type: 'event/received', event: message.event });
    }
  });
}
