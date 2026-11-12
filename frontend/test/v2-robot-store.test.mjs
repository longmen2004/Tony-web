import test from 'node:test';
import assert from 'node:assert/strict';
import { createRobotStore, reduceRobotState, initialRobotState, activeCommands, MAX_COMMANDS } from '../public/v2/robot-store.mjs';

const R = 'R1';
const robot = { id: R, status: 'online', ip: '192.168.0.5', model: 'RCSABOTPRO', version: '2.0', last_seen: '2026-11-12T00:00:00.000Z' };
const cmd = (id, state, extra = {}) => ({ id, robot_id: R, kind: 'stop', state, outcome: state === 'succeeded' ? 'executed' : 'unknown', created_at: '2026-11-12T00:00:00.000Z', updated_at: '2026-11-12T00:00:01.000Z', ...extra });
const event = (sequence, type, data, robot_id = R) => ({ specversion: '1.0', id: 'e' + sequence, type, source: '/x', time: 't', robot_id, sequence, data });
const snapshotEvent = (sequence, latest, active = [], resume) => event(sequence, 'robot.state.snapshot', {
  latest_sequence: latest,
  state: { robot, mode: { loaded_mode_id: null, running: null, phase: 'unknown', reason: 'not authoritative' }, observed_at: 'now', source: 'v1_compatibility', commands: { active } },
  ...(resume ? { resume } : {})
});

function isDeepFrozen(value) {
  if (!value || typeof value !== 'object') return true;
  return Object.isFrozen(value) && Object.values(value).every(isDeepFrozen);
}

function live(store) {
  store.dispatch({ type: 'connection/status', status: 'live', transport: 'test' });
}

test('state is deeply frozen and unchanged actions keep the same reference', () => {
  const store = createRobotStore({ robotId: R });
  const before = store.getState();
  assert.ok(isDeepFrozen(before));
  assert.equal(store.dispatch({ type: 'nope' }), before);
  assert.equal(store.dispatch({ type: 'robot/select', robotId: R }), before);
  store.dispatch({ type: 'event/received', event: snapshotEvent(5, 4) });
  const after = store.getState();
  assert.notEqual(after, before);
  assert.ok(isDeepFrozen(after));
  assert.equal(before.robot, null, 'the previous tree was not mutated');
  assert.throws(() => { 'use strict'; after.robot.status = 'offline'; }, TypeError);
});

test('reducer is pure: same input, same output, input untouched', () => {
  const start = initialRobotState(R);
  const action = { type: 'event/received', event: snapshotEvent(5, 4, [cmd('c1', 'running')]) };
  const a = reduceRobotState(start, action);
  const b = reduceRobotState(start, action);
  assert.deepEqual(a, b);
  assert.deepEqual(start, initialRobotState(R));
});

test('events before the first snapshot, and after a disconnect, are ignored', () => {
  const store = createRobotStore({ robotId: R });
  store.dispatch({ type: 'event/received', event: event(1, 'command.status.changed', { command: cmd('c1', 'accepted') }) });
  assert.deepEqual(store.getState().commands, {});
  assert.equal(store.getState().ignored.beforeSnapshot, 1);

  store.dispatch({ type: 'event/received', event: snapshotEvent(3, 2) });
  live(store);
  assert.equal(store.getState().synced, true);
  store.dispatch({ type: 'event/received', event: event(4, 'command.status.changed', { command: cmd('c1', 'accepted') }) });
  assert.equal(store.getState().commands.c1.state, 'accepted');

  store.dispatch({ type: 'connection/status', status: 'error', reason: 'network_error' });
  assert.equal(store.getState().synced, false, 'a disconnect needs a fresh snapshot');
  store.dispatch({ type: 'event/received', event: event(5, 'command.status.changed', { command: cmd('c1', 'succeeded') }) });
  assert.equal(store.getState().commands.c1.state, 'accepted', 'not applied while unsynced');
});

test('duplicates and old sequences are dropped; gaps are allowed', () => {
  const store = createRobotStore({ robotId: R });
  store.dispatch({ type: 'event/received', event: snapshotEvent(11, 10) });
  store.dispatch({ type: 'event/received', event: event(10, 'command.status.changed', { command: cmd('old', 'accepted') }) });
  assert.equal(store.getState().commands.old, undefined, 'already part of the snapshot');
  store.dispatch({ type: 'event/received', event: event(15, 'command.status.changed', { command: cmd('c1', 'running') }) });
  store.dispatch({ type: 'event/received', event: event(15, 'command.status.changed', { command: cmd('c2', 'running') }) });
  assert.deepEqual(Object.keys(store.getState().commands), ['c1']);
  assert.equal(store.getState().sequence, 15);
  assert.equal(store.getState().resumeAfter, 15);
  assert.equal(store.getState().ignored.duplicate, 2);
});

test('replay after a reconnect applies missed events numbered below the snapshot', () => {
  const store = createRobotStore({ robotId: R });
  store.dispatch({ type: 'event/received', event: snapshotEvent(6, 5, [cmd('c1', 'running')]) });
  store.dispatch({ type: 'connection/status', status: 'error' });
  store.dispatch({ type: 'event/received', event: snapshotEvent(12, 8, [], { requested_after: 6, replay_available: true, replay_from: 7 }) });
  assert.equal(store.getState().commands.c1.state, 'running', 'kept: the replay will settle it');
  assert.equal(store.getState().resumeAfter, 6, 'do not skip the replay on a further reconnect');
  store.dispatch({ type: 'event/received', event: { ...event(7, 'command.status.changed', { command: cmd('c1', 'succeeded') }), replayed: true } });
  assert.equal(store.getState().commands.c1.state, 'succeeded');
  assert.deepEqual(activeCommands(store.getState()), []);
});

test('a snapshot without replay is authoritative and discards older commands', () => {
  const store = createRobotStore({ robotId: R });
  store.dispatch({ type: 'event/received', event: snapshotEvent(3, 2, [cmd('c1', 'running')]) });
  store.dispatch({ type: 'event/received', event: snapshotEvent(40, 1, [cmd('c9', 'accepted')], { requested_after: 3, replay_available: false, replay_from: null }) });
  assert.deepEqual(Object.keys(store.getState().commands), ['c9']);
  assert.equal(store.getState().sequence, 1, 'the store follows the server sequence even after a reset');
});

test('command state never moves backwards and terminal is final', () => {
  const store = createRobotStore({ robotId: R });
  const send = c => store.dispatch({ type: 'command/received', robotId: R, command: c });
  send(cmd('c1', 'running'));
  const s = store.getState();
  assert.equal(send(cmd('c1', 'accepted')), s, 'late accepted ignored');
  send(cmd('c1', 'outcome_unknown'));
  send(cmd('c1', 'running'));
  send(cmd('c1', 'succeeded'));
  assert.equal(store.getState().commands.c1.state, 'outcome_unknown', 'an unknown outcome is never upgraded by the client');
  send({ id: 'bad', state: 'exploded' });
  send(cmd('c2', 'accepted', { robot_id: 'OTHER' }));
  assert.deepEqual(Object.keys(store.getState().commands), ['c1']);
});

test('mode is copied from the gateway only and defaults to unknown', () => {
  const store = createRobotStore({ robotId: R });
  assert.deepEqual(store.getState().mode, { loaded_mode_id: null, running: null, phase: 'unknown', reason: null });
  store.dispatch({ type: 'snapshot/received', robotId: R, snapshot: { state: { robot, mode: { loaded_mode_id: '5', running: 'yes', phase: 7 } }, source: 'http_polling' } });
  assert.deepEqual(store.getState().mode, { loaded_mode_id: null, running: null, phase: 'unknown', reason: null }, 'malformed fields are not coerced');
  store.dispatch({ type: 'command/received', robotId: R, command: cmd('c1', 'succeeded', { kind: 'mode_start' }) });
  assert.equal(store.getState().mode.phase, 'unknown', 'commands never imply mode');
});

test('polled snapshots sync state but give no event baseline', () => {
  const store = createRobotStore({ robotId: R });
  store.dispatch({ type: 'snapshot/received', robotId: R, snapshot: { state: { robot, mode: null }, source: 'http_polling' } });
  store.dispatch({ type: 'connection/status', status: 'polling', transport: 'polling' });
  const s = store.getState();
  assert.equal(s.synced, true);
  assert.equal(s.sequence, null);
  assert.equal(s.stateSource, 'http_polling');
  assert.equal(s.connection.realtime, false);
  store.dispatch({ type: 'event/received', event: event(9, 'command.status.changed', { command: cmd('c1', 'running') }) });
  assert.deepEqual(store.getState().commands, {}, 'an unordered event is not applied');
});

test('only known fields are stored; other robots and unknown fields are dropped', () => {
  const store = createRobotStore({ robotId: R });
  store.dispatch({ type: 'snapshot/received', robotId: R, snapshot: { state: { robot: { ...robot, authorization: 'Bearer secret' }, headers: { authorization: 'x' } } } });
  store.dispatch({ type: 'snapshot/received', robotId: 'OTHER', snapshot: { state: { robot: { id: 'OTHER', status: 'online' } } } });
  store.dispatch({ type: 'event/received', event: event(1, 'robot.presence.changed', { robot: { id: 'OTHER' } }, 'OTHER') });
  const text = JSON.stringify(store.getState());
  assert.ok(!text.includes('secret') && !text.includes('authorization'));
  assert.equal(store.getState().robot.id, R);
  assert.equal(store.getState().ignored.otherRobot, 1);
  store.dispatch({ type: 'snapshot/received', robotId: R, snapshot: { state: { robot: { id: 'OTHER' } } } });
  assert.equal(store.getState().robot.id, R, 'a mismatched robot body is refused');
});

test('presence events update the robot; selecting another robot resets everything', () => {
  const store = createRobotStore({ robotId: R });
  store.dispatch({ type: 'event/received', event: snapshotEvent(2, 1) });
  store.dispatch({ type: 'event/received', event: event(3, 'robot.presence.changed', { robot: { ...robot, status: 'offline' } }) });
  assert.equal(store.getState().robot.status, 'offline');
  store.dispatch({ type: 'event/received', event: event(4, 'something.new', {}) });
  assert.equal(store.getState().sequence, 4, 'unknown types advance the sequence only');
  store.dispatch({ type: 'robot/select', robotId: 'R2' });
  assert.deepEqual(store.getState(), initialRobotState('R2'));
});

test('capabilities are validated and frozen', () => {
  const store = createRobotStore({ robotId: R });
  const before = store.getState();
  store.dispatch({ type: 'capabilities/received', robotId: R, capabilities: { modes: 'x' } });
  assert.equal(store.getState(), before);
  store.dispatch({ type: 'capabilities/received', robotId: R, capabilities: { api_version: '2.0-compat-v1', modes: [{ id: 1, registered: true }] } });
  assert.equal(store.getState().capabilities.modes[0].id, 1);
  assert.ok(isDeepFrozen(store.getState()));
});

test('the command map is bounded without dropping in-flight commands', () => {
  const store = createRobotStore({ robotId: R });
  store.dispatch({ type: 'command/received', robotId: R, command: cmd('live', 'running', { updated_at: '2000-01-01T00:00:00.000Z' }) });
  for (let i = 0; i < MAX_COMMANDS + 20; i++) {
    store.dispatch({ type: 'command/received', robotId: R, command: cmd('t' + i, 'succeeded', { updated_at: new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString() }) });
  }
  const commands = store.getState().commands;
  assert.equal(Object.keys(commands).length, MAX_COMMANDS);
  assert.ok(commands.live, 'in-flight kept');
  assert.equal(commands.t0, undefined, 'oldest terminal dropped');
  assert.ok(commands['t' + (MAX_COMMANDS + 19)]);
});

test('subscribers are notified on change only and a throwing one does not break others', () => {
  const errors = [];
  const store = createRobotStore({ robotId: R, onListenerError: error => errors.push(error.message) });
  const seen = [];
  store.subscribe(() => { throw new Error('bad subscriber'); });
  const off = store.subscribe((next, previous) => seen.push([next.connection.status, previous.connection.status]));
  store.dispatch({ type: 'connection/status', status: 'connecting' });
  store.dispatch({ type: 'connection/status', status: 'connecting' });
  off();
  store.dispatch({ type: 'connection/status', status: 'stopped' });
  assert.deepEqual(seen, [['connecting', 'idle']]);
  assert.deepEqual(errors, ['bad subscriber', 'bad subscriber'], 'reported, not swallowed');
});
