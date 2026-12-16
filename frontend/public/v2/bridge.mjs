// V1/V2 bridge for the page (Phase 2, steps 4-6). Contract:
// contracts/phase2-frontend.md.
//
// The page asks this bridge for exactly two things that may use V2:
//   listRobots()  - robot list and presence (safe read; falls back to V1)
//   stop(...)     - the global safety Stop as V2 `hold` (never falls back once sent)
// plus selectRobot(id), which polls GET /state (or follows the session event
// stream) and reads capabilities once, and selectedRobot(), the frozen read-only
// presence + capabilities model the page uses for the robot selector and
// Overview (Phase 4 step 1), and readServoStatus(...), the read-only Status ->
// Positions servo read (Phase 4 step 2, safe read; falls back to one V1 read),
// and readBoard(...)/saveBoard(...), Settings -> Board connection (Phase 4
// step 3: GET with one V1 fallback; PUT with If-Match, never followed by a V1
// write once the PUT may have left the browser), and changeServoId(...), the
// Status -> Set ID write only (Phase 4 step 4: one POST /servos/id-changes
// reconciled by GET /commands/{id}; never followed by a V1 write once the POST
// may have left the browser). The Set ID diagnostic and board check stay V1.
// readCameraConfig(...)/saveCameraConfig(...), Settings -> Camera config
// (Phase 4 step 5: same rules as the board connection; preview stays V1).
// listUserActions(...)/saveUserAction(...), Pose Designer saved actions list
// and Save / Save as (Phase 4 step 6: GET with one V1 fallback; one POST, never
// followed by a V1 save or a retry once it may have left the browser). Open,
// rename, delete, play, preview, torque and stops stay V1.
// startModeSession(...)/stopModeSession(...), Control mode Start and the stop
// before a mode switch (Phase 5 step 3: one PUT/DELETE /mode-session reconciled
// by GET /commands/{id}; never followed by a V1 request or a retry once it may
// have left the browser). Stop Task / Reset (stand_slow), Restart, Reboot, the
// heartbeat and mode settings stay V1. readModeSession(...), the read-only
// Control page sync with the Pi's authoritative lifecycle (Phase 5 step 4: one
// GET /mode-session, no V1 fallback, null when not known); the same single GET
// is the readback that may confirm an uncertain mode Start/Stop.
// Everything else on the page stays on V1.
//
// Routing:
// - flag 'v1' (default): every call goes straight to V1, no V2 request is sent,
//   status().visible is false (the feature is dark).
// - flag 'v2' without a host credential provider, after a 401/403, or when the
//   client cannot be built: "v1_fallback" with a clear reason. Reads and Stop
//   keep working through V1.
// - flag 'v2' with a provider (bearer mode, tests / non-browser hosts): V2.
//   The browser event stream is unavailable in this mode (event-transport.mjs),
//   so state and command status are polled.
// - flag 'v2' with auth 'session' (Phase 3 step 2): V2 over the gateway's
//   HttpOnly session cookie, never a Bearer header. The selected robot's state
//   comes from the same-origin WebSocket event stream when available, with
//   HTTP polling as the fallback. The session's CSRF token is fetched for Stop.
//   A refused session (401/403, or the stream closed 1008) switches to V1.
//
// Stop is still reconciled by GET /commands/{id} polling in both modes; the
// event stream only feeds the status store and never triggers a write.
//
// Stop rules (contracts/safety-invariants.md, problem-types.md):
// - One fresh Idempotency-Key per user action (per stop() call). Never reused
//   across presses, never retried automatically.
// - finish_behavior is always `hold`. stand_slow/Reset is not migrated.
// - Before anything is sent (no credential, robot ID V2 cannot address) the
//   bridge answers { handled: false } and the caller sends the ordinary V1
//   Stop - that is the first and only Stop of the action.
// - Once the POST may have left the browser the action belongs to V2: a
//   failure is reported (failed / outcome_unknown) and nothing else is sent,
//   neither a V2 repeat nor a V1 "second" Stop. The user decides.
// - After 202 the command is reconciled by GET /commands/{id} polling until it
//   is terminal. If confirmation cannot be obtained in time the attempt is
//   shown as outcome_unknown; still nothing is resent.
//
// The credential is requested from the host provider for each request by the
// HTTP client and never passes through, or is kept by, this module.
import { createV2Client, ROBOT_ID_PATTERN, OUTCOMES, ACTION_NAME_PATTERN, modeSessionFrom } from './http-client.mjs';
import { browserEventStreamSupport, createPollingTransport, createSessionEventTransport, connectTransportToStore } from './event-transport.mjs';
import { createRobotStore } from './robot-store.mjs';

export const STOP_PHASES = Object.freeze(['sending', 'accepted', 'running', 'succeeded', 'failed', 'cancelled', 'rejected', 'outcome_unknown']);
const TERMINAL = ['succeeded', 'failed', 'cancelled', 'rejected', 'outcome_unknown'];
const RANK = { sending: 0, accepted: 1, queued: 1, running: 2 };
const V1_STATUS = { online: 'online', offline: 'stale', stale: 'stale', conflict: 'conflict' };

const safeCode = value => typeof value === 'string' && /^[a-z0-9_]{1,64}$/.test(value) ? value : 'error';
const safeText = (value, max = 200) => typeof value === 'string' ? value.slice(0, max) : null;

// V2 robot summary -> the V1 shape the page already renders. Unknown fields
// are dropped; nothing from the V2 response is copied wholesale.
export function v1RobotFromV2(robot) {
  if (!robot || typeof robot !== 'object' || typeof robot.id !== 'string' || !ROBOT_ID_PATTERN.test(robot.id)) return null;
  const status = V1_STATUS[robot.status] || 'stale';
  const ip = typeof robot.ip === 'string' && robot.ip.length <= 64 ? robot.ip : null;
  return {
    id: robot.id,
    model: safeText(robot.model) || 'Robot',
    version: safeText(robot.version) || '',
    ip: status === 'conflict' ? null : ip,
    ips: ip && status === 'online' ? [ip] : [],
    online: status === 'online',
    status,
    conflictIds: [],
    lastSeen: safeText(robot.last_seen, 64),
    apiHealth: null
  };
}

// ---------- Selected-robot read model (Phase 4 step 1) ----------
// What the page may learn about the selected robot from V2: its presence (from a
// state snapshot or a robot.presence.changed event, never from events applied
// before a snapshot) and the capabilities the store already holds. It contains
// NO mode/ownership field: the compatibility gateway reports mode as "unknown",
// and the page's own mode state must never be taken from it. It contains no
// hardware configuration either: V1 GetHardwareConfig stays the page's source.

const BOARD_CHANNELS = ['usb', 'uart'];
const MODE_FLAGS = ['registered', 'web_ui', 'contract_tested', 'hardware_verified', 'recovery_supported', 'requires_camera'];
const bool = value => typeof value === 'boolean' ? value : null;

// Store capabilities -> a small frozen, camelCase copy of the known fields.
export function sanitizeCapabilities(caps) {
  if (!caps || typeof caps !== 'object' || typeof caps.api_version !== 'string') return null;
  const modes = Array.isArray(caps.modes) ? caps.modes.slice(0, 64).flatMap(mode => {
    if (!mode || typeof mode !== 'object' || !Number.isSafeInteger(mode.id) || mode.id < 1 || mode.id > 18) return [];
    const entry = { id: mode.id };
    for (const flag of MODE_FLAGS) entry[flag.replace(/_(\w)/g, (_, c) => c.toUpperCase())] = bool(mode[flag]);
    return [Object.freeze(entry)];
  }) : [];
  const servoCount = Number.isSafeInteger(caps.servo_count) && caps.servo_count >= 1 && caps.servo_count <= 253 ? caps.servo_count : null;
  return Object.freeze({
    apiVersion: caps.api_version.slice(0, 40),
    servoCount,
    boardChannels: Object.freeze(Array.isArray(caps.board_channels) ? [...new Set(caps.board_channels.filter(c => BOARD_CHANNELS.includes(c)))] : []),
    modes: Object.freeze(modes),
    poseDesigner: bool(caps.pose_designer),
    programRestart: bool(caps.program_restart),
    systemReboot: bool(caps.system_reboot)
  });
}

// Store robot (already sanitized there) -> presence in the page's V1 wording.
function presenceFromStore(robot) {
  const mapped = v1RobotFromV2(robot);
  if (!mapped) return null;
  return Object.freeze({
    id: mapped.id,
    status: mapped.status,
    online: mapped.online,
    ip: mapped.ip,
    ips: Object.freeze(mapped.ips),
    // null when V2 did not report it, so the page keeps its V1 value.
    model: safeText(robot.model),
    version: safeText(robot.version),
    lastSeen: mapped.lastSeen
  });
}

// Pure: what the page should change for a selected-robot read model.
// page: { demo, robot, robots, v2Capabilities }. Returns null when nothing
// changes, else { robot, robots, capabilities, presenceChanged, statusChanged,
// capabilitiesChanged }. Only presence fields of the selected robot (and its
// row in the list) are touched; mode, ownership and hardware never are.
const PRESENCE_FIELDS = ['status', 'online', 'ip', 'model', 'version', 'lastSeen'];
export function selectedRobotUpdate(page, view) {
  const matches = !!(view && page?.robot && !page.demo && view.robotId === page.robot.id);
  // The bridge hands out the same frozen object until the store's copy changes.
  const capabilities = matches ? view.capabilities : null;
  const capabilitiesChanged = capabilities !== (page?.v2Capabilities ?? null);
  const presence = matches ? view.presence : null;
  let robot = page?.robot ?? null, robots = page?.robots ?? [], presenceChanged = false, statusChanged = false;
  if (presence && robot) {
    const next = {
      ...robot,
      status: presence.status,
      online: presence.online,
      ip: presence.ip,
      ips: [...presence.ips],
      model: presence.model ?? robot.model,
      version: presence.version ?? robot.version,
      lastSeen: presence.lastSeen ?? robot.lastSeen ?? null
    };
    presenceChanged = PRESENCE_FIELDS.some(key => next[key] !== robot[key]) || next.ips.join() !== (robot.ips || []).join();
    if (presenceChanged) {
      statusChanged = next.status !== robot.status;
      const row = robots.findIndex(r => r.id === robot.id);
      if (row !== -1) {
        robots = robots.slice();
        robots[row] = { ...robots[row], status: next.status, online: next.online, ip: next.ip, ips: [...next.ips], model: next.model, version: next.version, lastSeen: next.lastSeen };
      }
      robot = next;
    }
  }
  if (!presenceChanged && !capabilitiesChanged) return null;
  return { robot, robots, capabilities, presenceChanged, statusChanged, capabilitiesChanged };
}

// ---------- Status -> Positions servo read (Phase 4 step 2) ----------
// V2 `{ id, responding, position_ticks, error }` -> the V1 servo-status reply
// the poller (controls/servo-status.mjs) already renders. V2 has no per-ID
// state beyond `responding`, so a non-responding ID is shown as `no_response`
// with the gateway's error text; an ID V2 did not report is `not_read`.
export function v1ServoStatusFromV2(entries, ids) {
  const byId = new Map((Array.isArray(entries) ? entries : []).map(entry => [entry?.id, entry]));
  return {
    servos: ids.map(id => {
      const entry = byId.get(id);
      if (!entry) return { id, state: 'not_read', position: null, error: 'Not read', sampledAt: null };
      return entry.responding === true
        ? { id, state: 'ok', position: entry.position_ticks, error: null, sampledAt: null }
        : { id, state: 'no_response', position: null, error: safeText(entry.error) || 'No position reply', sampledAt: null };
    }),
    retried: 0,
    source: 'v2'
  };
}

// V2 problem codes that are the robot's (or the bus interlock's) own answer.
// V1 would get the same answer and add load to the same bus, so these are
// shown as the V1 error the poller already understands and never fall back.
const SERVO_READ_ANSWERS = {
  robot_busy: 'ROBOT_BUSY', robot_rejected: 'ROBOT_REJECTED', robot_timeout: 'ROBOT_TIMEOUT',
  robot_unreachable: 'ROBOT_UNREACHABLE', robot_http_error: 'ROBOT_HTTP_ERROR',
  robot_method_missing: 'ROBOT_METHOD_MISSING', unsupported_hardware: 'UNSUPPORTED_HARDWARE',
  presence_stale: 'ROBOT_STALE', robot_not_found: 'ROBOT_NOT_FOUND', identity_conflict: 'IDENTITY_CONFLICT',
  robot_address_changed: 'ROBOT_ADDRESS_CHANGED', not_connected: 'NOT_CONNECTED', motion_active: 'MOTION_ACTIVE'
};
export const SERVO_READ_TIMEOUT_MS = 30000; // same as the V1 servo-status request

function servoReadError(error) {
  const reason = safeText(error?.message) || 'The servo status read failed.';
  if (error?.code === 'timeout') return Object.assign(new Error(reason), { name: 'TimeoutError' });
  return Object.assign(new Error(reason), { code: SERVO_READ_ANSWERS[error?.code] || 'V2_READ_FAILED', details: { reason } });
}

// ---------- Settings -> Board connection (Phase 4 step 3) ----------
// V2 names the Pi UART link `uart`; the Pi (V1) and the existing board panel
// call it `gpio`. Both directions are mapped here and nowhere else.
const V2_BOARD_CHANNEL = { usb: 'usb', gpio: 'uart' };
const V1_BOARD_CHANNEL = { usb: 'usb', uart: 'gpio' };
export const v2BoardChannelFromV1 = channel => Object.hasOwn(V2_BOARD_CHANNEL, channel) ? V2_BOARD_CHANNEL[channel] : null;
export const v1BoardChannelFromV2 = channel => Object.hasOwn(V1_BOARD_CHANNEL, channel) ? V1_BOARD_CHANNEL[channel] : null;

// V2 `{ saved, active, restart_required }` -> the V1 GetBoardCommunication
// shape the board panel renders. V2 reports only the channels, so port, baud
// rate, device node and board check are null ("not reported"), never guessed.
export function v1BoardFromV2(data) {
  const active = v1BoardChannelFromV2(data?.active), configured = v1BoardChannelFromV2(data?.saved);
  if (!active || !configured || typeof data.restart_required !== 'boolean') return null;
  const link = channel => ({ channel, port: null, baudrate: null, device_present: null, connection_verified: null });
  return { active: link(active), configured: link(configured), restart_required: data.restart_required };
}

const boardError = (code, reason, outcomeUnknown = false) => Object.assign(new Error(reason), { code, details: { reason, outcomeUnknown } });

// ---------- Status -> Set ID write (Phase 4 step 4) ----------
// Command problem codes after which the gateway or Pi certainly did not write
// the ID (refused before or instead of SetBusServoID). Every other failure code
// - robot timeout/unreachable, invalid robot response, internal error, any
// unknown code - is treated as "the ID may have changed", as V1 does.
const ID_CHANGE_CERTAIN = new Set([
  'robot_busy', 'usb_required', 'board_link_unsupported', 'confirmation_required', 'invalid_params', 'invalid_request',
  'robot_rejected', 'motion_active', 'robot_stale', 'presence_stale', 'permission_denied',
  'robot_method_missing', 'not_connected', 'robot_not_found', 'identity_conflict',
  'capability_unavailable', 'unsupported_hardware'
]);
export const SERVO_ID_POLL_BUDGET_MS = 60000;
const idNotApplied = reason => Object.assign(new Error(reason), { code: 'V2_ID_NOT_APPLIED', details: { reason, outcomeUnknown: false } });
const idUnknown = reason => Object.assign(new Error(reason), { code: 'V2_ID_OUTCOME_UNKNOWN', details: { reason, outcomeUnknown: true } });
const ID_UNKNOWN_TEXT = 'API V2 did not confirm the ID change';

// ---------- Settings -> Camera config (Phase 4 step 5) ----------
// The page keeps the V1 camera object shape ({ backend, width, height, fps, ... });
// V2 `data.saved` already has that shape, so no mapping is needed.
const CAMERA_FIELDS = ['backend', 'width', 'height', 'fps'];
export const cameraMatches = (wanted, saved) => {
  if (!saved || !CAMERA_FIELDS.every(key => saved[key] === wanted?.[key])) return false;
  const selector = wanted.backend === 'usb' ? 'usb_device' : 'csi_index';
  return saved[selector] === wanted[selector];
};
// Certain refusals of the camera PUT (nothing was saved).
const CAMERA_REFUSALS = new Set(['mode_not_idle', 'camera_in_use', 'robot_rejected', 'robot_busy', 'invalid_request', 'invalid_params',
  'robot_not_found', 'presence_stale', 'robot_method_missing', 'robot_address_changed', 'command_cancelled', 'permission_denied', 'authentication_required']);
const cameraError = (code, reason, outcomeUnknown = false) => Object.assign(new Error(reason), { code, details: { reason, outcomeUnknown } });

// ---------- Pose Designer -> saved actions list / save (Phase 4 step 6) ----------
// Only the list and the save (POST /actions) are migrated. Open, rename, delete,
// play, preview, release/hold/capture and both stops stay V1.
const actionError = (code, reason, outcomeUnknown = false) => Object.assign(new Error(reason), { code, details: { reason, outcomeUnknown } });

// ---------- Control -> Mode Session start/stop (Phase 5 step 3) ----------
// The Control page keeps its own names: robotMode 1-18 and controlMethod
// 'pc' | 'gamepad'. V2 wants { mode_id, input_method }:
//   Mode 1 + 'pc'      -> manual_pc
//   Mode 1 + 'gamepad' -> gamepad
//   Modes 2-18         -> automatic (the method tab only matters for Mode 1)
// Anything else -> null (nothing may be sent).
export function modeSessionTarget(mode, method) {
  if (!Number.isInteger(mode) || mode < 1 || mode > 18) return null;
  if (mode !== 1) return { mode_id: mode, input_method: 'automatic' };
  if (method === 'pc') return { mode_id: 1, input_method: 'manual_pc' };
  if (method === 'gamepad') return { mode_id: 1, input_method: 'gamepad' };
  return null;
}
// Command problem codes the gateway raises before it touches the robot for a
// mode start/stop (busy, invalid body, no gamepad connected). Any other failure
// - including a start that failed or was cancelled half-way, or a robot that
// did not confirm the state - is treated as "outcome unknown".
const MODE_SESSION_CERTAIN = new Set(['robot_busy', 'invalid_params', 'invalid_request', 'gamepad_disconnected']);
export const MODE_SESSION_POLL_BUDGET_MS = 150000; // same as the V1 /control request timeout
const modeError = (code, reason, outcomeUnknown) => Object.assign(new Error(reason), { code, details: { reason, outcomeUnknown } });
// "<headline><why>. <advice>" - the poller adds the why (": ...", " in time").
const MODE_START_UNKNOWN = mode => [`API V2 did not confirm that Mode ${mode} started`,
  'It may be running: press Stop and check the robot before starting again. It was not sent again.'];
const MODE_STOP_UNKNOWN = ['API V2 did not confirm that the previous mode stopped',
  'It may still be running, so the selection was not changed. Press Stop and check the robot. It was not sent again.'];
// Exact authoritative states (GET /mode-session or a command result).
export const modeSessionIsActive = (session, mode) => !!session && session.loaded_mode_id === mode && session.running === true && session.phase === 'active';
export const modeSessionIsIdle = session => !!session && session.loaded_mode_id === null && session.running === false && session.phase === 'idle';

// Recovery V2 keeps the existing monitor's Pi/V1 shape. source_phase carries
// the detailed Pi phase; the standardized phase is only a fallback.
export function v1RecoveryFromV2(data) {
  if (!data || typeof data !== 'object' || typeof data.enabled !== 'boolean') return null;
  const phases = new Set(['pausing', 'preparing', 'standing_up', 'verifying', 'retrying', 'awaiting_approval', 'failed', 'cancelled', 'resuming', 'monitoring']);
  const standard = { fallen: 'pausing', standing: 'standing_up', completed: 'resuming', disabled: 'monitoring' };
  const phase = phases.has(data.source_phase) ? data.source_phase : (phases.has(data.phase) ? data.phase : standard[data.phase] || 'monitoring');
  let lastDecision = data.last_decision && typeof data.last_decision === 'object' ? { ...data.last_decision } : null;
  if (lastDecision?.decision === 'approve') lastDecision.decision = 'approved';
  if (lastDecision?.decision === 'decline') lastDecision.decision = 'declined';
  return {
    enabled: data.enabled, phase,
    recovery_id: typeof data.recovery_id === 'string' ? data.recovery_id : null,
    attempt: Number.isInteger(data.attempt) ? data.attempt : 0,
    max_attempts: Number.isInteger(data.max_attempts) ? data.max_attempts : null,
    recovering: data.recovering === true, awaiting_approval: data.awaiting_approval === true,
    controls_held: data.controls_held === true, requires_fresh_input: data.requires_fresh_input === true,
    resume_requires_fresh_target: data.resume_requires_fresh_target === true,
    supported_modes: Array.isArray(data.supported_modes) ? data.supported_modes.filter(Number.isInteger) : [],
    last_error: data.last_error == null ? null : safeText(String(data.last_error), 300), last_decision: lastDecision
  };
}
const recoveryError = (code, reason, outcomeUnknown = false) => Object.assign(new Error(reason), { code, details: { reason, outcomeUnknown } });

export function createV2Bridge({
  host,
  v1ListRobots,
  fetch,
  origin,
  randomUUID = () => globalThis.crypto.randomUUID(),
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  now = Date.now,
  eventSupport = browserEventStreamSupport,
  createClient = createV2Client,
  // Session-mode event stream; undefined values use the browser defaults.
  WebSocketImpl,
  pageOrigin,
  random,
  reconnectBaseMs,
  reconnectMaxMs,
  statePollMs = 10000,
  commandPollMs = 1000,
  commandPollBudgetMs = 150000,
  servoIdPollBudgetMs = SERVO_ID_POLL_BUDGET_MS,
  modeSessionPollBudgetMs = MODE_SESSION_POLL_BUDGET_MS,
  onChange = () => {}
} = {}) {
  if (!host || typeof host.get !== 'function') throw new TypeError('A V2 host is required');
  if (typeof v1ListRobots !== 'function') throw new TypeError('v1ListRobots must be a function');

  let client = null;
  let clientFailed = false;
  let blocked = null;          // 'unauthorized' until the host configuration changes
  let readSource = null;       // 'v1' | 'v2' for the last robot-list read
  let readFallback = null;     // code of the last V2 read failure that fell back to V1
  let selected = null;         // { robotId, store, transport, unsubscribe }
  let selectedId = null;
  let lastStop = null;         // internal attempt record (includes the key; never exposed)
  let stopSeq = 0;
  let idChangeInFlight = false; // one Set ID write at a time
  let workspaceInFlight = false; // one Servo Workspace write at a time
  let disposed = false;

  const sessionMode = () => host.get().auth === 'session';

  function getClient() {
    if (client || clientFailed) return client;
    try {
      // Exactly one credential mechanism per client: the session cookie or the
      // bearer provider, never both.
      client = createClient({
        ...(sessionMode()
          ? { session: true }
          // Read the provider at request time, so reset/reconfigure applies at once.
          : { getCredential: () => { const provider = host.get().credentialProvider; return typeof provider === 'function' ? provider() : null; } }),
        ...(fetch ? { fetch } : {}),
        ...(origin ? { origin } : {}),
        randomUUID
      });
    } catch { clientFailed = true; client = null; }
    return client;
  }

  function streamSupport() {
    return eventSupport({ auth: host.get().auth, origin, pageOrigin, WebSocketImpl });
  }

  function route() {
    const config = host.get();
    if (config.flag !== 'v2') return { mode: 'v1', reason: 'flag_off' };
    if (config.auth !== 'session' && typeof config.credentialProvider !== 'function') return { mode: 'v1_fallback', reason: 'credential_unavailable' };
    if (blocked) return { mode: 'v1_fallback', reason: blocked };
    if (!getClient()) return { mode: 'v1_fallback', reason: 'client_unavailable' };
    return { mode: 'v2', reason: null };
  }

  function stopView() {
    if (!lastStop) return null;
    const { phase, commandId, outcome, reason, title, robotId } = lastStop;
    return Object.freeze({ phase, commandId, outcome, reason, title, robotId });
  }

  function status() {
    const config = host.get();
    const { mode, reason } = route();
    const support = streamSupport();
    const robotState = selected?.store.getState() || null;
    return Object.freeze({
      flag: config.flag,
      visible: config.flag === 'v2',
      auth: config.flag === 'v2' ? config.auth : null,
      mode,
      reason,
      realtime: mode === 'v2' && selected?.transport?.realtime === true,
      // An available stream has no reason (safeCode(null) would report 'error').
      eventStream: Object.freeze({ available: support?.available === true, reason: support?.available === true ? null : safeCode(support?.reason) }),
      reads: Object.freeze({ source: readSource, fallback: readFallback }),
      connection: robotState && mode === 'v2' ? robotState.connection.status : null,
      apiVersion: robotState?.capabilities ? safeText(robotState.capabilities.api_version, 40) : null,
      stop: stopView()
    });
  }

  // Frozen selected-robot read model, or null (V1, fallback, demo/no robot,
  // disposed). presence is null until the store has a snapshot, and again
  // while it is not synced (after a disconnect, before the next snapshot), so
  // a stale or pre-snapshot observation is never reported as current.
  let viewCache = { state: null, live: null, view: null };
  let capsCache = { source: null, value: null };
  function selectedRobot() {
    if (disposed || !selected || route().mode !== 'v2') return null;
    const robotState = selected.store.getState();
    const live = robotState.synced === true;
    if (viewCache.state === robotState && viewCache.live === live) return viewCache.view;
    if (capsCache.source !== robotState.capabilities) {
      capsCache = { source: robotState.capabilities, value: sanitizeCapabilities(robotState.capabilities) };
    }
    const presence = live ? presenceFromStore(robotState.robot) : null;
    const previous = viewCache.view;
    const view = previous && previous.robotId === selected.robotId && previous.capabilities === capsCache.value
      && JSON.stringify(previous.presence) === JSON.stringify(presence) && previous.source === (live ? robotState.stateSource : null)
      ? previous
      : Object.freeze({
        robotId: selected.robotId,
        source: live ? robotState.stateSource : null,
        presence,
        capabilities: capsCache.value
      });
    viewCache = { state: robotState, live, view };
    return view;
  }

  function emit() {
    if (disposed) return;
    try { onChange(status()); } catch (error) { queueMicrotask(() => { throw error; }); }
  }

  function noteAuthFailure(error) {
    if (error?.status === 401 || error?.status === 403) {
      blocked = 'unauthorized';
      teardownSelection();
      return true;
    }
    return false;
  }

  // ---------- Reads ----------

  async function listRobots() {
    const { mode } = route();
    if (mode !== 'v2') {
      const robots = await v1ListRobots();
      readSource = 'v1';
      if (mode === 'v1') readFallback = null;
      return { robots, source: 'v1' };
    }
    try {
      const list = await client.listRobots();
      readSource = 'v2'; readFallback = null;
      emit();
      return { robots: list.map(v1RobotFromV2).filter(Boolean), source: 'v2' };
    } catch (error) {
      // A read has no side effect, so V1 may answer instead.
      noteAuthFailure(error);
      readFallback = safeCode(error?.code);
      const robots = await v1ListRobots();
      readSource = 'v1';
      emit();
      return { robots, source: 'v1', fallback: readFallback };
    }
  }

  // Status -> Positions. Read-only; one call = at most one V2 POST and at most
  // one V1 read, never both unless the V2 read failed:
  // - not in mode 'v2' (flag off, no credential, 401/403 seen, no client) or a
  //   robot ID V2 cannot address: exactly one v1Read(ids), no V2 request.
  // - V2 answered: the envelope is mapped to the V1 reply shape; no V1 read.
  // - V2 refused the session/credential (401/403): V2 is blocked (the page
  //   switches to V1) and this call is answered by one V1 read.
  // - V2 failed before or instead of the robot answering (network error,
  //   CSRF/session unavailable, unreadable response, missing route, gateway
  //   error): one V1 read answers instead.
  // - No fallback when the robot (or the bus interlock) itself answered (busy,
  //   rejected, timeout, unsupported, disconnected, motion active), when the V2
  //   read timed out (the gateway may still be reading the bus), or when
  //   canFallback() says the page no longer wants a read (for example the body
  //   started moving). The poller then shows the same state as with V1.
  async function readServoStatus({ robotId, ids, v1Read, canFallback = () => true } = {}) {
    if (typeof v1Read !== 'function') throw new TypeError('v1Read must be a function');
    const { mode } = route();
    if (disposed || mode !== 'v2' || typeof robotId !== 'string' || !ROBOT_ID_PATTERN.test(robotId)) {
      return { ...(await v1Read(ids)), source: 'v1' };
    }
    let entries;
    try {
      entries = await client.readServoStatus(robotId, ids, { timeoutMs: SERVO_READ_TIMEOUT_MS });
    } catch (error) {
      const unauthorized = noteAuthFailure(error);
      if (unauthorized) emit();
      if (!unauthorized && (SERVO_READ_ANSWERS[error?.code] || error?.code === 'timeout' || error?.code === 'aborted')) throw servoReadError(error);
      if (!canFallback()) throw Object.assign(new Error('The servo read waits while the servo bus is in use.'), { code: 'ROBOT_BUSY' });
      return { ...(await v1Read(ids)), source: 'v1', fallback: unauthorized ? 'unauthorized' : safeCode(error?.code) };
    }
    return v1ServoStatusFromV2(entries, ids);
  }

  // Settings -> Board connection read. Safe, so one call = at most one V2 GET
  // and, only if that failed, one V1 read (never retried):
  // - not in mode 'v2' or an unaddressable robot ID: one v1Read(), no V2 request.
  // - V2 answered: { data (V1 panel shape), source: 'v2', etag }.
  // - V2 failed (any reason; 401/403 also blocks V2): one v1Read() answers with
  //   source 'v1' and etag null, so a later save goes through V1 as before.
  async function readBoard({ robotId, v1Read } = {}) {
    if (typeof v1Read !== 'function') throw new TypeError('v1Read must be a function');
    const { mode } = route();
    if (disposed || mode !== 'v2' || typeof robotId !== 'string' || !ROBOT_ID_PATTERN.test(robotId)) {
      return { data: await v1Read(), source: 'v1', etag: null };
    }
    let board;
    try {
      board = await client.getBoardChannel(robotId);
    } catch (error) {
      if (noteAuthFailure(error)) emit();
      return { data: await v1Read(), source: 'v1', etag: null, fallback: safeCode(error?.code) };
    }
    const data = v1BoardFromV2(board.data);
    if (!data) return { data: await v1Read(), source: 'v1', etag: null, fallback: 'invalid_response' };
    return { data, source: 'v2', etag: board.etag };
  }

  // Settings -> Board connection save. `channel` is the panel's V1 name
  // (usb|gpio); `source`/`etag` are what the page recorded for the read it is
  // showing. Exactly one write per call, never retried:
  // - V1 (one v1Write(channel)) only when the route is not 'v2', the shown data
  //   came from V1, the robot ID is not addressable, or no V2 request could be
  //   built (no CSRF token / session).
  // - Shown data from V2 but no ETag: nothing is sent (`V2_BOARD_REFRESH`).
  // - Once the PUT may have left the browser the save belongs to V2 and no V1
  //   write follows:
  //   412           -> `V2_BOARD_STALE`, certainly not saved; read again.
  //   timeout, network error, 5xx, unreadable 200, partial/unknown
  //                 -> `V2_BOARD_OUTCOME_UNKNOWN`; it may have been saved.
  //   other refusal -> `V2_BOARD_FAILED` with the gateway's reason (401/403
  //                    also switch the page to V1 for later requests).
  async function saveBoard({ robotId, channel, source, etag, v1Write } = {}) {
    if (typeof v1Write !== 'function') throw new TypeError('v1Write must be a function');
    const target = v2BoardChannelFromV1(channel);
    if (!target) throw boardError('INVALID_REQUEST', 'Choose USB or UART / GPIO.');
    const v1 = async () => ({ data: await v1Write(channel), source: 'v1', etag: null });
    const { mode } = route();
    if (disposed || mode !== 'v2' || source !== 'v2' || typeof robotId !== 'string' || !ROBOT_ID_PATTERN.test(robotId)) return v1();
    if (typeof etag !== 'string' || !etag) {
      throw boardError('V2_BOARD_REFRESH', 'Press Refresh to read the board connection again before saving. Nothing was saved.');
    }
    let board;
    try {
      board = await client.setBoardChannel(robotId, target, { ifMatch: etag });
    } catch (error) {
      // Thrown before the PUT was built: nothing left the browser.
      if (error?.status === 0 && error?.code === 'credential_unavailable') return v1();
      if (error?.status === 0 && error?.code === 'invalid_request') {
        throw boardError('V2_BOARD_REFRESH', 'Press Refresh to read the board connection again before saving. Nothing was saved.');
      }
      if (noteAuthFailure(error)) emit();
      if (error?.status === 412) {
        throw boardError('V2_BOARD_STALE', 'The board connection changed since it was read. Nothing was saved. Press Refresh and choose again.');
      }
      if (error?.status === 0 || error?.status >= 500 || error?.outcome === 'unknown' || error?.outcome === 'partial') {
        throw boardError('V2_BOARD_OUTCOME_UNKNOWN', 'API V2 did not confirm the save. The connection may have been saved. Press Refresh to see the saved connection; it was not sent again.', true);
      }
      throw boardError('V2_BOARD_FAILED', `The board connection was not saved: ${safeText(error?.message) || safeCode(error?.code)}`);
    }
    const data = v1BoardFromV2(board.data);
    if (!data) throw boardError('V2_BOARD_OUTCOME_UNKNOWN', 'API V2 did not confirm the save. Press Refresh to see the saved connection; it was not sent again.', true);
    return { data, source: 'v2', etag: board.etag };
  }

  // Waits for an admitted command to become terminal by polling
  // GET /commands/{id} (the Location of the 202). Reading is safe and may be
  // repeated with backoff; the write itself never is. A refused session, a
  // vanished command (404), a switch away from V2 or the time budget running
  // out all end in unknown(suffix): "the outcome is not known".
  // Used by Status -> Set ID and Control -> Mode Session.
  async function awaitCommand(robotId, commandId, first, budgetMs, unknown) {
    let command = first;
    const deadline = now() + budgetMs;
    let failures = 0;
    while (!(command && command.id === commandId && TERMINAL.includes(command.state))) {
      const delay = failures ? Math.min(10000, commandPollMs * 2 ** Math.min(failures, 4)) : commandPollMs;
      await new Promise(resolve => setTimer(resolve, delay));
      if (disposed) throw unknown(': the page stopped checking it');
      if (now() >= deadline) throw unknown(' in time');
      const current = route().mode === 'v2' ? getClient() : null;
      if (!current) throw unknown(': API V2 is no longer in use on this page');
      try {
        const next = await current.getCommand(robotId, commandId);
        if (next && next.id === commandId) { command = next; failures = 0; } else failures++;
      } catch (error) {
        if (noteAuthFailure(error)) { emit(); throw unknown(': the API V2 session was refused while checking it'); }
        if (error?.status === 404) throw unknown(': the gateway no longer knows the command');
        failures++;
      }
    }
    return command;
  }
  const awaitIdCommand = (robotId, commandId, first) =>
    awaitCommand(robotId, commandId, first, servoIdPollBudgetMs, suffix => idUnknown(ID_UNKNOWN_TEXT + suffix));

  // Terminal command -> result, or a classified error.
  function idChangeResult(command, newId) {
    if (command.state === 'succeeded') {
      const result = command.result;
      if (command.outcome === 'executed' && result && result.verified === true && result.observed_id === newId) {
        return { data: { verified: true, observed_id: newId }, source: 'v2', commandId: command.id };
      }
      throw idUnknown(`${ID_UNKNOWN_TEXT}: the robot did not report the new ID`);
    }
    const code = safeCode(command.problem?.code);
    const title = safeText(command.problem?.title);
    if (command.state !== 'outcome_unknown' && (command.outcome === 'not_executed' || command.outcome === 'rejected') && ID_CHANGE_CERTAIN.has(code)) {
      throw idNotApplied(`${title || 'API V2 refused the ID change'} (${code})`);
    }
    throw idUnknown(`${ID_UNKNOWN_TEXT}${title ? `: ${title}` : ''} (${code})`);
  }

  // Status -> Set ID write. Called by the page only after the existing V1 Get
  // Status reached `ready` (USB, isolation confirmation, V1 diagnostic). Exactly
  // one write per call, never retried:
  // - V1 (one v1Write()) when the route is not 'v2', the robot ID is not
  //   addressable, or no V2 request could be built (no credential / CSRF token).
  // - Otherwise one POST /servos/id-changes with a fresh Idempotency-Key, then
  //   GET /commands/{id} until terminal. Once the POST may have left the
  //   browser no V1 write follows, ever:
  //   `V2_ID_NOT_APPLIED`     certain: refused before writing (4xx incl.
  //                           401/403, which also block later V2 requests, or a
  //                           terminal command with a known refusal code).
  //   `V2_ID_OUTCOME_UNKNOWN` network error, timeout, 5xx, unreadable 202,
  //                           vanished command, poll budget, outcome_unknown,
  //                           unverified success or any other failure code.
  // The Idempotency-Key and the credential never appear in results or errors.
  async function changeServoId({ robotId, currentId, newId, v1Write } = {}) {
    if (typeof v1Write !== 'function') throw new TypeError('v1Write must be a function');
    const v1 = async () => ({ data: await v1Write(), source: 'v1' });
    const { mode } = route();
    if (disposed || mode !== 'v2' || typeof robotId !== 'string' || !ROBOT_ID_PATTERN.test(robotId)) return v1();
    if (idChangeInFlight) {
      const reason = 'An ID change is already being written';
      throw Object.assign(new Error(reason), { code: 'V2_ID_BUSY', details: { reason, outcomeUnknown: false } });
    }
    idChangeInFlight = true;
    try {
      let admitted;
      try {
        admitted = await client.changeServoId(robotId, { currentId, newId, idempotencyKey: randomUUID() });
      } catch (error) {
        // Thrown before the POST was built: nothing left the browser.
        if (error?.status === 0 && error?.code === 'credential_unavailable') return v1();
        if (error?.status === 0 && error?.code === 'invalid_request') throw idNotApplied(`${safeText(error.message) || 'Invalid ID change'} Nothing was sent`);
        if (noteAuthFailure(error)) {
          emit();
          throw idNotApplied(`API V2 refused the session (${error.status}). Nothing was written and it was not sent through V1`);
        }
        if (error?.status === 0 || error?.status >= 500 || error?.outcome === 'unknown' || error?.outcome === 'partial') throw idUnknown(ID_UNKNOWN_TEXT);
        throw idNotApplied(`API V2 refused the ID change (${safeCode(error?.code)})${safeText(error?.message) ? `: ${safeText(error.message)}` : ''}`);
      }
      return idChangeResult(await awaitIdCommand(robotId, admitted.commandId, admitted.command), newId);
    } finally {
      idChangeInFlight = false;
    }
  }

  // Status -> Positions Servo Workspace writes: SetServoPulses, ReleaseServoTorque,
  // ResetServoPose, MoveToAssemblyPose. V2 only (there is no V1 path): when the
  // route is not 'v2' nothing is sent (`V2_WORKSPACE_UNAVAILABLE`). Otherwise
  // exactly one admitted command per call with a fresh Idempotency-Key, then
  // GET /commands/{id} until terminal. Never retried, never followed by V1.
  //   resolves                     { action, result, commandId } (state succeeded)
  //   `V2_WORKSPACE_NOT_APPLIED`   certain: refused before anything reached the robot
  //   `V2_WORKSPACE_OUTCOME_UNKNOWN` it may have moved; the robot's own reason
  //                                (e.g. "Mode 1 is running") is kept when known.
  // request: { action: 'pulses', changes, durationMs } | { action: 'torque', ids }
  //          | { action: 'initial' } | { action: 'assembly', durationMs? }
  async function servoWorkspace({ robotId, ...request } = {}) {
    const fail = (code, reason, outcomeUnknown) => Object.assign(new Error(reason), { code, details: { reason, outcomeUnknown } });
    const notApplied = reason => fail('V2_WORKSPACE_NOT_APPLIED', `${reason} Nothing was moved.`, false);
    const unknown = reason => fail('V2_WORKSPACE_OUTCOME_UNKNOWN', `${reason || 'API V2 did not confirm the servo command'}. The servos may have moved; press Refresh to read the positions. It was not sent again.`, true);
    if (disposed || route().mode !== 'v2' || typeof robotId !== 'string' || !ROBOT_ID_PATTERN.test(robotId)) {
      throw fail('V2_WORKSPACE_UNAVAILABLE', 'The Servo Workspace needs an API V2 connection to this robot (Settings → General). Nothing was sent.', false);
    }
    if (workspaceInFlight) throw fail('V2_WORKSPACE_BUSY', 'Another servo workspace command is still running.', false);
    workspaceInFlight = true;
    try {
      const idempotencyKey = randomUUID();
      let admitted;
      try {
        if (request.action === 'pulses') admitted = await client.setServoPositions(robotId, { changes: request.changes, durationMs: request.durationMs, idempotencyKey });
        else if (request.action === 'torque') admitted = await client.releaseServoTorque(robotId, { ids: request.ids, idempotencyKey });
        else if (request.action === 'initial' || request.action === 'assembly') {
          admitted = await client.moveServoPose(robotId, { pose: request.action, ...(request.action === 'assembly' && request.durationMs !== undefined ? { durationMs: request.durationMs } : {}), idempotencyKey });
        } else throw Object.assign(new Error('Unknown servo workspace action.'), { status: 0, outcome: 'not_executed' });
      } catch (error) {
        // Thrown before the request was built: nothing left the browser.
        if (error?.status === 0 && error?.outcome === 'not_executed') throw notApplied(`${safeText(error.message) || 'The request was not valid.'}`);
        if (noteAuthFailure(error)) { emit(); throw notApplied(`API V2 refused the session (${error.status}).`); }
        if (error?.status === 0 || error?.status >= 500 || error?.outcome === 'unknown' || error?.outcome === 'partial') throw unknown(safeText(error?.message));
        throw notApplied(`${safeText(error?.message) || 'API V2 refused the command'} (${safeCode(error?.code)}).`);
      }
      const command = await awaitCommand(robotId, admitted.commandId, admitted.command, servoIdPollBudgetMs,
        suffix => unknown(`API V2 did not confirm the servo command${suffix}`));
      if (command.state === 'succeeded' && command.outcome === 'executed') {
        return { action: request.action, result: command.result ?? null, commandId: command.id };
      }
      const title = safeText(command.problem?.title);
      if (command.state !== 'outcome_unknown' && command.outcome === 'not_executed') throw notApplied(`${title || 'The robot did not run the command'}.`);
      throw unknown(title ? `The robot answered: ${title}` : null);
    } finally {
      workspaceInFlight = false;
    }
  }

  // Settings -> Camera config read. Safe: at most one V2 GET and, only if that
  // failed, one V1 read (never retried). v1Read() returns the V1 camera object
  // (or null). Returns { camera, source: 'v1'|'v2', etag }.
  async function readCameraConfig({ robotId, v1Read } = {}) {
    if (typeof v1Read !== 'function') throw new TypeError('v1Read must be a function');
    const { mode } = route();
    if (disposed || mode !== 'v2' || typeof robotId !== 'string' || !ROBOT_ID_PATTERN.test(robotId)) {
      return { camera: await v1Read(), source: 'v1', etag: null };
    }
    try {
      const read = await client.getCameraConfig(robotId);
      return { camera: read.data.saved, source: 'v2', etag: read.etag };
    } catch (error) {
      if (noteAuthFailure(error)) emit();
      return { camera: await v1Read(), source: 'v1', etag: null, fallback: safeCode(error?.code) };
    }
  }

  // Settings -> Camera config save. `source`/`etag` are what the page recorded for
  // the read it is showing. Exactly one write per call, never retried:
  // - V1 (one v1Save(), the unchanged V1 save + readback) only when the route is
  //   not 'v2', the shown config came from V1, the robot ID is not addressable,
  //   or no V2 request could be built (no CSRF token / session).
  // - Shown config from V2 but no ETag: nothing is sent (`V2_CAMERA_REFRESH`).
  // - Once the PUT may have left the browser the save belongs to V2 and no V1
  //   write follows:
  //   200           -> saved (the gateway already read it back and compared).
  //   412           -> `V2_CAMERA_STALE`, certainly not saved; read again.
  //   409/422/4xx   -> `V2_CAMERA_REFUSED` (mode running, camera open, Pi refused).
  //   timeout, network error, 5xx, unreadable 200
  //                 -> one safe GET readback. Saved config matches: saved
  //                    (`recovered`). Otherwise `V2_CAMERA_OUTCOME_UNKNOWN`.
  // Returns { config, source, etag, recovered, unverified } like the V1 save.
  async function saveCameraConfig({ robotId, settings, source, etag, v1Save } = {}) {
    if (typeof v1Save !== 'function') throw new TypeError('v1Save must be a function');
    const v1 = async () => ({ ...(await v1Save()), source: 'v1', etag: null });
    const { mode } = route();
    if (disposed || mode !== 'v2' || source !== 'v2' || typeof robotId !== 'string' || !ROBOT_ID_PATTERN.test(robotId)) return v1();
    const refresh = () => cameraError('V2_CAMERA_REFRESH', 'Press Refresh to read the camera settings again before saving. Nothing was saved.');
    if (typeof etag !== 'string' || !etag) throw refresh();
    let saved;
    try {
      saved = await client.setCameraConfig(robotId, settings, { ifMatch: etag });
    } catch (error) {
      // Thrown before the PUT was built: nothing left the browser.
      if (error?.status === 0 && error?.code === 'credential_unavailable') return v1();
      if (error?.status === 0 && error?.code === 'invalid_request') throw refresh();
      if (noteAuthFailure(error)) emit();
      if (error?.status === 412) {
        throw cameraError('V2_CAMERA_STALE', 'The camera settings changed since they were read. Nothing was saved. Press Refresh and choose again.');
      }
      const uncertain = error?.status === 0 || error?.status >= 500 || error?.outcome === 'unknown' || error?.outcome === 'partial';
      if (!uncertain && (CAMERA_REFUSALS.has(error?.code) || (error?.status >= 400 && error?.status < 500))) {
        throw cameraError('V2_CAMERA_REFUSED', `The camera settings were not saved: ${safeText(error?.message) || safeCode(error?.code)}`);
      }
      // Uncertain: decide by one safe readback only; the PUT is never resent.
      let after = null;
      try { after = await client.getCameraConfig(robotId); } catch { after = null; }
      if (after && cameraMatches(settings, after.data.saved)) return { config: after.data.saved, source: 'v2', etag: after.etag, recovered: true, unverified: false };
      throw cameraError('V2_CAMERA_OUTCOME_UNKNOWN', after
        ? 'API V2 did not confirm the camera save and the robot still reports the previous settings. It was not sent again. Press Refresh before trying again.'
        : 'API V2 did not confirm the camera save and the saved settings could not be read back. It was not sent again. Press Refresh before trying again.', true);
    }
    if (!cameraMatches(settings, saved.data.saved)) {
      throw cameraError('V2_CAMERA_OUTCOME_UNKNOWN', 'API V2 answered, but the saved camera settings do not match. It was not sent again. Press Refresh.', true);
    }
    return { config: saved.data.saved, source: 'v2', etag: saved.etag, recovered: false, unverified: false };
  }

  // Pose Designer saved actions list. Safe: at most one V2 GET and, only if that
  // failed, one V1 read (never retried). v1List() returns the V1 ListUserActions
  // reply. Returns { reply, source: 'v1'|'v2' }; a V2 reply is the frozen array of
  // { name, library, frame_count, duration_ms } the page's list normalizer reads.
  async function listUserActions({ robotId, v1List } = {}) {
    if (typeof v1List !== 'function') throw new TypeError('v1List must be a function');
    const { mode } = route();
    if (disposed || mode !== 'v2' || typeof robotId !== 'string' || !ROBOT_ID_PATTERN.test(robotId)) {
      return { reply: await v1List(), source: 'v1' };
    }
    try {
      return { reply: await client.listActions(robotId), source: 'v2' };
    } catch (error) {
      if (noteAuthFailure(error)) emit();
      return { reply: await v1List(), source: 'v1', fallback: safeCode(error?.code) };
    }
  }

  // Pose Designer Save to robot / Save as. Exactly one write per call, never
  // retried, never read back automatically:
  // - V1 (one v1Save(), the unchanged V1 save) only when the route is not 'v2',
  //   the robot ID is not addressable, or no V2 request could be built because
  //   the credential / session CSRF token was unavailable (status 0).
  // - Anything else the client refuses before sending (invalid name / frames):
  //   `V2_ACTION_INVALID`, nothing sent, no V1 save.
  // - Once the POST may have left the browser the save belongs to V2 and no V1
  //   save follows:
  //   201 readable  -> saved.
  //   certain 4xx   -> `V2_ACTION_REFUSED` (not saved).
  //   network error, timeout, 5xx, outcome unknown/partial, unreadable 201
  //                 -> `V2_ACTION_OUTCOME_UNKNOWN`: it may or may not be saved;
  //                    the user must refresh the list / open the action first.
  // Returns { action, source }.
  async function saveUserAction({ robotId, name, frames, overwrite, v1Save } = {}) {
    if (typeof v1Save !== 'function') throw new TypeError('v1Save must be a function');
    const v1 = async () => ({ action: (await v1Save()) ?? null, source: 'v1' });
    const { mode } = route();
    if (disposed || mode !== 'v2' || typeof robotId !== 'string' || !ROBOT_ID_PATTERN.test(robotId)) return v1();
    const label = typeof name === 'string' && ACTION_NAME_PATTERN.test(name) ? name : 'The action';
    let action;
    try {
      action = await client.createUserAction(robotId, { name, frames, overwrite });
    } catch (error) {
      // Thrown before the POST was built: nothing left the browser.
      if (error?.status === 0 && error?.code === 'credential_unavailable') return v1();
      if (error?.status === 0 && error?.code === 'invalid_request') {
        throw actionError('V2_ACTION_INVALID', `${label} was not saved: ${safeText(error?.message) || 'the action is not valid'} Nothing was sent.`);
      }
      if (noteAuthFailure(error)) emit();
      const uncertain = !(error?.status >= 400 && error?.status < 500) || error?.outcome === 'unknown' || error?.outcome === 'partial';
      if (uncertain) {
        throw actionError('V2_ACTION_OUTCOME_UNKNOWN', `API V2 did not confirm the save of ${label}; it may or may not be saved on the robot. It was not sent again. Refresh the saved actions list or open ${label} to check before saving again.`, true);
      }
      throw actionError('V2_ACTION_REFUSED', `${label} was not saved: ${safeText(error?.message) || safeCode(error?.code)}`);
    }
    return { action, source: 'v2' };
  }

  // Control -> Mode Session. One user action = one write, never retried:
  // - V1 (one v1(), the unchanged /control request) only when the route is not
  //   'v2', the robot ID is not addressable, or no V2 request could be built
  //   (no credential / session CSRF token: status 0 credential_unavailable).
  // - Otherwise one PUT/DELETE, then GET /commands/{id} until terminal. Once the
  //   request may have left the browser no V1 request follows, ever:
  //   success              only `succeeded` + `executed` + a result showing the
  //                        expected session (matches(session) is true).
  //   `V2_MODE_REFUSED`    certain: a 4xx refusal (401/403 also switch later
  //                        requests to V1), or a terminal command with a known
  //                        pre-work refusal code (MODE_SESSION_CERTAIN).
  //   `V2_MODE_OUTCOME_UNKNOWN` everything else: network error, timeout, 5xx,
  //                        unreadable 202, vanished command, poll budget,
  //                        outcome_unknown, any other failure, or a success
  //                        whose result does not match.
  // Before an outcome-unknown error is reported, the bridge reads
  // GET /mode-session ONCE (Phase 5 step 4). Only an exact match - matches()
  // true - turns it into a success (`reconciled: true`). A different state, a
  // failed read or V2 no longer in use keeps it unknown. The PUT/DELETE itself
  // is never resent and no V1 request follows.
  async function runModeCommand({ robotId, v1, send, matches, unknownText, refusedText }) {
    if (typeof v1 !== 'function') throw new TypeError('A V1 request function is required');
    const { mode } = route();
    if (disposed || mode !== 'v2' || typeof robotId !== 'string' || !ROBOT_ID_PATTERN.test(robotId)) return { data: await v1(), source: 'v1' };
    const [headline, advice] = unknownText;
    const unknown = why => modeError('V2_MODE_OUTCOME_UNKNOWN', `${headline}${why || ''}. ${advice}`, true);
    // One safe readback for an uncertain write; returns a success or throws `uncertain`.
    async function readBack(uncertain, commandId = null) {
      const session = await readSessionOnce(robotId);
      if (session && matches(session)) return { data: session, source: 'v2', commandId, reconciled: true };
      const readback = session ? 'mismatch' : 'unavailable';
      const reason = `${uncertain.message} ${session
        ? 'A mode status read did not show the expected state either.'
        : 'The mode status could not be read back either.'}`;
      throw Object.assign(new Error(reason), { code: uncertain.code, details: { reason, outcomeUnknown: true, readback } });
    }
    let admitted;
    try {
      admitted = await send(client);
    } catch (error) {
      // Thrown before the request was built: nothing left the browser.
      if (error?.status === 0 && error?.code === 'credential_unavailable') return { data: await v1(), source: 'v1' };
      if (error?.status === 0 && error?.code === 'invalid_request') throw modeError('V2_MODE_REFUSED', `${refusedText}: ${safeText(error.message) || 'invalid request'} Nothing was sent.`, false);
      if (noteAuthFailure(error)) {
        emit();
        throw modeError('V2_MODE_REFUSED', `${refusedText}: API V2 refused the session (${error.status}). It was not sent through V1.`, false);
      }
      if (error?.status === 0 || error?.status >= 500 || error?.outcome === 'unknown' || error?.outcome === 'partial') return readBack(unknown());
      throw modeError('V2_MODE_REFUSED', `${refusedText}: ${safeText(error?.message) || safeCode(error?.code)}`, false);
    }
    let command;
    try {
      command = await awaitCommand(robotId, admitted.commandId, admitted.command, modeSessionPollBudgetMs, unknown);
    } catch (error) {
      if (error?.code === 'V2_MODE_OUTCOME_UNKNOWN') return readBack(error, admitted.commandId);
      throw error;
    }
    if (command.state === 'succeeded' && command.outcome === 'executed') {
      const session = modeSessionFrom(command.result);
      if (session && matches(session)) return { data: session, source: 'v2', commandId: command.id };
      return readBack(unknown(': the robot did not report the expected mode state'), command.id);
    }
    const code = safeCode(command.problem?.code);
    const title = safeText(command.problem?.title);
    if (command.state !== 'outcome_unknown' && (command.outcome === 'not_executed' || command.outcome === 'rejected') && MODE_SESSION_CERTAIN.has(code)) {
      throw modeError('V2_MODE_REFUSED', `${refusedText}: ${title || code}`, false);
    }
    return readBack(unknown(title ? `: ${title} (${code})` : ` (${code})`), command.id);
  }

  // One GET /mode-session, or null (not in V2, disposed, read failed, or an
  // unreadable answer). Never retried here and never answered by V1: V1 has no
  // authoritative lifecycle read, and a guess must never be reported as state.
  async function readSessionOnce(robotId) {
    const current = !disposed && route().mode === 'v2' ? getClient() : null;
    if (!current || typeof robotId !== 'string' || !ROBOT_ID_PATTERN.test(robotId)) return null;
    try {
      return await current.getModeSession(robotId);
    } catch (error) {
      if (noteAuthFailure(error)) emit();
      return null;
    }
  }

  // Control page sync (Phase 5 step 4): the Pi's authoritative mode lifecycle.
  // Read-only. Returns { session, source }: session is the sanitized
  // { loaded_mode_id, running, phase, last_error } from V2, or null when V2 is
  // not used for this robot (source 'v1') or the read failed (source 'v2'). A
  // null session means "not known": the page keeps its own state.
  async function readModeSession({ robotId } = {}) {
    const { mode } = route();
    if (disposed || mode !== 'v2' || typeof robotId !== 'string' || !ROBOT_ID_PATTERN.test(robotId)) return { session: null, source: 'v1' };
    return { session: await readSessionOnce(robotId), source: 'v2' };
  }

  // Start the selected mode. `mode`/`method` use the page's names (see
  // modeSessionTarget). A fresh Idempotency-Key per call.
  function startModeSession({ robotId, mode, method, v1Start } = {}) {
    const target = modeSessionTarget(mode, method);
    return runModeCommand({
      robotId, v1: v1Start,
      send: current => {
        if (!target) throw Object.assign(new Error('Choose one of the 18 modes and Manual PC or Gamepad.'), { status: 0, code: 'invalid_request' });
        return current.startModeSession(robotId, { modeId: target.mode_id, inputMethod: target.input_method, idempotencyKey: randomUUID() });
      },
      matches: session => modeSessionIsActive(session, target.mode_id),
      unknownText: MODE_START_UNKNOWN(mode), refusedText: `Mode ${mode} did not start`
    });
  }

  // Stop the running mode (used when another mode is selected).
  function stopModeSession({ robotId, v1Stop } = {}) {
    return runModeCommand({
      robotId, v1: v1Stop,
      send: current => current.stopModeSession(robotId),
      matches: modeSessionIsIdle,
      unknownText: MODE_STOP_UNKNOWN, refusedText: 'The previous mode was not stopped'
    });
  }

  async function readRecovery({ robotId, v1Read } = {}) {
    if (typeof v1Read !== 'function') throw new TypeError('v1Read must be a function');
    const { mode } = route();
    if (disposed || mode !== 'v2' || typeof robotId !== 'string' || !ROBOT_ID_PATTERN.test(robotId)) return v1Read();
    try {
      const status = v1RecoveryFromV2(await client.getRecovery(robotId));
      if (!status) throw new Error('Unreadable recovery status');
      return status;
    } catch (error) {
      if (noteAuthFailure(error)) emit();
      return v1Read();
    }
  }

  // One decision only. V1 is allowed solely when V2 could not build the POST.
  // After admission, command polling and later recovery reads reconcile it.
  async function decideRecovery({ robotId, recoveryId, decision, v1Decide } = {}) {
    if (typeof v1Decide !== 'function') throw new TypeError('v1Decide must be a function');
    const { mode } = route();
    if (disposed || mode !== 'v2' || typeof robotId !== 'string' || !ROBOT_ID_PATTERN.test(robotId)) return v1Decide();
    let admitted;
    try { admitted = await client.decideRecovery(robotId, recoveryId, decision); }
    catch (error) {
      if (error?.status === 0 && error?.code === 'credential_unavailable') return v1Decide();
      if (noteAuthFailure(error)) emit();
      const unknown = error?.outcome === 'unknown' || error?.outcome === 'partial' || error?.status === 0 || error?.status >= 500;
      throw recoveryError(unknown ? 'V2_RECOVERY_OUTCOME_UNKNOWN' : 'V2_RECOVERY_REFUSED', safeText(error?.message) || 'Recovery decision failed.', unknown);
    }
    let current = admitted.command;
    const deadline = now() + commandPollBudgetMs;
    while (!TERMINAL.includes(current?.state) && now() < deadline) {
      await new Promise(resolve => setTimer(resolve, commandPollMs));
      try { current = await client.getCommand(robotId, admitted.commandId); }
      catch (error) {
        if (noteAuthFailure(error)) emit();
        throw recoveryError('V2_RECOVERY_OUTCOME_UNKNOWN', 'The recovery decision was sent but its result could not be confirmed. It was not sent again.', true);
      }
    }
    if (!TERMINAL.includes(current?.state)) throw recoveryError('V2_RECOVERY_OUTCOME_UNKNOWN', 'The recovery decision was sent but is still unconfirmed. It was not sent again.', true);
    if (current.state !== 'succeeded' || current.outcome !== 'executed') {
      const unknown = current.state === 'outcome_unknown' || current.outcome === 'unknown';
      throw recoveryError(unknown ? 'V2_RECOVERY_OUTCOME_UNKNOWN' : 'ROBOT_REJECTED', safeText(current.problem?.title) || 'The robot did not accept the recovery decision.', unknown);
    }
    const status = v1RecoveryFromV2(current.result);
    if (!status) throw recoveryError('V2_RECOVERY_OUTCOME_UNKNOWN', 'The recovery decision completed but its status was unreadable. It was not sent again.', true);
    return status;
  }

  function teardownSelection() {
    if (!selected) return;
    selected.unsubscribe();
    selected.transport?.stop();
    selected = null;
  }

  function startSelection() {
    teardownSelection();
    if (disposed || !selectedId || route().mode !== 'v2') return;
    const robotId = selectedId;
    if (!ROBOT_ID_PATTERN.test(robotId)) return;
    const store = createRobotStore({ robotId });
    // The WebSocket is used only in session mode on the page's own origin.
    const transport = streamSupport().available
      ? createSessionEventTransport({
        client, robotId, intervalMs: statePollMs, setTimer, clearTimer,
        ...(origin ? { origin } : {}),
        ...(WebSocketImpl ? { WebSocketImpl } : {}),
        ...(random ? { random } : {}),
        ...(reconnectBaseMs ? { reconnectBaseMs } : {}),
        ...(reconnectMaxMs ? { reconnectMaxMs } : {})
      })
      : createPollingTransport({ client, robotId, intervalMs: statePollMs, setTimer, clearTimer });
    const offStore = store.subscribe(() => emit());
    const offFeed = connectTransportToStore(transport, store, robotId);
    const offStatus = transport.subscribe(message => {
      if (message.type === 'status' && message.status === 'unauthorized') {
        blocked = 'unauthorized';
        queueMicrotask(() => { teardownSelection(); emit(); });
      }
    });
    selected = { robotId, store, transport, unsubscribe: () => { offStore(); offFeed(); offStatus(); } };
    transport.start();
    const current = selected;
    // Session mode: learn the CSRF token now so a later Stop needs no extra
    // round trip. A read only; a refused session switches the page to V1.
    if (typeof client.loadSession === 'function') {
      client.loadSession().catch(error => { if (selected === current && noteAuthFailure(error)) emit(); });
    }
    client.getCapabilities(robotId).then(capabilities => {
      if (selected === current) store.dispatch({ type: 'capabilities/received', robotId, capabilities });
    }, error => { if (noteAuthFailure(error)) emit(); });
  }

  // Polls GET /state for the robot shown by the page (null: nothing selected or
  // demo). Mode state from V2 is stored as reported ("unknown") and is never
  // copied into the page's own mode/ownership fields.
  function selectRobot(robotId) {
    selectedId = typeof robotId === 'string' ? robotId : null;
    startSelection();
    emit();
  }

  // ---------- Stop ----------

  function applyCommand(attempt, command) {
    if (!command || command.id !== attempt.commandId) return;
    const next = command.state === 'queued' ? 'accepted' : command.state;
    if (!STOP_PHASES.includes(next) || TERMINAL.includes(attempt.phase)) return;
    if (!TERMINAL.includes(next) && RANK[next] <= RANK[attempt.phase]) return;
    attempt.phase = next;
    attempt.outcome = OUTCOMES.includes(command.outcome) ? command.outcome : null;
    if (command.problem && typeof command.problem === 'object') {
      attempt.reason = safeCode(command.problem.code);
      attempt.title = safeText(command.problem.title);
    }
    if (selected && selected.robotId === attempt.robotId) {
      selected.store.dispatch({ type: 'command/received', robotId: attempt.robotId, command });
    }
  }

  function unconfirmed(attempt, reason) {
    attempt.phase = 'outcome_unknown';
    attempt.outcome = 'unknown';
    attempt.reason = reason;
    attempt.title = 'The Stop was accepted but its result could not be confirmed. Check the robot; it was not sent again.';
  }

  function reconcile(attempt) {
    const deadline = now() + commandPollBudgetMs;
    let failures = 0;
    const controller = new AbortController();
    attempt.cancel = () => { controller.abort(); if (attempt.timer !== null) { clearTimer(attempt.timer); attempt.timer = null; } };
    const schedule = delay => { attempt.timer = setTimer(() => { attempt.timer = null; tick(); }, delay); };
    async function tick() {
      if (disposed || attempt !== lastStop || controller.signal.aborted || TERMINAL.includes(attempt.phase)) return;
      if (now() >= deadline) { unconfirmed(attempt, 'reconcile_timeout'); emit(); return; }
      // A host change to V1 (or a refused credential) ends reconciliation.
      const current = route().mode === 'v2' ? getClient() : null;
      if (!current) { unconfirmed(attempt, 'v2_unavailable'); emit(); return; }
      try {
        const command = await current.getCommand(attempt.robotId, attempt.commandId, { signal: controller.signal });
        if (attempt !== lastStop || controller.signal.aborted) return;
        failures = 0;
        applyCommand(attempt, command);
      } catch (error) {
        if (attempt !== lastStop || controller.signal.aborted) return;
        if (noteAuthFailure(error)) { unconfirmed(attempt, 'unauthorized'); emit(); return; }
        if (error?.status === 404) { unconfirmed(attempt, 'command_not_found'); emit(); return; }
        // Reading the status again is safe; the Stop itself is never resent.
        failures++;
      }
      emit();
      if (TERMINAL.includes(attempt.phase)) return;
      schedule(failures ? Math.min(10000, commandPollMs * 2 ** Math.min(failures, 4)) : commandPollMs);
    }
    schedule(commandPollMs);
  }

  function stopFailure(attempt, message) {
    return Object.assign(new Error(message), {
      code: attempt.phase === 'outcome_unknown' ? 'V2_STOP_OUTCOME_UNKNOWN' : 'V2_STOP_FAILED',
      details: { reason: message, outcomeUnknown: attempt.phase === 'outcome_unknown' }
    });
  }

  // Returns { handled: false, reason } when V2 is not used for this press (the
  // caller then sends the V1 Stop). Otherwise resolves once V2 admitted the
  // Stop (202), or throws after a failure. A thrown error means: do not send
  // anything else for this press.
  async function stop({ robotId, eligible = true, ineligibleReason = null } = {}) {
    const { mode, reason } = route();
    if (disposed || mode !== 'v2') return { handled: false, reason: disposed ? 'disposed' : reason };
    if (!eligible) return { handled: false, reason: safeCode(ineligibleReason || 'not_eligible') };
    if (typeof robotId !== 'string' || !ROBOT_ID_PATTERN.test(robotId)) return { handled: false, reason: 'robot_id_not_addressable' };

    lastStop?.cancel?.();
    const attempt = {
      id: ++stopSeq, robotId, idempotencyKey: randomUUID(), phase: 'sending',
      commandId: null, outcome: null, reason: null, title: null, timer: null, cancel: null
    };
    lastStop = attempt;
    emit();
    let admitted;
    try {
      admitted = await client.stop(robotId, { finishBehavior: 'hold', idempotencyKey: attempt.idempotencyKey });
    } catch (error) {
      // Thrown before the request was built: nothing left the browser.
      if (error?.status === 0 && error?.code === 'credential_unavailable') {
        if (lastStop === attempt) lastStop = null;
        emit();
        return { handled: false, reason: 'credential_unavailable' };
      }
      noteAuthFailure(error);
      const unknown = error?.outcome === 'unknown' || error?.outcome === 'partial';
      attempt.phase = unknown ? 'outcome_unknown' : 'failed';
      attempt.outcome = unknown ? 'unknown' : (error?.outcome === 'rejected' ? 'rejected' : 'not_executed');
      attempt.reason = safeCode(error?.code);
      attempt.title = safeText(error?.message);
      emit();
      throw stopFailure(attempt, unknown
        ? 'API V2 did not confirm the Stop. It may have reached the robot. Check the robot; the Stop was not sent again.'
        : `API V2 did not execute the Stop (${attempt.reason}). Press Stop again.`);
    }
    attempt.commandId = admitted.commandId;
    applyCommand(attempt, admitted.command);
    if (attempt.phase === 'sending') attempt.phase = 'accepted';
    emit();
    if (!TERMINAL.includes(attempt.phase)) reconcile(attempt);
    return { handled: true, phase: attempt.phase, commandId: attempt.commandId };
  }

  const offHost = host.subscribe?.(() => {
    // New host configuration: forget earlier refusals and reconnect.
    blocked = null; client = null; clientFailed = false;
    readFallback = null;
    if (host.get().flag !== 'v2') { lastStop?.cancel?.(); lastStop = null; readSource = null; }
    startSelection();
    emit();
  });

  return Object.freeze({
    status,
    listRobots,
    selectRobot,
    selectedRobot,
    readServoStatus,
    readBoard,
    saveBoard,
    readCameraConfig,
    saveCameraConfig,
    listUserActions,
    saveUserAction,
    readRecovery,
    decideRecovery,
    changeServoId,
    servoWorkspace,
    startModeSession,
    stopModeSession,
    readModeSession,
    stop,
    dispose() {
      disposed = true;
      lastStop?.cancel?.();
      teardownSelection();
      offHost?.();
    }
  });
}
