import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  createPollingTransport, createUnavailableTransport, selectEventTransport, connectTransportToStore,
  browserEventStreamSupport, createSessionEventTransport, eventStreamUrl,
  BROWSER_WEBSOCKET_UNAVAILABLE, MIN_POLL_INTERVAL_MS, MAX_POLL_INTERVAL_MS,
  WEBSOCKET_UNSUPPORTED, WEBSOCKET_CROSS_ORIGIN, WEBSOCKET_RECONNECTING, WEBSOCKET_GAVE_UP, SESSION_ENDED
} from '../public/v2/event-transport.mjs';
import { createRobotStore } from '../public/v2/robot-store.mjs';
import { V2Problem } from '../public/v2/http-client.mjs';

const R = 'R1';
const state = { robot: { id: R, status: 'online' }, mode: { loaded_mode_id: null, running: null, phase: 'unknown' }, source: 'v1_compatibility' };

// Manual timers so tests control every poll.
function clock() {
  const timers = new Map();
  let next = 1;
  return {
    setTimer: (fn, delay) => { const id = next++; timers.set(id, { fn, delay }); return id; },
    clearTimer: id => timers.delete(id),
    delays: () => [...timers.values()].map(t => t.delay),
    async fire() {
      const [id, timer] = timers.entries().next().value;
      timers.delete(id);
      timer.fn();
      await flush();
    },
    get size() { return timers.size; }
  };
}
const flush = () => new Promise(resolve => setImmediate(resolve));

function fakeClient(results) {
  const calls = [];
  return {
    calls,
    getState: async (robotId, options) => {
      calls.push({ robotId, options });
      const result = results.shift();
      if (result instanceof Error) throw result;
      return result ?? state;
    }
  };
}

test('the browser event stream is reported unavailable by design', () => {
  assert.deepEqual(browserEventStreamSupport(), { available: false, reason: BROWSER_WEBSOCKET_UNAVAILABLE });
  const messages = [];
  const transport = createUnavailableTransport();
  transport.subscribe(m => messages.push(m));
  transport.start();
  assert.equal(transport.realtime, false);
  assert.deepEqual(messages, [{ type: 'status', status: 'unavailable', reason: BROWSER_WEBSOCKET_UNAVAILABLE }]);
  assert.equal(selectEventTransport({}).kind, 'unavailable', 'no client, no transport');
});

test('polling delivers sequence-less snapshots, one request at a time, at a bounded interval', async () => {
  const c = clock();
  const client = fakeClient([]);
  const transport = selectEventTransport({ client, robotId: R, intervalMs: 5, setTimer: c.setTimer, clearTimer: c.clearTimer });
  assert.equal(transport.kind, 'polling');
  assert.equal(transport.realtime, false);
  const messages = [];
  transport.subscribe(m => messages.push(m));
  transport.start();
  transport.start();
  await flush();
  assert.equal(client.calls.length, 1, 'start is idempotent');
  assert.deepEqual(messages.map(m => m.type + ':' + (m.status || '')), ['status:connecting', 'snapshot:', 'status:polling']);
  assert.deepEqual(messages[1].snapshot, { state, source: 'http_polling' });
  assert.ok(Object.isFrozen(messages[1]));
  assert.deepEqual(c.delays(), [MIN_POLL_INTERVAL_MS], 'interval clamped to the minimum');
  await c.fire();
  assert.equal(client.calls.length, 2);
  assert.equal(c.size, 1, 'exactly one poll scheduled');
});

test('errors back off; 401/403 and a missing credential stop polling', async () => {
  for (const [error, status] of [
    [new V2Problem({ status: 401, code: 'authentication_required' }), 'unauthorized'],
    [new V2Problem({ status: 403, code: 'forbidden' }), 'unauthorized'],
    [new V2Problem({ code: 'credential_unavailable' }), 'unavailable']
  ]) {
    const c = clock();
    const client = fakeClient([error]);
    const transport = createPollingTransport({ client, robotId: R, setTimer: c.setTimer, clearTimer: c.clearTimer });
    const messages = [];
    transport.subscribe(m => messages.push(m));
    transport.start();
    await flush();
    assert.equal(messages.at(-1).status, status);
    assert.equal(c.size, 0, 'no further polling');
  }

  const c = clock();
  const client = fakeClient([new V2Problem({ code: 'network_error' }), new V2Problem({ status: 503, code: 'presence_stale' }), state]);
  const transport = createPollingTransport({ client, robotId: R, intervalMs: 2000, maxBackoffMs: 5000, setTimer: c.setTimer, clearTimer: c.clearTimer });
  const messages = [];
  transport.subscribe(m => messages.push(m));
  transport.start();
  await flush();
  assert.deepEqual(c.delays(), [4000]);
  await c.fire();
  assert.deepEqual(c.delays(), [5000], 'backoff is capped');
  await c.fire();
  assert.deepEqual(c.delays(), [2000], 'success resets the interval');
  assert.deepEqual(messages.filter(m => m.type === 'status').map(m => m.reason), [null, 'network_error', 'presence_stale', BROWSER_WEBSOCKET_UNAVAILABLE]);
});

test('stop aborts the in-flight request and ignores its late result', async () => {
  const c = clock();
  let release;
  const calls = [];
  const client = { getState: (robotId, { signal }) => { calls.push(signal); return new Promise(resolve => { release = resolve; }); } };
  const transport = createPollingTransport({ client, robotId: R, setTimer: c.setTimer, clearTimer: c.clearTimer });
  const messages = [];
  transport.subscribe(m => messages.push(m));
  transport.start();
  transport.stop();
  assert.equal(calls[0].aborted, true);
  release(state);
  await flush();
  assert.deepEqual(messages.map(m => m.status), ['connecting', 'stopped']);
  assert.equal(c.size, 0);
});

test('a late subscriber receives the current status', async () => {
  const c = clock();
  const transport = createPollingTransport({ client: fakeClient([]), robotId: R, setTimer: c.setTimer, clearTimer: c.clearTimer });
  transport.start();
  await flush();
  const seen = [];
  transport.subscribe(m => seen.push(m.status));
  assert.deepEqual(seen, ['polling']);
});

test('connected to the store: polling syncs state and reports no realtime stream', async () => {
  const c = clock();
  const store = createRobotStore({ robotId: R });
  const transport = createPollingTransport({ client: fakeClient([state, new V2Problem({ status: 401, code: 'authentication_required' })]), robotId: R, setTimer: c.setTimer, clearTimer: c.clearTimer });
  const off = connectTransportToStore(transport, store, R);
  transport.start();
  await flush();
  let s = store.getState();
  assert.equal(s.synced, true);
  assert.equal(s.robot.id, R);
  assert.deepEqual(s.connection, { status: 'polling', transport: 'polling', realtime: false, reason: BROWSER_WEBSOCKET_UNAVAILABLE });
  await c.fire();
  s = store.getState();
  assert.equal(s.connection.status, 'unauthorized');
  assert.equal(s.synced, false, 'state is marked stale, not silently trusted');
  assert.equal(s.robot.id, R, 'last known values stay visible');
  off();
});

test('V2 browser modules never use storage, cookies or console; only the session transport opens a WebSocket', () => {
  for (const name of ['http-client.mjs', 'event-transport.mjs', 'robot-store.mjs']) {
    const source = readFileSync(new URL('../public/v2/' + name, import.meta.url), 'utf8')
      .replace(/^\s*\/\/.*$/gm, ''); // comments may explain why these are avoided
    for (const banned of [/localStorage/, /sessionStorage/, /indexedDB/, /document\.cookie/, /console\./, /EventSource/, /[?&](access_)?token=/, /\.send\(/]) {
      assert.doesNotMatch(source, banned, `${name} must not contain ${banned}`);
    }
    const sockets = [...source.matchAll(/new\s+WebSocket\w*\s*\(([^)]*)\)/g)];
    if (name === 'event-transport.mjs') {
      // Exactly one construction, with the URL as its only argument (no subprotocol).
      assert.equal(sockets.length, 1);
      assert.match(sockets[0][1], /^eventStreamUrl\(origin, robotId, cursor$/);
    } else {
      assert.equal(sockets.length, 0, `${name} must not open a WebSocket`);
    }
  }
});

// ---------- Session WebSocket transport (Phase 3 step 2) ----------
//
// A fake browser WebSocket: records constructor arguments and anything sent,
// and lets the test play the gateway (deliver frames, close with a code).
const ORIGIN = 'http://gateway.test';
const STREAM_URL = 'ws://gateway.test/api/v2/robots/R1/events';
const POLL = MAX_POLL_INTERVAL_MS; // poll timers are told apart from reconnect timers by this delay

function fakeSockets() {
  const instances = [];
  class FakeWebSocket {
    constructor(...args) { this.args = args; this.url = args[0]; this.sent = []; this.closed = false; instances.push(this); }
    send(data) { this.sent.push(data); }
    close() { this.closed = true; }
    deliver(event) { this.onmessage?.({ data: typeof event === 'string' ? event : JSON.stringify(event) }); }
    drop(code = 1006) { this.onerror?.({ type: 'error' }); this.onclose?.({ code, reason: '' }); }
  }
  return { FakeWebSocket, instances, get last() { return instances.at(-1); } };
}

function timers() {
  const pending = new Map();
  let next = 1;
  return {
    setTimer: (fn, delay) => { const id = next++; pending.set(id, { fn, delay }); return id; },
    clearTimer: id => pending.delete(id),
    delays: () => [...pending.values()].map(t => t.delay),
    reconnectDelays: () => [...pending.values()].map(t => t.delay).filter(d => d !== POLL),
    async fireReconnect() {
      const entry = [...pending.entries()].find(([, t]) => t.delay !== POLL);
      assert.ok(entry, 'a reconnect is scheduled');
      pending.delete(entry[0]);
      entry[1].fn();
      await flush();
    },
    get size() { return pending.size; }
  };
}

const envelope = (type, sequence, data, extra = {}) => ({
  specversion: '1.0', id: `00000000-0000-4000-8000-${String(sequence).padStart(12, '0')}`, type,
  source: `/api/v2/robots/${R}`, time: '2026-11-12T00:00:00Z', robot_id: R, sequence, data, ...extra
});
const snapshotEvent = (sequence, latest, { resume, active = [] } = {}) => envelope('robot.state.snapshot', sequence, {
  latest_sequence: latest, state: { ...state, commands: { source: 'gateway_command_store', active } }, ...(resume ? { resume } : {})
});
const commandEvent = (sequence, commandState, extra) => envelope('command.status.changed', sequence, {
  command: { id: 'C1', robot_id: R, kind: 'stop', state: commandState }, previous_state: null
}, extra);

function sessionTransport({ results = [], ...options } = {}) {
  const sockets = fakeSockets();
  const t = timers();
  const client = fakeClient(results);
  const transport = createSessionEventTransport({
    client, robotId: R, origin: ORIGIN, WebSocketImpl: sockets.FakeWebSocket, intervalMs: POLL,
    reconnectBaseMs: 1000, reconnectMaxMs: 5000, maxAttempts: 4, random: () => 1,
    setTimer: t.setTimer, clearTimer: t.clearTimer, ...options
  });
  const messages = [];
  transport.subscribe(m => messages.push(m));
  const store = createRobotStore({ robotId: R });
  connectTransportToStore(transport, store, R);
  const statuses = () => messages.filter(m => m.type === 'status').map(m => `${m.status}:${m.reason}`);
  const delivered = () => messages.filter(m => m.type === 'event').map(m => m.event.sequence);
  return { sockets, timers: t, client, transport, messages, store, statuses, delivered };
}

test('session transport: opens the WebSocket with the URL only, sends nothing, goes live on the snapshot', async () => {
  const s = sessionTransport();
  assert.equal(selectEventTransport({ client: s.client, robotId: R, auth: 'session', origin: ORIGIN, pageOrigin: ORIGIN, WebSocketImpl: s.sockets.FakeWebSocket }).kind, 'websocket');
  s.transport.start();
  s.transport.start();
  assert.equal(s.sockets.instances.length, 1, 'start is idempotent');
  const [ws] = s.sockets.instances;
  assert.deepEqual(ws.args, [STREAM_URL], 'exactly one argument: no subprotocol, no options');
  assert.equal(s.transport.realtime, false);
  ws.deliver(commandEvent(3, 'accepted')); // before the snapshot: ignored
  ws.deliver(snapshotEvent(11, 10));
  ws.deliver(commandEvent(12, 'running'));
  ws.deliver(commandEvent(13, 'succeeded'));
  assert.deepEqual(s.delivered(), [11, 12, 13]);
  assert.deepEqual(s.statuses(), ['connecting:null', 'live:null']);
  assert.equal(s.transport.kind, 'websocket');
  assert.equal(s.transport.realtime, true);
  const st = s.store.getState();
  assert.equal(st.synced, true);
  assert.equal(st.sequence, 13);
  assert.equal(st.commands.C1.state, 'succeeded');
  assert.deepEqual(st.connection, { status: 'live', transport: 'websocket', realtime: true, reason: null });
  assert.deepEqual(ws.sent, [], 'the stream is server-to-client only');
  assert.equal(s.client.calls.length, 0, 'no HTTP polling while live');
  assert.equal(s.timers.size, 0);
  s.transport.stop();
  assert.equal(ws.closed, true);
  assert.equal(s.statuses().at(-1), 'stopped:null');
});

test('session transport: duplicate, out-of-order, foreign and malformed frames never reach the store', async () => {
  const s = sessionTransport();
  s.transport.start();
  const ws = s.sockets.last;
  ws.deliver(snapshotEvent(21, 20));
  ws.deliver(commandEvent(22, 'running'));
  ws.deliver(commandEvent(22, 'running'));                    // duplicate
  ws.deliver(commandEvent(21, 'accepted'));                   // at the snapshot's own sequence
  ws.deliver(commandEvent(24, 'succeeded'));                  // gaps are legal
  ws.deliver(commandEvent(23, 'running'));                    // out of order: older than applied
  ws.deliver({ ...commandEvent(25, 'running'), robot_id: 'R2' });
  ws.deliver({ ...commandEvent(26, 'running'), specversion: '0.3' });
  ws.deliver({ ...commandEvent(27, 'running'), sequence: -1 });
  ws.deliver('not json');
  ws.deliver('x'.repeat(300000));
  assert.deepEqual(s.delivered(), [21, 22, 24]);
  const st = s.store.getState();
  assert.equal(st.sequence, 24);
  assert.equal(st.commands.C1.state, 'succeeded', 'a late running never undoes succeeded');
  // The store keeps its own guard as well: a duplicate dispatched directly is counted and ignored.
  const before = s.store.getState();
  s.store.dispatch({ type: 'event/received', event: commandEvent(23, 'running') });
  assert.equal(s.store.getState().sequence, 24);
  assert.equal(s.store.getState().ignored.duplicate, before.ignored.duplicate + 1);
  assert.equal(s.store.getState().commands.C1.state, 'succeeded');
});

test('session transport: a lost socket polls over HTTP and reconnects with since and bounded backoff', async () => {
  const s = sessionTransport();
  s.transport.start();
  s.sockets.last.deliver(snapshotEvent(11, 10));
  s.sockets.last.deliver(commandEvent(12, 'running'));
  s.sockets.last.drop(1006);
  await flush();
  assert.equal(s.transport.realtime, false);
  assert.equal(s.transport.kind, 'polling');
  assert.equal(s.client.calls.length, 1, 'HTTP keeps state fresh while the socket is down');
  assert.equal(s.store.getState().connection.status, 'polling');
  assert.equal(s.store.getState().connection.reason, WEBSOCKET_RECONNECTING);
  assert.deepEqual(s.timers.reconnectDelays(), [1000]);

  await s.timers.fireReconnect();
  assert.deepEqual(s.sockets.last.args, [STREAM_URL + '?since=12'], 'resume from the last applied sequence');
  // Failures without a snapshot back off exponentially, capped at reconnectMaxMs.
  const delays = [];
  for (let n = 0; n < 2; n++) {
    s.sockets.last.drop(1006);
    await flush();
    delays.push(...s.timers.reconnectDelays());
    await s.timers.fireReconnect();
    assert.match(s.sockets.last.url, /\?since=12$/);
  }
  assert.deepEqual(delays, [2000, 4000]);

  // A resume snapshot with replay: replayed events apply, duplicates do not.
  const ws = s.sockets.last;
  ws.deliver(snapshotEvent(16, 14, { resume: { requested_after: 12, replay_available: true, replay_from: 13 } }));
  ws.deliver(commandEvent(12, 'running', { replayed: true }));
  ws.deliver(commandEvent(13, 'running', { replayed: true }));
  ws.deliver(commandEvent(14, 'succeeded', { replayed: true }));
  ws.deliver(commandEvent(17, 'succeeded'));
  assert.deepEqual(s.delivered(), [11, 12, 16, 13, 14, 17]);
  assert.equal(s.store.getState().sequence, 17);
  assert.equal(s.store.getState().commands.C1.state, 'succeeded');
  assert.equal(s.transport.realtime, true);
  assert.equal(s.timers.size, 0, 'polling stops once live again');

  // A snapshot resets the backoff.
  ws.drop(1006);
  await flush();
  assert.deepEqual(s.timers.reconnectDelays(), [1000]);
  await s.timers.fireReconnect();
  assert.match(s.sockets.last.url, /\?since=17$/);
});

test('session transport: reconnects are bounded; after the last attempt it keeps polling only', async () => {
  const s = sessionTransport({ maxAttempts: 3, random: () => 0 });
  s.transport.start();
  const delays = [];
  for (let n = 0; n < 2; n++) {
    s.sockets.last.drop(1006);
    await flush();
    delays.push(...s.timers.reconnectDelays());
    await s.timers.fireReconnect();
  }
  assert.deepEqual(delays, [500, 1000], 'jitter keeps each delay within [ceiling/2, ceiling]');
  s.sockets.last.drop(1006);
  await flush();
  assert.deepEqual(s.timers.reconnectDelays(), [], 'no further reconnect');
  assert.equal(s.sockets.instances.length, 3);
  assert.equal(s.statuses().at(-1), `polling:${WEBSOCKET_GAVE_UP}`);
  assert.deepEqual(s.timers.delays(), [POLL], 'state is still polled');
  for (const [random, cap] of [[() => 1, 5000], [() => 5, 5000], [() => NaN, 2500]]) {
    const capped = sessionTransport({ maxAttempts: 100, random });
    capped.transport.start();
    for (let n = 0; n < 6; n++) { capped.sockets.last.drop(1006); await flush(); if (n < 5) await capped.timers.fireReconnect(); }
    assert.deepEqual(capped.timers.reconnectDelays(), [cap], 'backoff never exceeds reconnectMaxMs');
    capped.transport.stop();
    assert.equal(capped.timers.size, 0);
  }
});

test('session transport: close 1008 is a terminal unauthorized; nothing reconnects or polls', async () => {
  for (const beforeSnapshot of [false, true]) {
    const s = sessionTransport();
    s.transport.start();
    if (!beforeSnapshot) s.sockets.last.deliver(snapshotEvent(11, 10));
    s.sockets.last.drop(1008);
    await flush();
    assert.equal(s.statuses().at(-1), `unauthorized:${SESSION_ENDED}`);
    assert.equal(s.timers.size, 0, 'no reconnect and no poll scheduled');
    assert.equal(s.client.calls.length, 0);
    assert.equal(s.sockets.instances.length, 1);
    const st = s.store.getState();
    assert.equal(st.connection.status, 'unauthorized');
    assert.equal(st.synced, false, 'state is marked stale');
    s.transport.start(); // a new explicit start is the only way back
    assert.equal(s.sockets.instances.length, 2);
  }
});

test('session transport: an HTTP 401/403 while the socket is down stops everything', async () => {
  for (const [status, code] of [[401, 'authentication_required'], [403, 'permission_denied']]) {
    const s = sessionTransport({ results: [new V2Problem({ status, code })] });
    s.transport.start();
    s.sockets.last.drop(1006); // a refused handshake looks like this to a browser
    await flush();
    assert.equal(s.statuses().at(-1), `unauthorized:${code}`);
    assert.equal(s.timers.size, 0, 'the pending reconnect was cancelled');
    assert.equal(s.sockets.instances.length, 1);
    assert.equal(s.store.getState().connection.status, 'unauthorized');
  }
});

test('session transport: polling fallback when WebSocket is unsupported, cross-origin or not session mode', async () => {
  const sockets = fakeSockets();
  const cases = [
    [{ auth: 'session', origin: ORIGIN, pageOrigin: ORIGIN, WebSocketImpl: null }, WEBSOCKET_UNSUPPORTED],
    [{ auth: 'session', origin: ORIGIN, pageOrigin: 'http://page.test', WebSocketImpl: sockets.FakeWebSocket }, WEBSOCKET_CROSS_ORIGIN],
    [{ auth: 'session', origin: 'https://gateway.test', pageOrigin: ORIGIN, WebSocketImpl: sockets.FakeWebSocket }, WEBSOCKET_CROSS_ORIGIN],
    [{ auth: 'session', origin: 'ws://gateway.test', pageOrigin: ORIGIN, WebSocketImpl: sockets.FakeWebSocket }, WEBSOCKET_CROSS_ORIGIN],
    [{ auth: 'bearer', origin: ORIGIN, pageOrigin: ORIGIN, WebSocketImpl: sockets.FakeWebSocket }, BROWSER_WEBSOCKET_UNAVAILABLE]
  ];
  for (const [options, reason] of cases) {
    assert.deepEqual(browserEventStreamSupport(options), { available: false, reason });
    const c = clock();
    const client = fakeClient([]);
    const transport = selectEventTransport({ client, robotId: R, ...options, setTimer: c.setTimer, clearTimer: c.clearTimer });
    assert.equal(transport.kind, 'polling', reason);
    transport.start();
    await flush();
    assert.equal(client.calls.length, 1);
    transport.stop();
  }
  assert.deepEqual(browserEventStreamSupport({ auth: 'session', origin: ORIGIN, pageOrigin: ORIGIN + '/page?x=1', WebSocketImpl: sockets.FakeWebSocket }), { available: true, reason: null });
  assert.equal(sockets.instances.length, 0, 'no WebSocket opened in any fallback case');
});

test('session transport: no credential, query or subprotocol can enter the stream URL', () => {
  assert.equal(eventStreamUrl('https://gateway.test', R), 'wss://gateway.test/api/v2/robots/R1/events');
  assert.equal(eventStreamUrl('http://user:secret@gateway.test/path?token=abc#frag', R, 0), STREAM_URL + '?since=0', 'userinfo, path, query and hash are dropped');
  for (const since of [-1, 1.5, '3', Number.MAX_SAFE_INTEGER + 1, NaN]) assert.throws(() => eventStreamUrl(ORIGIN, R, since), TypeError);
  for (const id of ['R1?token=x', 'R1/../x', 'R 1', '', 'a'.repeat(129)]) assert.throws(() => eventStreamUrl(ORIGIN, id), TypeError);
  for (const origin of ['ws://gateway.test', 'javascript:alert(1)', 'not a url', undefined]) assert.throws(() => eventStreamUrl(origin, R), TypeError);
  assert.throws(() => createSessionEventTransport({ client: fakeClient([]), robotId: R, origin: ORIGIN, WebSocketImpl: null }), TypeError);
});

test('session transport: every socket it opens carries only the plain stream URL', async () => {
  const s = sessionTransport({ maxAttempts: 10 });
  s.transport.start();
  s.sockets.last.deliver(snapshotEvent(5, 4));
  for (let n = 0; n < 3; n++) { s.sockets.last.drop(1006); await flush(); await s.timers.fireReconnect(); }
  s.sockets.last.deliver(snapshotEvent(9, 8));
  s.sockets.last.drop(1008);
  await flush();
  assert.equal(s.sockets.instances.length, 4);
  for (const ws of s.sockets.instances) {
    assert.equal(ws.args.length, 1, 'never a protocols argument');
    assert.match(ws.url, /^ws:\/\/gateway\.test\/api\/v2\/robots\/R1\/events(\?since=\d+)?$/);
    assert.deepEqual(ws.sent, []);
  }
  for (const m of s.messages) assert.doesNotMatch(JSON.stringify(m), /token|csrf|cookie|secret|authorization/i);
});
