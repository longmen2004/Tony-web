// Central V2 robot state store (Phase 2, step 3).
//
// One immutable state tree per selected robot. reduceRobotState is pure: it
// never mutates its input, returns the SAME object when nothing changed, and
// deep-freezes every new tree. createRobotStore notifies subscribers only on
// change. Fed by bridge.mjs while V2 is enabled; read only by the status line.
//
// Truth rules (contracts/README.md, frontend-migration-map.md):
// - Reconnect obtains a snapshot before events are applied. After any
//   disconnect `synced` is false and events are ignored until the next snapshot.
// - Events are ordered by their per-robot sequence. A sequence at or below the
//   one already applied is a duplicate and is ignored. Gaps are legal.
// - A snapshot without a resume block, or with replay unavailable, is
//   authoritative: older command state is discarded.
// - Mode state is only ever copied from the gateway. It defaults to "unknown"
//   and is never inferred from commands or the UI.
// - Command state never moves backwards (a late "running" cannot undo
//   "succeeded"), and a terminal state is final.
// - Only known fields are copied, so nothing else a payload carries (headers,
//   credentials) can end up in the store.
export const COMMAND_STATES = Object.freeze(['accepted', 'queued', 'running', 'succeeded', 'failed', 'cancelled', 'rejected', 'outcome_unknown']);
export const TERMINAL_COMMAND_STATES = Object.freeze(['succeeded', 'failed', 'cancelled', 'rejected', 'outcome_unknown']);
export const CONNECTION_STATUSES = Object.freeze(['idle', 'connecting', 'live', 'polling', 'unavailable', 'unauthorized', 'error', 'stopped']);
const SYNCED_STATUSES = ['live', 'polling'];
const ROBOT_STATUSES = ['online', 'stale', 'offline', 'conflict'];
const OUTCOMES = ['not_executed', 'rejected', 'executed', 'partial', 'unknown'];
const RANK = { accepted: 0, queued: 1, running: 2 };
export const MAX_COMMANDS = 100;

const UNKNOWN_MODE = { loaded_mode_id: null, running: null, phase: 'unknown', reason: null };

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
}

function str(value, max = 200) {
  return typeof value === 'string' ? value.slice(0, max) : null;
}
function safeInt(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}
// Plain JSON data only (drops functions, prototypes and cycles).
function jsonClone(value) {
  if (value === undefined || value === null) return null;
  try { return JSON.parse(JSON.stringify(value)); } catch { return null; }
}

export function initialRobotState(robotId = null) {
  return deepFreeze({
    robotId,
    connection: { status: 'idle', transport: null, realtime: false, reason: null },
    synced: false,
    sequence: null,
    resumeAfter: null,
    robot: null,
    mode: { ...UNKNOWN_MODE },
    observedAt: null,
    stateSource: null,
    capabilities: null,
    commands: {},
    ignored: { beforeSnapshot: 0, duplicate: 0, otherRobot: 0, invalid: 0 }
  });
}

function sanitizeRobot(robot, robotId) {
  if (!robot || typeof robot !== 'object' || robot.id !== robotId) return null;
  return {
    id: robot.id,
    status: ROBOT_STATUSES.includes(robot.status) ? robot.status : 'offline',
    ip: str(robot.ip, 64),
    model: str(robot.model),
    version: str(robot.version),
    last_seen: str(robot.last_seen, 64)
  };
}

function sanitizeMode(mode) {
  if (!mode || typeof mode !== 'object') return { ...UNKNOWN_MODE };
  return {
    loaded_mode_id: safeInt(mode.loaded_mode_id),
    running: typeof mode.running === 'boolean' ? mode.running : null,
    phase: str(mode.phase, 64) || 'unknown',
    reason: str(mode.reason, 500)
  };
}

function sanitizeCommand(command, robotId) {
  if (!command || typeof command !== 'object' || typeof command.id !== 'string' || !COMMAND_STATES.includes(command.state)) return null;
  if (command.robot_id !== undefined && command.robot_id !== robotId) return null;
  return {
    id: command.id.slice(0, 64),
    robot_id: robotId,
    kind: str(command.kind, 64),
    state: command.state,
    outcome: OUTCOMES.includes(command.outcome) ? command.outcome : null,
    created_at: str(command.created_at, 64),
    updated_at: str(command.updated_at, 64),
    result: jsonClone(command.result),
    problem: jsonClone(command.problem)
  };
}

export function isTerminalCommand(command) {
  return !!command && TERMINAL_COMMAND_STATES.includes(command.state);
}

// Should `incoming` replace `existing`? Never backwards, terminal is final.
function advances(existing, incoming) {
  if (!existing) return true;
  if (isTerminalCommand(existing)) return false;
  if (isTerminalCommand(incoming)) return true;
  return RANK[incoming.state] > RANK[existing.state];
}

function boundCommands(commands) {
  const ids = Object.keys(commands);
  if (ids.length <= MAX_COMMANDS) return commands;
  // Drop the oldest terminal records; in-flight commands are always kept.
  const removable = ids.filter(id => isTerminalCommand(commands[id]))
    .sort((a, b) => String(commands[a].updated_at || commands[a].created_at).localeCompare(String(commands[b].updated_at || commands[b].created_at)));
  const next = { ...commands };
  for (const id of removable.slice(0, ids.length - MAX_COMMANDS)) delete next[id];
  return next;
}

function upsertCommands(commands, list, robotId) {
  let next = commands;
  for (const raw of list) {
    const command = sanitizeCommand(raw, robotId);
    if (!command || !advances(next[command.id], command)) continue;
    if (next === commands) next = { ...commands };
    next[command.id] = command;
  }
  return next === commands ? commands : boundCommands(next);
}

function bump(state, key) {
  return { ...state, ignored: { ...state.ignored, [key]: state.ignored[key] + 1 } };
}

// snapshot: { state, sequence?, latest_sequence?, resume?, source? }
// state is GET /state `data` or robot.state.snapshot `data.state`.
function applySnapshot(state, snapshot) {
  const body = snapshot?.state;
  const robot = sanitizeRobot(body?.robot, state.robotId);
  if (!robot) return bump(state, 'invalid');
  const fromStream = safeInt(snapshot.latest_sequence) !== null;
  const resume = snapshot.resume && typeof snapshot.resume === 'object' ? snapshot.resume : null;
  const replaying = fromStream && resume?.replay_available === true;

  let commands = state.commands;
  const active = body.commands && Array.isArray(body.commands.active) ? body.commands.active : null;
  if (active) {
    // Authoritative unless the stream is about to replay what we missed.
    commands = upsertCommands(replaying ? state.commands : {}, active, state.robotId);
  }
  let sequence = null, resumeAfter = null;
  if (fromStream) {
    // Replayed events (requested_after+1 .. latest) must still apply, and they
    // are numbered below the snapshot's own sequence.
    sequence = replaying ? safeInt(resume.requested_after) : snapshot.latest_sequence;
    resumeAfter = replaying && resume.replay_from !== null ? sequence : (safeInt(snapshot.sequence) ?? snapshot.latest_sequence);
  }
  return {
    ...state,
    synced: true,
    sequence,
    resumeAfter,
    robot,
    mode: sanitizeMode(body.mode),
    observedAt: str(body.observed_at, 64),
    stateSource: str(snapshot.source, 64) || str(body.source, 64),
    commands
  };
}

function applyEvent(state, event) {
  if (!event || typeof event !== 'object' || event.specversion !== '1.0' || typeof event.type !== 'string' || safeInt(event.sequence) === null) {
    return bump(state, 'invalid');
  }
  if (event.robot_id !== state.robotId) return bump(state, 'otherRobot');
  if (event.type === 'robot.state.snapshot') {
    const data = event.data || {};
    return applySnapshot(state, { state: data.state, sequence: event.sequence, latest_sequence: data.latest_sequence, resume: data.resume, source: 'event_stream' });
  }
  // Events need a stream baseline; a polled snapshot has no sequence.
  if (!state.synced || state.sequence === null) return bump(state, 'beforeSnapshot');
  if (event.sequence <= state.sequence) return bump(state, 'duplicate');
  const next = { ...state, sequence: event.sequence, resumeAfter: Math.max(state.resumeAfter ?? 0, event.sequence) };
  if (event.type === 'command.status.changed') {
    next.commands = upsertCommands(state.commands, [event.data?.command], state.robotId);
  } else if (event.type === 'robot.presence.changed') {
    const robot = sanitizeRobot(event.data?.robot, state.robotId);
    if (robot) next.robot = robot;
  }
  // Unknown event types advance the sequence and change nothing else.
  return next;
}

export function reduceRobotState(state, action) {
  if (!action || typeof action !== 'object') return state;
  switch (action.type) {
    case 'robot/select':
      return action.robotId === state.robotId ? state : initialRobotState(action.robotId ?? null);
    case 'connection/status': {
      if (!CONNECTION_STATUSES.includes(action.status)) return state;
      const connection = {
        status: action.status,
        transport: str(action.transport, 32),
        realtime: action.realtime === true,
        reason: str(action.reason, 120)
      };
      const synced = SYNCED_STATUSES.includes(action.status) ? state.synced : false;
      const same = synced === state.synced && Object.keys(connection).every(key => connection[key] === state.connection[key]);
      return same ? state : deepFreeze({ ...state, connection, synced });
    }
    case 'snapshot/received':
      if (action.robotId !== state.robotId) return state;
      return deepFreeze(applySnapshot(state, action.snapshot));
    case 'event/received':
      return deepFreeze(applyEvent(state, action.event));
    case 'capabilities/received': {
      const caps = action.capabilities;
      if (action.robotId !== state.robotId || !caps || typeof caps.api_version !== 'string' || !Array.isArray(caps.modes)) return state;
      return deepFreeze({ ...state, capabilities: jsonClone(caps) });
    }
    case 'command/received': {
      if (action.robotId !== state.robotId) return state;
      const commands = upsertCommands(state.commands, [action.command], state.robotId);
      return commands === state.commands ? state : deepFreeze({ ...state, commands });
    }
    default:
      return state;
  }
}

export function activeCommands(state) {
  return Object.values(state.commands).filter(command => !isTerminalCommand(command));
}

// A subscriber error is re-thrown asynchronously by default so it still shows up.
const rethrowLater = error => queueMicrotask(() => { throw error; });

export function createRobotStore({ robotId = null, onListenerError = rethrowLater } = {}) {
  let state = initialRobotState(robotId);
  const listeners = new Set();
  return Object.freeze({
    getState: () => state,
    dispatch(action) {
      const next = reduceRobotState(state, action);
      if (next === state) return state;
      const previous = state;
      state = next;
      for (const listener of [...listeners]) {
        // One faulty subscriber must not stop the others or the dispatcher.
        try { listener(state, previous); } catch (error) { onListenerError(error); }
      }
      return state;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }
  });
}
