const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const { createV2CommandStore, SCHEMA_VERSION } = require('../src/services/v2CommandStore.cjs');

const storePath = require.resolve('../src/services/v2CommandStore.cjs');
const settle = () => new Promise(resolve => setTimeout(resolve, 5));
const request = (overrides = {}) => ({
  principal: 'principal-a', idempotencyKey: 'stop-key-0000000001', fingerprint: 'POST\n/stop\n{}',
  robotId: 'R1', kind: 'stop', work: async () => ({ stopped: true }), ...overrides
});

// One after-hook owns both teardown steps so every SQLite handle opened via
// open() is closed before the temp directory is removed (Windows refuses to
// delete files that still have open handles).
function tempDb(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rcsa-v2-store-'));
  const databasePath = path.join(dir, 'nested', 'commands.sqlite');
  const stores = [];
  t.after(async () => {
    for (const store of stores.reverse()) await store.close({ waitMs: 0 });
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const open = (options = {}) => {
    const store = createV2CommandStore({ databasePath, ...options });
    stores.push(store);
    return store;
  };
  return { databasePath, open };
}

function memoryStore(t, options = {}) {
  const store = createV2CommandStore({ databasePath: ':memory:', ...options });
  t.after(() => store.close({ waitMs: 0 }));
  return store;
}

test('records command outcomes with the existing state/outcome semantics', async t => {
  const store = memoryStore(t);
  const cases = [
    [async () => ({ ok: 1 }), 'succeeded', 'executed'],
    [async () => { throw Object.assign(new Error('Check robot'), { code: 'STOP_UNCONFIRMED', status: 502 }); }, 'outcome_unknown', 'unknown'],
    [async () => { throw Object.assign(new Error('lost'), { code: 'X', details: { outcomeUnknown: true } }); }, 'outcome_unknown', 'unknown'],
    [async () => { throw Object.assign(new Error('bad'), { code: 'INVALID', status: 422 }); }, 'rejected', 'rejected'],
    [async () => { throw new Error('boom'); }, 'failed', 'not_executed']
  ];
  for (const [work, state, outcome] of cases) {
    const { command, reused } = store.admit(request({ idempotencyKey: undefined, work }));
    assert.equal(reused, false);
    assert.equal(command.data.state, 'accepted');
    assert.equal(command.data.outcome, 'not_executed');
    await settle();
    const final = store.get('R1', command.data.id).data;
    assert.equal(final.state, state);
    assert.equal(final.outcome, outcome);
    if (state === 'succeeded') assert.deepEqual(final.result, { ok: 1 });
    else assert.equal(typeof final.problem.code, 'string');
  }
  assert.throws(() => store.get('OTHER', store.admit(request({ idempotencyKey: undefined })).command.data.id), { code: 'COMMAND_NOT_FOUND' });
});

test('idempotency is scoped by principal+key, replays the original command and rejects fingerprint conflicts', async t => {
  const store = memoryStore(t);
  let calls = 0;
  const work = async () => { calls++; return { stopped: true }; };
  const first = store.admit(request({ work }));
  const replay = store.admit(request({ work }));
  assert.equal(replay.reused, true);
  assert.equal(replay.command.data.id, first.command.data.id);
  assert.throws(() => store.admit(request({ work, fingerprint: 'different' })), { code: 'IDEMPOTENCY_CONFLICT', status: 409 });
  const otherPrincipal = store.admit(request({ work, principal: 'principal-b' }));
  assert.equal(otherPrincipal.reused, false);
  assert.notEqual(otherPrincipal.command.data.id, first.command.data.id);
  await settle();
  assert.equal(calls, 2);
  assert.equal(store.admit(request({ work })).command.data.state, 'succeeded');
});

test('concurrent identical idempotent admissions execute the work once', async t => {
  const store = memoryStore(t);
  let calls = 0;
  const work = async () => { calls++; await settle(); return {}; };
  const results = await Promise.all(Array.from({ length: 50 }, () => Promise.resolve().then(() => store.admit(request({ work })))));
  assert.equal(new Set(results.map(result => result.command.data.id)).size, 1);
  assert.equal(results.filter(result => !result.reused).length, 1);
  await settle(); await settle();
  assert.equal(calls, 1);
});

test('24h retention expires commands and keys; cleanup is bounded and keeps in-flight commands', async t => {
  let clock = Date.parse('2026-01-01T00:00:00Z');
  const store = memoryStore(t, { now: () => clock, cleanupBatchSize: 2, cleanupIntervalMs: 0 });
  const ids = [];
  for (let i = 0; i < 5; i++) ids.push(store.admit(request({ idempotencyKey: `retention-key-00000${i}` })).command.data.id);
  const pending = store.admit(request({ idempotencyKey: 'retention-pending-01', work: () => new Promise(() => {}) })).command.data.id;
  await settle();
  clock += 24 * 60 * 60 * 1000 - 1;
  assert.equal(store.get('R1', ids[0]).data.state, 'succeeded');
  clock += 2;
  assert.throws(() => store.get('R1', ids[0]), { code: 'COMMAND_NOT_FOUND' });
  assert.throws(() => store.get('R1', pending), { code: 'COMMAND_NOT_FOUND' });
  const batch = store.cleanup({ force: true });
  assert.ok(batch.commands <= 2 && batch.keys <= 2);
  store.cleanup({ force: true }); store.cleanup({ force: true });
  assert.deepEqual(store.cleanup({ force: true }), { commands: 0, keys: 0 });
  // An expired key may be reused for a new command.
  const fresh = store.admit(request({ idempotencyKey: 'retention-key-000000' }));
  assert.equal(fresh.reused, false);
  assert.notEqual(fresh.command.data.id, ids[0]);
  const expiredPendingKey = store.admit(request({ idempotencyKey: 'retention-pending-01' }));
  assert.equal(expiredPendingKey.reused, false);
});

test('file database uses schema versioning, WAL and survives a clean restart', async t => {
  const { databasePath, open } = tempDb(t);
  let calls = 0;
  const work = async () => { calls++; return { stopped: true }; };
  const first = open();
  assert.equal(first.schemaVersion, SCHEMA_VERSION);
  const id = first.admit(request({ work })).command.data.id;
  await first.close();

  const second = open();
  assert.equal(second.reconciledOnOpen, 0);
  assert.equal(second.get('R1', id).data.state, 'succeeded');
  const replay = second.admit(request({ work }));
  assert.equal(replay.reused, true);
  assert.equal(replay.command.data.id, id);
  assert.throws(() => second.admit(request({ work, fingerprint: 'other' })), { code: 'IDEMPOTENCY_CONFLICT' });
  await settle();
  assert.equal(calls, 1);
  await second.close();

  const raw = new DatabaseSync(databasePath, { readOnly: true });
  assert.equal(raw.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
  assert.equal(raw.prepare('PRAGMA journal_mode').get().journal_mode, 'wal');
  const key = raw.prepare('SELECT key_hash FROM v2_idempotency_keys').get().key_hash;
  assert.match(key, /^[0-9a-f]{64}$/, 'raw idempotency keys are not stored');
  raw.close();
});

test('unclean process exit: accepted/running commands reconcile to outcome_unknown and are never rerun', async t => {
  const { databasePath, open } = tempDb(t);
  const child = `
    const { createV2CommandStore } = require(${JSON.stringify(storePath)});
    const store = createV2CommandStore({ databasePath: ${JSON.stringify(databasePath)} });
    const base = { principal: 'principal-a', fingerprint: 'POST\\n/stop\\n{}', robotId: 'R1', kind: 'stop' };
    const running = store.admit({ ...base, idempotencyKey: 'crash-running-key-01', work: () => new Promise(() => {}) }).command.data.id;
    setTimeout(() => {
      const accepted = store.admit({ ...base, idempotencyKey: 'crash-accepted-key-1', work: () => new Promise(() => {}) }).command.data.id;
      process.stdout.write(JSON.stringify({ running, accepted }));
      process.exit(0); // synchronous exit before the second command starts: no close(), no outcome
    }, 20);`;
  const ids = JSON.parse(execFileSync(process.execPath, ['-e', child], { encoding: 'utf8' }));

  let calls = 0;
  const store = open();
  assert.equal(store.reconciledOnOpen, 2);
  for (const [id, key] of [[ids.running, 'crash-running-key-01'], [ids.accepted, 'crash-accepted-key-1']]) {
    const command = store.get('R1', id).data;
    assert.equal(command.state, 'outcome_unknown');
    assert.equal(command.outcome, 'unknown');
    assert.equal(command.problem.code, 'outcome_unknown');
    const replay = store.admit(request({ idempotencyKey: key, work: async () => { calls++; } }));
    assert.equal(replay.reused, true);
    assert.equal(replay.command.data.id, id);
  }
  await settle();
  assert.equal(calls, 0);
});

test('a second gateway cannot open a database file that is already owned', async t => {
  const { databasePath, open } = tempDb(t);
  open(); // owner store; closed by tempDb's teardown before the directory is removed
  assert.throws(() => createV2CommandStore({ databasePath, busyTimeoutMs: 0 }), /locked|busy/i);
});

test('close waits (bounded) for in-flight work, then refuses new admissions', async t => {
  const store = createV2CommandStore({ databasePath: ':memory:' });
  let release;
  const { command } = store.admit(request({ work: () => new Promise(resolve => { release = resolve; }) }));
  await settle();
  const closing = store.close({ waitMs: 1000 });
  release({ stopped: true });
  await closing;
  assert.throws(() => store.admit(request({ idempotencyKey: 'after-close-key-0001' })), { status: 503 });
  assert.throws(() => store.get('R1', command.data.id), { status: 503 });
  await store.close(); // idempotent
});

test('refuses a database written by a newer schema version', t => {
  const { databasePath } = tempDb(t);
  fs.mkdirSync(path.dirname(databasePath), { recursive: true });
  const raw = new DatabaseSync(databasePath);
  raw.exec(`PRAGMA user_version = ${SCHEMA_VERSION + 1}`);
  raw.close();
  assert.throws(() => createV2CommandStore({ databasePath }), /newer than supported/);
});
