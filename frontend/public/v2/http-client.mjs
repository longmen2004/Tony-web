// V2 HTTP client (Phase 2, step 1). Contract: contracts/openapi-v0.1.yaml.
//
// Used only through bridge.mjs (robot list, state, capabilities, command status,
// the global Stop, the read-only Status -> Positions servo read, the
// Settings -> Board connection GET/PUT with ETag/If-Match, the Status ->
// Set ID write POST /servos/id-changes, the Settings -> Camera config
// GET/PUT with ETag/If-Match, the Pose Designer actions list/save
// GET/POST /actions and the Control mode session GET/PUT/DELETE
// /mode-session), and only
// when the host enables V2 (host.mjs). All other
// V1 calls (ui-core.mjs requestApi) are unchanged.
//
// Credential rules (contracts/README.md decision 14, phase1-compatibility.md):
// - The bearer credential is asked for on every request from a caller-supplied
//   provider. This module never stores, caches, logs or serializes it. It is not
//   read from or written to localStorage, sessionStorage, cookies or the URL.
// - It goes only in the Authorization header, and only to the configured origin
//   under /api/v2. Paths are built from validated IDs, redirects are refused
//   (so the header is never forwarded) and cookies/referrer are not sent.
// - Errors carry sanitized RFC 9457 fields only. They never include headers, the
//   credential or the underlying fetch error.
//
// Browser session mode (Phase 3 step 2, `session: true`), mutually exclusive
// with getCredential so a request never carries two credentials:
// - No Authorization header. The gateway's HttpOnly cookie is sent by the
//   browser (`credentials: 'include'`) to the one configured origin only.
// - `referrerPolicy: 'same-origin'`, because 'no-referrer' makes browsers send
//   `Origin: null` on a POST and the gateway requires the exact Origin.
// - Every POST/PUT/DELETE (Stop, the read-only servo status read, the board channel
//   save, the servo ID change, the camera config save, the user action save,
//   the mode session start/stop) carries X-CSRF-Token. The token comes from GET /auth/session,
//   is kept only in this closure and is forgotten after any 401/403. If it
//   cannot be obtained, Stop fails with `credential_unavailable` *before* the
//   POST is built (status 0), so the caller may still send its V1 Stop.
// - login(password) / logout() (Phase 3 step 3). The password is used once as
//   the JSON body of POST /auth/login and is never kept, logged, returned or
//   put in an error. Login and logout always forget the previous CSRF token.
//   Logout sends the session's CSRF token; a missing session is reported as
//   `credential_unavailable` with status 0 (nothing was sent).
// - autoSession() (localhost only): POST /auth/auto-session with the fixed
//   header X-RCSA-Auto-Session: 1 and no body. Used by session-controller.mjs
//   only when the same-origin gateway advertises it in /api/health.
//
// Outcome rules (contracts/problem-types.md):
// - Nothing is retried automatically. A mutation (Stop) whose response was lost
//   reports outcome "unknown": it may have reached the robot. The caller
//   reconciles through GET /commands/{id}, or repeats Stop with the SAME
//   Idempotency-Key so the gateway never executes it twice.
export const V2_BASE_PATH = '/api/v2';
export const ROBOT_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
export const COMMAND_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const FINISH_BEHAVIORS = Object.freeze(['hold', 'stand_slow']);
export const OUTCOMES = Object.freeze(['not_executed', 'rejected', 'executed', 'partial', 'unknown']);
const DEFAULT_TIMEOUT_MS = 10000;
// Visible ASCII only: rules out CR/LF header injection and whitespace padding.
const CREDENTIAL_PATTERN = /^[\x21-\x7e]{1,4096}$/;
const CSRF_PATTERN = /^[A-Za-z0-9_-]{16,256}$/;
// The gateway's login secret is 24-1024 characters; anything outside 1-1024 can
// never succeed, so it is refused locally without spending a rate-limit attempt.
export const LOGIN_PASSWORD_MAX = 1024;
// Bus servo IDs a status read may name (254 is broadcast) and the position range.
export const SERVO_ID_MAX = 253;
const SERVO_TICKS_MAX = 1000;
// V2 board channel names (the Pi/V1 name for `uart` is `gpio`; bridge.mjs maps).
export const BOARD_CHANNELS = Object.freeze(['usb', 'uart']);
// V2 camera sources (Settings -> Camera).
export const CAMERA_BACKENDS = Object.freeze(['usb', 'csi']);
// The gateway reads, writes (Pi timeout 15 s) and reads back in one PUT.
export const CAMERA_SAVE_TIMEOUT_MS = 30000;
// Pose Designer user actions (Phase 4 step 6). Same limits as the Pi / V1
// SaveUserAction: names, at most 64 frames, 1-253 bus IDs, 0-1000 pulses.
export const ACTION_NAME_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
export const ACTION_MAX_FRAMES = 64;
export const ACTION_LIBRARY = 'UserActions';
// The gateway forwards one SaveUserAction to the Pi (file write on the Pi).
export const ACTION_SAVE_TIMEOUT_MS = 30000;
export const RECOVERY_ID_PATTERN = /^[0-9a-f]{32}$/;
// Control -> Mode Session (Phase 5 step 3). Mode 1 is driven by a person
// (manual_pc or gamepad); modes 2-18 run by themselves (automatic).
export const MODE_SESSION_PHASES = Object.freeze(['idle', 'loading', 'ready', 'starting', 'active', 'stopping', 'failed']);
export const MODE_INPUT_METHODS = Object.freeze(['automatic', 'manual_pc', 'gamepad']);
export const validModeTarget = (modeId, inputMethod) => Number.isInteger(modeId) && modeId >= 1 && modeId <= 18
  && (modeId === 1 ? ['manual_pc', 'gamepad'].includes(inputMethod) : inputMethod === 'automatic');
// { loaded_mode_id, running, phase, last_error } -> frozen copy, or null when
// the shape is wrong. Used for GET /mode-session and for command results.
export function modeSessionFrom(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const mode = value.loaded_mode_id;
  if (!(mode === null || (Number.isInteger(mode) && mode >= 1 && mode <= 18))
    || typeof value.running !== 'boolean' || !MODE_SESSION_PHASES.includes(value.phase)) return null;
  return Object.freeze({
    loaded_mode_id: mode, running: value.running, phase: value.phase,
    last_error: typeof value.last_error === 'string' ? value.last_error.slice(0, 300) : null
  });
}
// An entity tag as sent in ETag / If-Match: quoted visible ASCII (no `"` inside).
const ETAG_PATTERN = /^(W\/)?"[\x21\x23-\x7e]{1,254}"$/;

export class V2Problem extends Error {
  constructor({ status = 0, code = 'internal_error', title, type, outcome = 'unknown', retryable = false, detail } = {}) {
    super(title || 'The V2 request did not complete.');
    this.name = 'V2Problem';
    this.status = status;
    this.code = code;
    this.type = type || 'urn:rcsa:problem:' + code;
    this.outcome = OUTCOMES.includes(outcome) ? outcome : 'unknown';
    this.retryable = retryable === true;
    if (detail !== undefined) this.detail = detail;
  }
  toJSON() {
    const { status, code, type, outcome, retryable, detail } = this;
    return { title: this.message, status, code, type, outcome, retryable, ...(detail !== undefined ? { detail } : {}) };
  }
}

// In-memory credential holder for callers that have nowhere safer to keep it.
// The value lives only in this closure: it is not an enumerable property and it
// is redacted from JSON, String() and util.inspect-style dumps.
export function createCredentialHolder() {
  let value = null;
  return Object.freeze({
    set(next) {
      if (typeof next !== 'string' || !CREDENTIAL_PATTERN.test(next)) throw new V2Problem({ code: 'invalid_credential', title: 'The V2 credential is not in a valid format.', outcome: 'not_executed' });
      value = next;
    },
    clear() { value = null; },
    get() { return value; },
    get present() { return value !== null; },
    toJSON() { return '[redacted]'; },
    toString() { return '[redacted]'; }
  });
}

function text(value, max = 500) {
  return typeof value === 'string' ? value.slice(0, max) : undefined;
}

function problemFromBody(status, body, mutation) {
  const fallbackOutcome = status >= 500 ? 'unknown' : 'not_executed';
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return new V2Problem({ status, code: 'http_error', title: `The gateway answered ${status}.`, outcome: mutation ? fallbackOutcome : 'not_executed', retryable: status === 503 });
  }
  const code = text(body.code, 80) && /^[a-z0-9_]+$/.test(body.code) ? body.code : 'http_error';
  return new V2Problem({
    status,
    code,
    title: text(body.title) || `The gateway answered ${status}.`,
    type: text(body.type, 200),
    outcome: OUTCOMES.includes(body.outcome) ? body.outcome : fallbackOutcome,
    retryable: body.retryable === true,
    detail: text(body.detail)
  });
}

export function createV2Client({
  getCredential,
  session = false,
  fetch: fetchImpl = globalThis.fetch,
  origin = globalThis.location?.origin,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  randomUUID = () => globalThis.crypto.randomUUID()
} = {}) {
  if (session === true && getCredential !== undefined) {
    throw new TypeError('Use either the browser session or a bearer credential provider, not both');
  }
  if (session !== true && typeof getCredential !== 'function') throw new TypeError('getCredential must be a function');
  if (typeof fetchImpl !== 'function') throw new TypeError('fetch is not available');
  let base;
  try { base = new URL(origin); } catch { throw new TypeError('A valid origin is required'); }
  if (base.protocol !== 'https:' && base.protocol !== 'http:') throw new TypeError('The origin must be http or https');
  const expectedOrigin = base.origin;
  let csrfToken = null; // session mode only; never exposed

  function robotPath(robotId) {
    if (typeof robotId !== 'string' || !ROBOT_ID_PATTERN.test(robotId)) {
      throw new V2Problem({ status: 0, code: 'invalid_request', title: 'Invalid robot ID.', outcome: 'not_executed' });
    }
    return `/robots/${encodeURIComponent(robotId)}`;
  }

  async function credential() {
    let value;
    try { value = await getCredential(); } catch { value = null; }
    if (typeof value !== 'string' || !CREDENTIAL_PATTERN.test(value)) {
      throw new V2Problem({ status: 0, code: 'credential_unavailable', title: 'No V2 credential is available in this browser session.', outcome: 'not_executed' });
    }
    return value;
  }

  async function request(method, path, { body, idempotencyKey, ifMatch, signal, mutation = false, csrf, autoSession = false, allowEmpty = false, timeoutMs: requestTimeoutMs = timeoutMs } = {}) {
    const url = new URL(V2_BASE_PATH + path, expectedOrigin);
    if (url.origin !== expectedOrigin || !url.pathname.startsWith(V2_BASE_PATH + '/')) {
      throw new V2Problem({ code: 'invalid_request', title: 'Refusing to send the credential outside the V2 API.', outcome: 'not_executed' });
    }
    const headers = { Accept: 'application/json, application/problem+json' };
    if (session) { if (csrf !== undefined) headers['X-CSRF-Token'] = csrf; }
    else headers.Authorization = 'Bearer ' + await credential();
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (idempotencyKey !== undefined) headers['Idempotency-Key'] = idempotencyKey;
    if (ifMatch !== undefined) headers['If-Match'] = ifMatch;
    if (autoSession) headers['X-RCSA-Auto-Session'] = '1'; // fixed marker, not a secret

    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, requestTimeoutMs);
    const onAbort = () => controller.abort();
    if (signal?.aborted) controller.abort(); else signal?.addEventListener('abort', onAbort, { once: true });

    let response, raw;
    try {
      response = await fetchImpl(url.href, {
        method, headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
        cache: 'no-store', redirect: 'error',
        ...(session
          ? { credentials: 'include', referrerPolicy: 'same-origin' }
          : { credentials: 'omit', referrerPolicy: 'no-referrer' })
      });
      raw = await response.text();
    } catch {
      // The request may have reached the gateway before the failure.
      const code = timedOut ? 'timeout' : signal?.aborted ? 'aborted' : 'network_error';
      throw new V2Problem({
        code,
        title: timedOut ? 'The gateway did not answer in time.' : signal?.aborted ? 'The request was cancelled.' : 'The gateway could not be reached.',
        outcome: mutation ? 'unknown' : 'not_executed',
        retryable: !mutation
      });
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }

    let parsed;
    try { parsed = raw ? JSON.parse(raw) : undefined; } catch { parsed = undefined; }
    // A refused session (or CSRF token) is never reused for the next write.
    if (session && (response.status === 401 || response.status === 403)) csrfToken = null;
    if (!response.ok) throw problemFromBody(response.status, parsed, mutation);
    if (allowEmpty && response.status === 204) return { data: null, status: 204, headers: response.headers };
    if (!parsed || typeof parsed !== 'object' || parsed.data === undefined || parsed.data === null) {
      throw new V2Problem({ status: response.status, code: 'invalid_response', title: 'The gateway sent an unreadable response.', outcome: mutation ? 'unknown' : 'not_executed' });
    }
    return { data: parsed.data, status: response.status, headers: response.headers };
  }

  function boardUnreadable(status, outcome) {
    return new V2Problem({ status, code: 'invalid_response', title: 'The gateway sent an unreadable board connection status.', outcome });
  }

  // { data: { saved, active, restart_required } } + ETag header -> frozen copy.
  // Unknown fields are dropped. A missing/invalid ETag becomes null here.
  function boardChannelFrom(result, outcome) {
    const data = result.data;
    if (!data || typeof data !== 'object' || Array.isArray(data)
      || !BOARD_CHANNELS.includes(data.saved) || !BOARD_CHANNELS.includes(data.active) || typeof data.restart_required !== 'boolean') {
      throw boardUnreadable(result.status, outcome);
    }
    const etag = result.headers?.get?.('etag');
    return Object.freeze({
      data: Object.freeze({ saved: data.saved, active: data.active, restart_required: data.restart_required }),
      etag: typeof etag === 'string' && ETAG_PATTERN.test(etag) ? etag : null
    });
  }

  // ---------- Camera config (Phase 4 step 5) ----------
  // A camera object: backend usb|csi, whole width/height, finite fps. Only known
  // simple fields are copied (usb_device / csi_index may be 'auto', a number or a path).
  function cameraFrom(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value) || !CAMERA_BACKENDS.includes(value.backend)
      || !Number.isInteger(value.width) || !Number.isInteger(value.height) || !Number.isFinite(value.fps)) return null;
    const copy = {};
    for (const key of ['backend', 'width', 'height', 'fps', 'usb_device', 'csi_index']) {
      const field = value[key];
      if (field === null || typeof field === 'number' || (typeof field === 'string' && field.length <= 512)) copy[key] = field;
    }
    return Object.freeze(copy);
  }
  // { data: { saved, applied, restart_required } } + ETag -> frozen copy. A missing
  // or invalid ETag becomes null here.
  function cameraConfigFrom(result, outcome) {
    const data = result.data;
    const saved = cameraFrom(data?.saved), applied = cameraFrom(data?.applied);
    if (!saved || !applied || (data.restart_required !== undefined && typeof data.restart_required !== 'boolean')) {
      throw new V2Problem({ status: result.status, code: 'invalid_response', title: 'The gateway sent an unreadable camera configuration.', outcome });
    }
    const etag = result.headers?.get?.('etag');
    return Object.freeze({
      data: Object.freeze({ saved, applied, restart_required: data.restart_required === true }),
      etag: typeof etag === 'string' && ETAG_PATTERN.test(etag) ? etag : null
    });
  }

  // ---------- Pose Designer user actions (Phase 4 step 6) ----------
  // { name, library: 'UserActions', frame_count, duration_ms } -> frozen copy, or null.
  function actionSummaryFrom(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value) || typeof value.name !== 'string' || !ACTION_NAME_PATTERN.test(value.name)
      || value.library !== ACTION_LIBRARY || !Number.isSafeInteger(value.frame_count) || value.frame_count < 1
      || !Number.isSafeInteger(value.duration_ms) || value.duration_ms < 0) return null;
    return Object.freeze({ name: value.name, library: ACTION_LIBRARY, frame_count: value.frame_count, duration_ms: value.duration_ms });
  }
  // One frame as SaveUserAction takes it: { duration_ms, servos: { "id": pulse } }.
  // Returns a fresh copy (string keys in ID order), or null if anything is off.
  function actionFrameFrom(frame) {
    if (!frame || typeof frame !== 'object' || Array.isArray(frame) || Object.keys(frame).some(key => key !== 'duration_ms' && key !== 'servos')
      || !Number.isSafeInteger(frame.duration_ms) || frame.duration_ms < 1
      || !frame.servos || typeof frame.servos !== 'object' || Array.isArray(frame.servos)) return null;
    const entries = Object.entries(frame.servos);
    if (!entries.length) return null;
    const servos = [];
    for (const [key, pulse] of entries) {
      const id = /^[1-9]\d{0,2}$/.test(key) ? Number(key) : NaN;
      if (!(id >= 1 && id <= SERVO_ID_MAX) || !Number.isSafeInteger(pulse) || pulse < 0 || pulse > SERVO_TICKS_MAX) return null;
      servos.push([id, pulse]);
    }
    servos.sort((a, b) => a[0] - b[0]);
    return { duration_ms: frame.duration_ms, servos: Object.fromEntries(servos.map(([id, pulse]) => [String(id), pulse])) };
  }

  // A 202 command envelope -> { command, commandId, location, replayed }. Only a
  // 202 with a command ID (and, when present, the exact Location of that
  // command) is accepted; anything else means we cannot follow the command, so
  // it is outcome `unknown`.
  const workspaceKey = key => typeof key === 'string' && key.length >= 16 && key.length <= 128 && /^[\x21-\x7e]+$/.test(key);

  function acceptedCommand(result, robotId, what) {
    const command = result.data;
    const expected = command && typeof command.id === 'string' && COMMAND_ID_PATTERN.test(command.id)
      ? `${V2_BASE_PATH}${robotPath(robotId)}/commands/${command.id}` : null;
    const location = result.headers.get('location');
    if (result.status !== 202 || !expected || (location !== null && location !== expected)) {
      throw new V2Problem({ status: result.status, code: 'invalid_response', title: `The gateway did not return a readable ${what} command.`, outcome: 'unknown' });
    }
    return { command, commandId: command.id, location: expected, replayed: result.headers.get('idempotency-replayed') === 'true' };
  }

  function objectData(result) {
    if (typeof result.data !== 'object' || Array.isArray(result.data)) {
      throw new V2Problem({ status: result.status, code: 'invalid_response', title: 'The gateway sent an unreadable response.', outcome: 'not_executed' });
    }
    return result.data;
  }

  // Session mode: reads the current session and keeps its CSRF token in this
  // closure. Returns only non-secret fields.
  function acceptSession(result) {
    const data = objectData(result);
    if (data.authenticated !== true || typeof data.csrf_token !== 'string' || !CSRF_PATTERN.test(data.csrf_token)) {
      throw new V2Problem({ status: result.status, code: 'invalid_response', title: 'The gateway sent an unreadable session.', outcome: 'not_executed' });
    }
    csrfToken = data.csrf_token;
    return { authenticated: true, expiresAt: text(data.expires_at, 64) ?? null, idleExpiresAt: text(data.idle_expires_at, 64) ?? null };
  }

  async function loadSession({ signal } = {}) {
    if (!session) throw new TypeError('loadSession is only available in browser session mode');
    csrfToken = null;
    return acceptSession(await request('GET', '/auth/session', { signal }));
  }

  // Sends the password once as the login body. It is not kept anywhere: not in
  // this closure, not in the result, not in a thrown error.
  async function login(password, { signal } = {}) {
    if (!session) throw new TypeError('login is only available in browser session mode');
    csrfToken = null;
    if (typeof password !== 'string' || password.length < 1 || password.length > LOGIN_PASSWORD_MAX) {
      throw new V2Problem({ status: 0, code: 'invalid_request', title: 'Enter the API V2 login secret.', outcome: 'not_executed' });
    }
    return acceptSession(await request('POST', '/auth/login', { body: { password }, signal }));
  }

  // Localhost auto-session (V2_BROWSER_AUTO_LOCALHOST). One POST with no body
  // and the fixed X-RCSA-Auto-Session marker; the gateway answers with the same
  // HttpOnly cookie and session body as a login. Nothing secret is sent.
  async function autoSession({ signal } = {}) {
    if (!session) throw new TypeError('autoSession is only available in browser session mode');
    csrfToken = null;
    return acceptSession(await request('POST', '/auth/auto-session', { signal, autoSession: true }));
  }

  // Revokes the current session on the gateway. The CSRF token is forgotten
  // whatever happens, so a later write must read the session again.
  async function logout({ signal } = {}) {
    if (!session) throw new TypeError('logout is only available in browser session mode');
    try {
      const csrf = await csrfForWrite(signal);
      await request('POST', '/auth/logout', { signal, csrf, allowEmpty: true });
    } finally {
      csrfToken = null;
    }
  }

  // The CSRF token for a write (or any other POST, such as the read-only
  // servo status read), fetched first if needed. Any failure here is reported
  // as "nothing was sent" (status 0) because the POST was not built.
  async function csrfForWrite(signal) {
    if (csrfToken) return csrfToken;
    try { await loadSession({ signal }); } catch { csrfToken = null; }
    if (!csrfToken) {
      throw new V2Problem({ status: 0, code: 'credential_unavailable', title: 'No V2 browser session is available.', outcome: 'not_executed' });
    }
    return csrfToken;
  }

  return Object.freeze({
    mode: session ? 'session' : 'bearer',
    ...(session ? { loadSession, login, logout, autoSession } : {}),
    async listRobots({ signal } = {}) {
      const result = await request('GET', '/robots', { signal });
      if (!Array.isArray(result.data)) throw new V2Problem({ status: result.status, code: 'invalid_response', title: 'The gateway sent an unreadable response.', outcome: 'not_executed' });
      return result.data;
    },
    async getState(robotId, { signal } = {}) {
      return objectData(await request('GET', robotPath(robotId) + '/state', { signal }));
    },
    async getCapabilities(robotId, { signal } = {}) {
      return objectData(await request('GET', robotPath(robotId) + '/capabilities', { signal }));
    },
    async getCommand(robotId, commandId, { signal } = {}) {
      if (typeof commandId !== 'string' || !COMMAND_ID_PATTERN.test(commandId)) {
        throw new V2Problem({ code: 'invalid_request', title: 'Invalid command ID.', outcome: 'not_executed' });
      }
      return objectData(await request('GET', `${robotPath(robotId)}/commands/${commandId}`, { signal }));
    },
    async getRecovery(robotId, { signal } = {}) {
      return objectData(await request('GET', robotPath(robotId) + '/recovery', { signal }));
    },
    async decideRecovery(robotId, recoveryId, decision, { signal } = {}) {
      if (typeof recoveryId !== 'string' || !RECOVERY_ID_PATTERN.test(recoveryId) || !['approve', 'decline'].includes(decision)) {
        throw new V2Problem({ status: 0, code: 'invalid_request', title: 'A valid recovery ID and decision are required.', outcome: 'not_executed' });
      }
      const csrf = session ? await csrfForWrite(signal) : undefined;
      const result = await request('POST', `${robotPath(robotId)}/recovery/${recoveryId}/decisions`, {
        body: { decision }, signal, mutation: true, csrf
      });
      const command = result.data;
      if (result.status !== 202 || !command || typeof command.id !== 'string' || !COMMAND_ID_PATTERN.test(command.id)) {
        throw new V2Problem({ status: result.status, code: 'invalid_response', title: 'The gateway did not return a recovery command ID.', outcome: 'unknown' });
      }
      return { command, commandId: command.id };
    },
    // Read-only servo position read (Phase 4 step 2, Status -> Positions).
    // It is a POST, so session mode sends the CSRF token (fetched first if
    // needed; if that fails nothing is sent: status 0 credential_unavailable).
    // Not a mutation and never retried here. Returns a sanitized array
    // [{ id, responding, position_ticks|null, error|null }]; anything that does
    // not match the request (unknown or duplicate IDs, wrong types) is
    // `invalid_response`, so the caller never shows half-trusted readings.
    async readServoStatus(robotId, ids, { signal, timeoutMs: readTimeoutMs } = {}) {
      const path = robotPath(robotId) + '/servos/status-reads';
      if (!Array.isArray(ids) || ids.length < 1 || ids.length > SERVO_ID_MAX
        || ids.some(id => !Number.isInteger(id) || id < 1 || id > SERVO_ID_MAX) || new Set(ids).size !== ids.length) {
        throw new V2Problem({ status: 0, code: 'invalid_request', title: 'ids must contain 1 to 253 unique servo IDs from 1 to 253.', outcome: 'not_executed' });
      }
      const csrf = session ? await csrfForWrite(signal) : undefined;
      const result = await request('POST', path, {
        body: { ids: [...ids] }, signal, csrf,
        ...(Number.isFinite(readTimeoutMs) && readTimeoutMs > 0 ? { timeoutMs: readTimeoutMs } : {})
      });
      const unreadable = () => new V2Problem({ status: result.status, code: 'invalid_response', title: 'The gateway sent an unreadable servo status.', outcome: 'not_executed' });
      if (!Array.isArray(result.data) || result.data.length > ids.length) throw unreadable();
      const seen = new Set();
      return result.data.map(entry => {
        if (!entry || typeof entry !== 'object' || !ids.includes(entry.id) || seen.has(entry.id) || typeof entry.responding !== 'boolean') throw unreadable();
        seen.add(entry.id);
        if (entry.responding) {
          const ticks = entry.position_ticks;
          if (!Number.isInteger(ticks) || ticks < 0 || ticks > SERVO_TICKS_MAX) throw unreadable();
          return Object.freeze({ id: entry.id, responding: true, position_ticks: ticks, error: null });
        }
        if (entry.position_ticks !== undefined && entry.position_ticks !== null) throw unreadable();
        if (entry.error !== null && entry.error !== undefined && typeof entry.error !== 'string') throw unreadable();
        return Object.freeze({ id: entry.id, responding: false, position_ticks: null, error: text(entry.error, 200) ?? null });
      });
    },
    // Settings -> Board connection (Phase 4 step 3). Safe read. Returns a frozen
    // { data: { saved, active, restart_required }, etag }; both channels must be
    // usb|uart and the ETag must be present, otherwise `invalid_response`.
    async getBoardChannel(robotId, { signal } = {}) {
      const result = await request('GET', robotPath(robotId) + '/hardware/board-channel', { signal });
      const board = boardChannelFrom(result, 'not_executed');
      if (!board.etag) throw boardUnreadable(result.status, 'not_executed');
      return board;
    },
    // Conditional save of the board channel. `ifMatch` must be the ETag of the
    // read the user is looking at; it is sent as If-Match. Session mode also
    // sends X-CSRF-Token. Anything that fails before the PUT is built (bad
    // channel/ETag, no CSRF token) has status 0. After that: 412 is certain
    // `not_executed` (the board changed; read again); a lost response, timeout
    // or 5xx is outcome `unknown`. Never retried.
    async setBoardChannel(robotId, channel, { ifMatch, signal } = {}) {
      const path = robotPath(robotId) + '/hardware/board-channel';
      if (!BOARD_CHANNELS.includes(channel)) {
        throw new V2Problem({ status: 0, code: 'invalid_request', title: 'channel must be usb or uart.', outcome: 'not_executed' });
      }
      if (typeof ifMatch !== 'string' || !ETAG_PATTERN.test(ifMatch)) {
        throw new V2Problem({ status: 0, code: 'invalid_request', title: 'The current board connection ETag is required. Read it again first.', outcome: 'not_executed' });
      }
      const csrf = session ? await csrfForWrite(signal) : undefined;
      const result = await request('PUT', path, { body: { channel }, signal, mutation: true, csrf, ifMatch });
      // 200 means saved; a body we cannot read means we do not know what was saved.
      return boardChannelFrom(result, 'unknown');
    },
    // Settings -> Camera config (Phase 4 step 5). Safe read. Returns a frozen
    // { data: { saved, applied, restart_required }, etag }; the ETag must be
    // present, otherwise `invalid_response`. Preview start/stop is not here (V1).
    async getCameraConfig(robotId, { signal } = {}) {
      const result = await request('GET', robotPath(robotId) + '/camera/config', { signal });
      const camera = cameraConfigFrom(result, 'not_executed');
      if (!camera.etag) throw new V2Problem({ status: result.status, code: 'invalid_response', title: 'The gateway sent a camera configuration without an ETag.', outcome: 'not_executed' });
      return camera;
    },
    // Conditional save of the camera config (If-Match = the ETag of the read on
    // screen). Body is exactly the settings object (backend, width, height, fps
    // plus usb_device or csi_index). Anything refused before the PUT is built
    // (bad settings / ETag, no CSRF token) has status 0. After that: 412 is certain
    // `not_executed`; a lost reply, timeout, 5xx or unreadable 200 is outcome
    // `unknown`. Never retried.
    async setCameraConfig(robotId, settings, { ifMatch, signal } = {}) {
      const path = robotPath(robotId) + '/camera/config';
      const body = cameraFrom(settings);
      if (!body || Object.keys(body).length !== Object.keys(settings).length) {
        throw new V2Problem({ status: 0, code: 'invalid_request', title: 'The camera settings are not valid.', outcome: 'not_executed' });
      }
      if (typeof ifMatch !== 'string' || !ETAG_PATTERN.test(ifMatch)) {
        throw new V2Problem({ status: 0, code: 'invalid_request', title: 'The current camera configuration ETag is required. Read it again first.', outcome: 'not_executed' });
      }
      const csrf = session ? await csrfForWrite(signal) : undefined;
      const result = await request('PUT', path, { body: { ...body }, signal, mutation: true, csrf, ifMatch, timeoutMs: CAMERA_SAVE_TIMEOUT_MS });
      return cameraConfigFrom(result, 'unknown');
    },
    // Pose Designer -> saved actions list (Phase 4 step 6). Safe read. Returns a
    // frozen array of { name, library: 'UserActions', frame_count, duration_ms };
    // any entry that does not have that shape makes the whole answer
    // `invalid_response`, so the caller never shows a half-trusted list.
    async listActions(robotId, { signal } = {}) {
      const result = await request('GET', robotPath(robotId) + '/actions', { signal });
      const unreadable = () => new V2Problem({ status: result.status, code: 'invalid_response', title: 'The gateway sent an unreadable action list.', outcome: 'not_executed' });
      if (!Array.isArray(result.data)) throw unreadable();
      const seen = new Set();
      return Object.freeze(result.data.map(entry => {
        const action = actionSummaryFrom(entry);
        if (!action || seen.has(action.name)) throw unreadable();
        seen.add(action.name);
        return action;
      }));
    },
    // Pose Designer -> Save to robot / Save as (Phase 4 step 6). ONE
    // POST /actions with exactly { name, frames, overwrite }. Anything refused
    // before the POST is built (bad name/frames/overwrite, no credential or CSRF
    // token) has status 0. It is a mutation: a lost reply, timeout, 5xx or a
    // reply that is not a readable 201 for this action is outcome `unknown`.
    // Never retried here. Returns the frozen summary.
    async createUserAction(robotId, { name, frames, overwrite, signal } = {}) {
      const path = robotPath(robotId) + '/actions';
      const invalid = title => new V2Problem({ status: 0, code: 'invalid_request', title, outcome: 'not_executed' });
      if (typeof name !== 'string' || !ACTION_NAME_PATTERN.test(name)) throw invalid('Action names use 1-64 letters, numbers, underscores or hyphens.');
      if (typeof overwrite !== 'boolean') throw invalid('overwrite must be true or false.');
      if (!Array.isArray(frames) || frames.length < 1 || frames.length > ACTION_MAX_FRAMES) throw invalid(`An action needs 1 to ${ACTION_MAX_FRAMES} frames.`);
      const body = frames.map(actionFrameFrom);
      if (body.some(frame => frame === null)) throw invalid('An action frame is not valid.');
      const csrf = session ? await csrfForWrite(signal) : undefined;
      const result = await request('POST', path, { body: { name, frames: body, overwrite }, signal, mutation: true, csrf, timeoutMs: ACTION_SAVE_TIMEOUT_MS });
      const summary = result.status === 201 ? actionSummaryFrom(result.data) : null;
      if (!summary || summary.name !== name || summary.frame_count !== body.length) {
        throw new V2Problem({ status: result.status, code: 'invalid_response', title: 'The gateway did not return a readable saved action.', outcome: 'unknown' });
      }
      return summary;
    },
    // Status -> Set ID write (Phase 4 step 4). Admits ONE isolated-servo ID
    // change; does not wait for it. Body is exactly { current_id, new_id,
    // isolated_single_servo_confirmed: true }. Anything refused before the POST
    // is built (bad IDs, same ID, bad key, no CSRF token / credential) has
    // status 0. It is a mutation: a lost reply, timeout, 5xx or unreadable 202
    // is outcome `unknown`. Only a 202 with a command ID (and, when present, the
    // exact Location of that command) is accepted. Never retried here; the key
    // is not returned, so it cannot end up in page state.
    async changeServoId(robotId, { currentId, newId, idempotencyKey, signal } = {}) {
      const path = robotPath(robotId) + '/servos/id-changes';
      const busId = value => Number.isInteger(value) && value >= 0 && value <= SERVO_ID_MAX;
      if (!busId(currentId) || !busId(newId) || currentId === newId) {
        throw new V2Problem({ status: 0, code: 'invalid_request', title: 'current_id and new_id must be different servo IDs from 0 to 253.', outcome: 'not_executed' });
      }
      if (typeof idempotencyKey !== 'string' || idempotencyKey.length < 16 || idempotencyKey.length > 128 || !/^[\x21-\x7e]+$/.test(idempotencyKey)) {
        throw new V2Problem({ status: 0, code: 'invalid_request', title: 'Idempotency-Key must contain 16 to 128 visible characters.', outcome: 'not_executed' });
      }
      const csrf = session ? await csrfForWrite(signal) : undefined;
      const result = await request('POST', path, {
        body: { current_id: currentId, new_id: newId, isolated_single_servo_confirmed: true },
        idempotencyKey, signal, mutation: true, csrf
      });
      const unreadable = () => new V2Problem({ status: result.status, code: 'invalid_response', title: 'The gateway did not return a readable ID change command.', outcome: 'unknown' });
      const command = result.data;
      if (result.status !== 202 || !command || typeof command !== 'object' || typeof command.id !== 'string' || !COMMAND_ID_PATTERN.test(command.id)) throw unreadable();
      const expected = `${V2_BASE_PATH}${robotPath(robotId)}/commands/${command.id}`;
      const location = result.headers.get('location');
      if (location !== null && location !== expected) throw unreadable();
      return { command, commandId: command.id, location: expected, replayed: result.headers.get('idempotency-replayed') === 'true' };
    },
    // Status -> Positions Servo Workspace. Each admits ONE command and does not
    // wait for it; anything refused before the request is built (bad IDs,
    // pulses, duration, key, no CSRF token / credential) has status 0. They are
    // mutations: a lost reply, timeout, 5xx or unreadable 202 is outcome
    // `unknown`. Never retried here.
    //   setServoPositions   PUT  /servos/positions  { duration_ms, positions: { "<id>": pulse } }
    //   releaseServoTorque  PUT  /servos/torque     { ids, enabled: false, physical_support_confirmed: true }
    //   moveServoPose       POST /servos/pose-moves { pose, physical_support_confirmed: true[, duration_ms] }
    async setServoPositions(robotId, { changes, durationMs, idempotencyKey, signal } = {}) {
      const invalid = title => new V2Problem({ status: 0, code: 'invalid_request', title, outcome: 'not_executed' });
      if (!Array.isArray(changes) || !changes.length || new Set(changes.map(change => change?.id)).size !== changes.length ||
        changes.some(change => !Number.isInteger(change?.id) || change.id < 1 || change.id > SERVO_ID_MAX ||
          !Number.isInteger(change.pulse) || change.pulse < 0 || change.pulse > SERVO_TICKS_MAX)) {
        throw invalid('Choose 1 or more different servo IDs, each with a pulse from 0 to 1000.');
      }
      if (!Number.isInteger(durationMs) || durationMs < 20 || durationMs > 30000) throw invalid('The duration must be 20 to 30000 ms.');
      if (!workspaceKey(idempotencyKey)) throw invalid('Idempotency-Key must contain 16 to 128 visible characters.');
      const positions = Object.fromEntries(changes.map(change => [String(change.id), change.pulse]));
      const csrf = session ? await csrfForWrite(signal) : undefined;
      const result = await request('PUT', robotPath(robotId) + '/servos/positions', {
        body: { duration_ms: durationMs, positions }, idempotencyKey, signal, mutation: true, csrf
      });
      return acceptedCommand(result, robotId, 'servo position');
    },
    async releaseServoTorque(robotId, { ids, idempotencyKey, signal } = {}) {
      const invalid = title => new V2Problem({ status: 0, code: 'invalid_request', title, outcome: 'not_executed' });
      if (!Array.isArray(ids) || !ids.length || new Set(ids).size !== ids.length || ids.some(id => !Number.isInteger(id) || id < 1 || id > SERVO_ID_MAX)) {
        throw invalid('Choose 1 or more different servo IDs.');
      }
      if (!workspaceKey(idempotencyKey)) throw invalid('Idempotency-Key must contain 16 to 128 visible characters.');
      const csrf = session ? await csrfForWrite(signal) : undefined;
      const result = await request('PUT', robotPath(robotId) + '/servos/torque', {
        body: { ids: [...ids], enabled: false, physical_support_confirmed: true }, idempotencyKey, signal, mutation: true, csrf
      });
      return acceptedCommand(result, robotId, 'torque release');
    },
    async moveServoPose(robotId, { pose, durationMs, idempotencyKey, signal } = {}) {
      const invalid = title => new V2Problem({ status: 0, code: 'invalid_request', title, outcome: 'not_executed' });
      if (!['initial', 'assembly'].includes(pose)) throw invalid('pose must be initial or assembly.');
      if (durationMs !== undefined && (pose !== 'assembly' || !Number.isInteger(durationMs) || durationMs < 100 || durationMs > 5000)) {
        throw invalid('Only the assembly pose takes a duration, from 100 to 5000 ms.');
      }
      if (!workspaceKey(idempotencyKey)) throw invalid('Idempotency-Key must contain 16 to 128 visible characters.');
      const csrf = session ? await csrfForWrite(signal) : undefined;
      const result = await request('POST', robotPath(robotId) + '/servos/pose-moves', {
        body: { pose, physical_support_confirmed: true, ...(durationMs !== undefined ? { duration_ms: durationMs } : {}) },
        idempotencyKey, signal, mutation: true, csrf
      });
      return acceptedCommand(result, robotId, 'pose');
    },
    // Control -> Mode Session (Phase 5 step 3). Safe read of the Pi's own
    // loaded/running/phase state. Returns the frozen modeSessionFrom() copy.
    async getModeSession(robotId, { signal } = {}) {
      const result = await request('GET', robotPath(robotId) + '/mode-session', { signal });
      const session = modeSessionFrom(result.data);
      if (!session) throw new V2Problem({ status: result.status, code: 'invalid_response', title: 'The gateway sent an unreadable mode session.', outcome: 'not_executed' });
      return session;
    },
    // Start: ONE PUT /mode-session with { mode_id, input_method } and the
    // caller's Idempotency-Key. Admits the command; does not wait for it.
    // Anything refused before the PUT is built (bad mode/method, bad key, no CSRF
    // token / credential) has status 0. A lost reply, timeout, 5xx or unreadable
    // 202 is outcome `unknown`. Never retried here.
    async startModeSession(robotId, { modeId, inputMethod, idempotencyKey, signal } = {}) {
      const path = robotPath(robotId) + '/mode-session';
      if (!validModeTarget(modeId, inputMethod)) {
        throw new V2Problem({ status: 0, code: 'invalid_request', title: 'Mode 1 needs manual_pc or gamepad; modes 2-18 need automatic.', outcome: 'not_executed' });
      }
      if (typeof idempotencyKey !== 'string' || idempotencyKey.length < 16 || idempotencyKey.length > 128 || !/^[\x21-\x7e]+$/.test(idempotencyKey)) {
        throw new V2Problem({ status: 0, code: 'invalid_request', title: 'Idempotency-Key must contain 16 to 128 visible characters.', outcome: 'not_executed' });
      }
      const csrf = session ? await csrfForWrite(signal) : undefined;
      const result = await request('PUT', path, { body: { mode_id: modeId, input_method: inputMethod }, idempotencyKey, signal, mutation: true, csrf });
      return acceptedCommand(result, robotId, 'mode start');
    },
    // Stop: ONE DELETE /mode-session (the contract has no Idempotency-Key here).
    // Same outcome rules as the start. Never retried here.
    async stopModeSession(robotId, { signal } = {}) {
      const path = robotPath(robotId) + '/mode-session';
      const csrf = session ? await csrfForWrite(signal) : undefined;
      const result = await request('DELETE', path, { signal, mutation: true, csrf });
      return acceptedCommand(result, robotId, 'mode stop');
    },
    // Admits a Stop; does not wait for it to finish. The returned key is what a
    // caller must reuse if it decides to repeat the request after an unknown
    // outcome. The gateway currently answers stand_slow with 501.
    async stop(robotId, { finishBehavior = 'hold', idempotencyKey, signal } = {}) {
      const path = robotPath(robotId) + '/stop';
      if (!FINISH_BEHAVIORS.includes(finishBehavior)) {
        throw new V2Problem({ code: 'invalid_request', title: 'finish_behavior must be hold or stand_slow.', outcome: 'not_executed' });
      }
      const key = idempotencyKey === undefined ? randomUUID() : idempotencyKey;
      if (typeof key !== 'string' || key.length < 16 || key.length > 128 || !/^[\x21-\x7e]+$/.test(key)) {
        throw new V2Problem({ code: 'invalid_request', title: 'Idempotency-Key must contain 16 to 128 visible characters.', outcome: 'not_executed' });
      }
      const csrf = session ? await csrfForWrite(signal) : undefined;
      const result = await request('POST', path, { body: { finish_behavior: finishBehavior }, idempotencyKey: key, signal, mutation: true, csrf });
      const command = result.data;
      if (!command || typeof command.id !== 'string' || !COMMAND_ID_PATTERN.test(command.id)) {
        throw new V2Problem({ status: result.status, code: 'invalid_response', title: 'The gateway did not return a command ID. Check the robot before repeating Stop.', outcome: 'unknown' });
      }
      // Trust Location only when it is exactly the command resource we expect.
      const expected = `${V2_BASE_PATH}${robotPath(robotId)}/commands/${command.id}`;
      const location = result.headers.get('location') === expected ? expected : null;
      return { command, commandId: command.id, location, idempotencyKey: key, replayed: result.headers.get('idempotency-replayed') === 'true' };
    }
  });
}
