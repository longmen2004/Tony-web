// Durable V2 command and idempotency store (Phase 1).
//
// Backed by the SQLite engine built into Node (`node:sqlite`), so no package is
// downloaded. All admission work is synchronous inside one IMMEDIATE
// transaction, which makes concurrent identical idempotent requests admit (and
// therefore execute) exactly once. A file database is opened in WAL mode with an
// exclusive lock: exactly one gateway process owns the file, which is what makes
// the restart reconciliation below sound.
//
// Safety rules:
// - Robot work is started once, after the admitting transaction commits, and is
//   never retried by this store.
// - A command still `accepted` or `running` when the store opens was owned by a
//   process that ended without recording an outcome. It may or may not have
//   reached the robot, so it is marked `outcome_unknown` and is never rerun.
//
// Event log (schema 2): every persisted command transition (accepted, running,
// terminal) appends exactly one `command.status.changed` event in the SAME
// transaction that changes the command row, so a transition and its per-robot
// sequence number are committed together or not at all. Listeners are notified
// only after commit and can never cause robot work to run again. The log is
// bounded per robot (eventReplayLimit) and by retention age; `replay_floor`
// records the highest pruned sequence, so every event above it is still stored.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { AppError } = require('../domain/errors.cjs');

const SCHEMA_VERSION = 2;
const ACTIVE_COMMAND_LIMIT = 100;
const DAY_MS = 24 * 60 * 60 * 1000;

// Each entry upgrades the schema from version (index) to (index + 1).
const migrations = [
  `CREATE TABLE v2_commands (
     id TEXT PRIMARY KEY,
     robot_id TEXT NOT NULL,
     kind TEXT NOT NULL,
     state TEXT NOT NULL,
     outcome TEXT NOT NULL,
     result_json TEXT,
     problem_json TEXT,
     created_at TEXT NOT NULL,
     updated_at TEXT NOT NULL,
     created_ms INTEGER NOT NULL
   ) STRICT;
   CREATE INDEX v2_commands_created_ms ON v2_commands (created_ms);
   CREATE INDEX v2_commands_state ON v2_commands (state);
   CREATE TABLE v2_idempotency_keys (
     principal TEXT NOT NULL,
     key_hash TEXT NOT NULL,
     fingerprint TEXT NOT NULL,
     command_id TEXT NOT NULL REFERENCES v2_commands (id) ON DELETE CASCADE,
     created_ms INTEGER NOT NULL,
     PRIMARY KEY (principal, key_hash)
   ) STRICT;
   CREATE INDEX v2_idempotency_keys_command ON v2_idempotency_keys (command_id);`,
  `CREATE TABLE v2_event_streams (
     robot_id TEXT PRIMARY KEY,
     last_sequence INTEGER NOT NULL,
     replay_floor INTEGER NOT NULL
   ) STRICT;
   CREATE TABLE v2_events (
     robot_id TEXT NOT NULL,
     sequence INTEGER NOT NULL,
     id TEXT NOT NULL,
     type TEXT NOT NULL,
     source TEXT NOT NULL,
     time TEXT NOT NULL,
     data_json TEXT NOT NULL,
     created_ms INTEGER NOT NULL,
     PRIMARY KEY (robot_id, sequence)
   ) STRICT;
   CREATE INDEX v2_events_created_ms ON v2_events (created_ms);`
];

function loadSqlite() {
  try {
    return require('node:sqlite');
  } catch (error) {
    throw new Error('The V2 command store needs the built-in node:sqlite module (Node 22.13+, or 22.9+ with --experimental-sqlite): ' + error.message);
  }
}

function migrate(db) {
  const current = db.prepare('PRAGMA user_version').get().user_version;
  if (current > SCHEMA_VERSION) {
    throw new Error(`V2 command database schema ${current} is newer than supported version ${SCHEMA_VERSION}`);
  }
  for (let version = current; version < SCHEMA_VERSION; version++) {
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(migrations[version]);
      db.exec(`PRAGMA user_version = ${version + 1}`);
      db.exec('COMMIT');
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch { /* SQLite already rolled back */ }
      throw error;
    }
  }
}

function createV2CommandStore({
  databasePath = ':memory:',
  busyTimeoutMs = 5000,
  now = Date.now,
  retentionMs = DAY_MS,
  randomUUID = crypto.randomUUID,
  cleanupBatchSize = 500,
  cleanupIntervalMs = 60 * 1000,
  closeWaitMs = 2000,
  eventReplayLimit = 500
} = {}) {
  const replayLimit = Math.max(0, Math.trunc(eventReplayLimit));
  const { DatabaseSync } = loadSqlite();
  const inMemory = databasePath === ':memory:';
  if (!inMemory) fs.mkdirSync(path.dirname(path.resolve(databasePath)), { recursive: true });
  const db = new DatabaseSync(databasePath);
  try {
    db.exec(`PRAGMA busy_timeout = ${Math.max(0, Math.trunc(busyTimeoutMs))}`);
    db.exec('PRAGMA foreign_keys = ON');
    if (!inMemory) {
      // Exclusive locking must be chosen before WAL so no shared-memory index is
      // needed and a second gateway process cannot open the same file.
      db.exec('PRAGMA locking_mode = EXCLUSIVE');
      const mode = db.prepare('PRAGMA journal_mode = WAL').get().journal_mode;
      if (String(mode).toLowerCase() !== 'wal') throw new Error('Cannot enable WAL for the V2 command database');
      db.exec('PRAGMA synchronous = FULL');
    }
    migrate(db);
  } catch (error) {
    db.close();
    throw error;
  }

  const sql = {
    insertCommand: db.prepare(`INSERT INTO v2_commands
      (id, robot_id, kind, state, outcome, created_at, updated_at, created_ms)
      VALUES (?, ?, ?, 'accepted', 'not_executed', ?, ?, ?)`),
    getCommand: db.prepare('SELECT * FROM v2_commands WHERE id = ? AND created_ms >= ?'),
    markRunning: db.prepare(`UPDATE v2_commands SET state = 'running', updated_at = ?
      WHERE id = ? AND state = 'accepted'`),
    finish: db.prepare(`UPDATE v2_commands
      SET state = ?, outcome = ?, result_json = ?, problem_json = ?, updated_at = ?
      WHERE id = ? AND state IN ('accepted', 'running')`),
    getById: db.prepare('SELECT * FROM v2_commands WHERE id = ?'),
    listInFlight: db.prepare(`SELECT id, state FROM v2_commands
      WHERE state IN ('accepted', 'running') ORDER BY created_ms`),
    activeForRobot: db.prepare(`SELECT * FROM v2_commands
      WHERE robot_id = ? AND state IN ('accepted', 'running') ORDER BY created_ms LIMIT ?`),
    reconcileOne: db.prepare(`UPDATE v2_commands
      SET state = 'outcome_unknown', outcome = 'unknown', problem_json = ?, updated_at = ?
      WHERE id = ? AND state IN ('accepted', 'running')`),
    ensureStream: db.prepare(`INSERT OR IGNORE INTO v2_event_streams
      (robot_id, last_sequence, replay_floor) VALUES (?, 0, 0)`),
    getStream: db.prepare('SELECT last_sequence, replay_floor FROM v2_event_streams WHERE robot_id = ?'),
    bumpSequence: db.prepare('UPDATE v2_event_streams SET last_sequence = last_sequence + 1 WHERE robot_id = ?'),
    setFloor: db.prepare('UPDATE v2_event_streams SET replay_floor = ? WHERE robot_id = ? AND replay_floor < ?'),
    insertEvent: db.prepare(`INSERT INTO v2_events
      (robot_id, sequence, id, type, source, time, data_json, created_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`),
    pruneEvents: db.prepare('DELETE FROM v2_events WHERE robot_id = ? AND sequence <= ?'),
    eventsAfter: db.prepare(`SELECT * FROM v2_events
      WHERE robot_id = ? AND sequence > ? AND sequence <= ? ORDER BY sequence`),
    // Age-based retention: raise each floor to the newest expired event, then
    // drop everything at or below the floor, so the log never has a hole above it.
    raiseFloorsByAge: db.prepare(`UPDATE v2_event_streams SET replay_floor = MAX(replay_floor,
        (SELECT MAX(sequence) FROM v2_events e WHERE e.robot_id = v2_event_streams.robot_id AND e.created_ms < ?))
      WHERE EXISTS (SELECT 1 FROM v2_events e WHERE e.robot_id = v2_event_streams.robot_id AND e.created_ms < ?)`),
    deleteBelowFloors: db.prepare(`DELETE FROM v2_events WHERE sequence <=
      (SELECT replay_floor FROM v2_event_streams s WHERE s.robot_id = v2_events.robot_id)`),
    getKey: db.prepare('SELECT * FROM v2_idempotency_keys WHERE principal = ? AND key_hash = ?'),
    deleteKey: db.prepare('DELETE FROM v2_idempotency_keys WHERE principal = ? AND key_hash = ?'),
    insertKey: db.prepare(`INSERT INTO v2_idempotency_keys
      (principal, key_hash, fingerprint, command_id, created_ms) VALUES (?, ?, ?, ?, ?)`),
    // In-flight commands are never deleted; their idempotency keys go with them
    // through ON DELETE CASCADE. Expired keys of live commands are removed at
    // admission time instead (see admit).
    cleanupCommands: db.prepare(`DELETE FROM v2_commands WHERE id IN (
      SELECT id FROM v2_commands
      WHERE created_ms < ? AND state NOT IN ('accepted', 'running')
      ORDER BY created_ms LIMIT ?)`),
    cleanupKeys: db.prepare(`DELETE FROM v2_idempotency_keys WHERE rowid IN (
      SELECT rowid FROM v2_idempotency_keys WHERE created_ms < ? ORDER BY created_ms LIMIT ?)`)
  };

  const inFlight = new Set();
  let closed = false;
  let lastCleanupMs = -Infinity;

  function timestamp(ms = now()) { return new Date(ms).toISOString(); }
  function cutoff() { return now() - retentionMs; }
  function hashKey(key) { return crypto.createHash('sha256').update(key, 'utf8').digest('hex'); }
  function ensureOpen() {
    if (closed) throw new AppError('SERVICE_UNAVAILABLE', 'Command store is closed', 503);
  }

  function transaction(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const value = fn();
      db.exec('COMMIT');
      return value;
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch { /* SQLite already rolled back */ }
      throw error;
    }
  }

  function view(row) {
    const value = {
      id: row.id, robot_id: row.robot_id, kind: row.kind,
      state: row.state, outcome: row.outcome,
      created_at: row.created_at, updated_at: row.updated_at
    };
    if (row.result_json !== null) value.result = JSON.parse(row.result_json);
    if (row.problem_json !== null) value.problem = JSON.parse(row.problem_json);
    return value;
  }

  // Bounded: at most cleanupBatchSize rows per table per call. Throttled so a
  // busy gateway does not scan on every request.
  function cleanup({ force = false } = {}) {
    if (closed) return { commands: 0, keys: 0 };
    const at = now();
    if (!force && at - lastCleanupMs < cleanupIntervalMs) return { commands: 0, keys: 0 };
    lastCleanupMs = at;
    const limit = at - retentionMs;
    return transaction(() => {
      // Event log volume is already bounded per robot by replayLimit; this only
      // applies the age limit. Not part of the returned counts.
      sql.raiseFloorsByAge.run(limit, limit);
      sql.deleteBelowFloors.run();
      return {
        commands: Number(sql.cleanupCommands.run(limit, cleanupBatchSize).changes),
        keys: Number(sql.cleanupKeys.run(limit, cleanupBatchSize).changes)
      };
    });
  }

  // ---- Event log -------------------------------------------------------------
  const listeners = new Set();

  function commandSource(robotId, id) {
    return `/api/v2/robots/${encodeURIComponent(robotId)}/commands/${id}`;
  }

  // Must be called inside a transaction.
  function nextSequence(robotId) {
    sql.ensureStream.run(robotId);
    sql.bumpSequence.run(robotId);
    return Number(sql.getStream.get(robotId).last_sequence);
  }

  // Must be called inside a transaction. Returns the CloudEvents-style envelope.
  function appendInTransaction(robotId, type, source, data) {
    const sequence = nextSequence(robotId);
    const createdMs = now();
    const envelope = {
      specversion: '1.0', id: crypto.randomUUID(), type, source,
      time: timestamp(createdMs), robot_id: robotId, sequence, data
    };
    if (replayLimit > 0) {
      sql.insertEvent.run(robotId, sequence, envelope.id, type, source, envelope.time, JSON.stringify(data), createdMs);
    }
    const floor = sequence - replayLimit;
    if (floor > 0) {
      sql.pruneEvents.run(robotId, floor);
      sql.setFloor.run(floor, robotId, floor);
    }
    return envelope;
  }

  // Must be called inside a transaction, after the row change was persisted.
  function commandEvent(id, previousState) {
    const row = sql.getById.get(id);
    return appendInTransaction(row.robot_id, 'command.status.changed', commandSource(row.robot_id, id), {
      command: view(row), previous_state: previousState ?? null
    });
  }

  // Called only after commit. A failing listener never affects the store.
  function publish(events) {
    for (const event of events) {
      for (const listener of [...listeners]) {
        try { listener(event); } catch { /* listener isolation */ }
      }
    }
  }

  function subscribe(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  function appendEvent(robotId, type, source, data) {
    ensureOpen();
    const event = transaction(() => appendInTransaction(robotId, type, source, data));
    publish([event]);
    return event;
  }

  function eventFromRow(row) {
    return {
      specversion: '1.0', id: row.id, type: row.type, source: row.source, time: row.time,
      robot_id: row.robot_id, sequence: Number(row.sequence), data: JSON.parse(row.data_json)
    };
  }

  // One transaction: read the latest sequence, reserve the snapshot's own
  // sequence (greater than latest; never stored, so it is a harmless gap for
  // other clients), read bounded replay and the in-flight commands.
  function openEventStream(robotId, since) {
    ensureOpen();
    return transaction(() => {
      sql.ensureStream.run(robotId);
      const stream = sql.getStream.get(robotId);
      const latest = Number(stream.last_sequence);
      const floor = Number(stream.replay_floor);
      const sequence = nextSequence(robotId);
      let replay = null;
      if (since !== undefined) {
        const available = since >= floor && since <= latest;
        const events = available ? sql.eventsAfter.all(robotId, since, latest).map(eventFromRow) : [];
        replay = { requested_after: since, available, from: events.length ? events[0].sequence : null, events };
      }
      const activeCommands = sql.activeForRobot.all(robotId, ACTIVE_COMMAND_LIMIT).map(view);
      return { latest, sequence, replay, activeCommands };
    });
  }

  function get(robotId, commandId) {
    ensureOpen();
    cleanup();
    const row = sql.getCommand.get(commandId, cutoff());
    if (!row || row.robot_id !== robotId) throw new AppError('COMMAND_NOT_FOUND', 'Command not found', 404);
    return { data: view(row) };
  }

  function record(statement, id, ...values) {
    // A write after close (or any storage error) must not crash the process. The
    // row then stays accepted/running and is reconciled to outcome_unknown on the
    // next start, which is the conservative answer. The status event is written
    // in the same transaction, and only when the row actually changed, so each
    // persisted transition produces exactly one event.
    if (closed) return;
    let events;
    try {
      events = transaction(() => {
        const before = sql.getById.get(id);
        const changed = Number(statement.run(...values, id).changes) === 1;
        return changed ? [commandEvent(id, before?.state)] : [];
      });
    } catch { return; /* reconciled on next open */ }
    publish(events);
  }

  function execute(id, work) {
    const task = (async () => {
      await null;
      record(sql.markRunning, id, timestamp());
      let state, outcome, result = null, problem = null;
      try {
        const value = await work();
        state = 'succeeded';
        outcome = 'executed';
        // Serialisation must never turn an executed command into a "failure".
        try { result = value === undefined ? null : JSON.stringify(value) ?? null; } catch { result = null; }
      } catch (error) {
        const unknown = error?.code === 'STOP_UNCONFIRMED' || error?.details?.outcomeUnknown;
        const rejected = error?.status === 422;
        state = unknown ? 'outcome_unknown' : rejected ? 'rejected' : 'failed';
        outcome = unknown ? 'unknown' : rejected ? 'rejected' : 'not_executed';
        problem = JSON.stringify({
          code: String(error?.code || 'INTERNAL_ERROR').toLowerCase(),
          title: error?.message || 'Command failed'
        });
      }
      record(sql.finish, id, state, outcome, result, problem, timestamp());
    })();
    inFlight.add(task);
    task.finally(() => inFlight.delete(task));
  }

  function admit({ principal, idempotencyKey, fingerprint, robotId, kind, work }) {
    ensureOpen();
    cleanup();
    const keyHash = idempotencyKey ? hashKey(idempotencyKey) : null;
    const admitted = transaction(() => {
      if (keyHash) {
        const existing = sql.getKey.get(principal, keyHash);
        if (existing && existing.created_ms >= cutoff()) {
          if (existing.fingerprint !== fingerprint) {
            throw new AppError('IDEMPOTENCY_CONFLICT', 'Idempotency key was already used with a different request', 409);
          }
          return { replayCommandId: existing.command_id };
        }
        if (existing) sql.deleteKey.run(principal, keyHash); // expired: the key may be reused
      }
      const id = randomUUID();
      const createdMs = now();
      const createdAt = timestamp(createdMs);
      sql.insertCommand.run(id, robotId, kind, createdAt, createdAt, createdMs);
      if (keyHash) sql.insertKey.run(principal, keyHash, fingerprint, id, createdMs);
      return { id, event: commandEvent(id, null) };
    });
    if (admitted.replayCommandId) return { command: get(robotId, admitted.replayCommandId), reused: true };
    publish([admitted.event]);
    const command = get(robotId, admitted.id);
    execute(admitted.id, work);
    return { command, reused: false };
  }

  // Runs once at open: anything still accepted/running belongs to a process that
  // ended without recording an outcome. Each reconciliation is a persisted
  // transition and is logged as one event (no listener exists yet; clients see
  // it through replay or the snapshot).
  const reconcileProblem = JSON.stringify({
    code: 'outcome_unknown',
    title: 'The gateway stopped before this command recorded an outcome. Check the robot; the command was not retried.'
  });
  const reconciled = transaction(() => {
    let count = 0;
    for (const row of sql.listInFlight.all()) {
      if (Number(sql.reconcileOne.run(reconcileProblem, timestamp(), row.id).changes) === 1) {
        commandEvent(row.id, row.state);
        count++;
      }
    }
    return count;
  });
  cleanup({ force: true });

  async function close({ waitMs = closeWaitMs } = {}) {
    if (closed) return;
    if (inFlight.size && waitMs > 0) {
      let timer;
      await Promise.race([
        Promise.allSettled([...inFlight]),
        new Promise(resolve => { timer = setTimeout(resolve, waitMs); })
      ]);
      clearTimeout(timer);
    }
    closed = true;
    listeners.clear();
    db.close();
  }

  const events = { subscribe, append: appendEvent, openStream: openEventStream, replayLimit };
  return { admit, get, cleanup, close, events, reconciledOnOpen: reconciled, schemaVersion: SCHEMA_VERSION };
}

module.exports = { createV2CommandStore, SCHEMA_VERSION };
