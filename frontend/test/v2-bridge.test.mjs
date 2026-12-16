// Phase 2 steps 4-6: V1/V2 bridge, feature flag, safe reads and the global V2 Stop.
// Uses the real V2 HTTP client with a recording fake fetch and manual timers.
// No request leaves the test process.
import test from 'node:test';
import assert from 'node:assert/strict';
import { inspect } from 'node:util';
import { readFileSync, readdirSync } from 'node:fs';
import { createV2Host, v2Host, V2_FLAG_DEFAULT } from '../public/v2/host.mjs';
import { createV2Bridge, v1RobotFromV2, v1RecoveryFromV2 } from '../public/v2/bridge.mjs';
import { createGlobalStop, v2StopEligibility } from '../public/controls/global-stop.mjs';
import { apiStatusView } from '../public/components/v2-status.mjs';

const TOKEN = 'phase-two-bridge-token-at-least-32-chars';
const ORIGIN = 'http://gateway.test';
const CMD = '0f8fad5b-d9cb-469f-a165-70867728950e';
const V1_ROBOTS = [{ id: 'R1', model: 'TonyPi', version: '1.0', ip: '10.0.0.5', ips: ['10.0.0.5'], online: true, status: 'online' }];
const tick = () => new Promise(resolve => setImmediate(resolve));
const settle = async () => { for (let i = 0; i < 20; i++) await tick(); };

function json(status, body, headers = {}) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
}
const command = (state, extra = {}) => ({ id: CMD, robot_id: 'R1', kind: 'stop', state, created_at: '2026-11-12T00:00:00Z', updated_at: '2026-11-12T00:00:01Z', ...extra });

// Route table: key "METHOD /path" -> function returning a Response (or throwing).
function gateway(routes = {}) {
  const calls = [];
  const fetch = async (url, init) => {
    const path = new URL(url).pathname;
    calls.push({ method: init.method, path, init });
    const handler = routes[`${init.method} ${path}`];
    if (!handler) return json(404, { code: 'not_found', title: 'Not found' });
    return handler(init, calls);
  };
  return { calls, fetch, count: (method, path) => calls.filter(c => c.method === method && (!path || c.path === path)).length };
}
const defaultRoutes = () => ({
  'GET /api/v2/robots': () => json(200, { data: [{ id: 'R1', status: 'online', ip: '10.0.0.5', model: 'TonyPi', version: '2.0', last_seen: '2026-11-12T00:00:00Z' }, { id: 'R2', status: 'offline', model: 'TonyPi', version: '2.0' }] }),
  'GET /api/v2/robots/R1/state': () => json(200, { data: { robot: { id: 'R1', status: 'online', model: 'TonyPi' }, observed_at: '2026-11-12T00:00:00Z', source: 'v1_compatibility', mode: { loaded_mode_id: null, running: null, phase: 'unknown', reason: 'not authoritative' } } }),
  'GET /api/v2/robots/R1/capabilities': () => json(200, { data: { api_version: '2.0-compat-v1', modes: [] } }),
  'POST /api/v2/robots/R1/stop': () => json(202, { data: command('accepted') }, { Location: `/api/v2/robots/R1/commands/${CMD}` }),
  [`GET /api/v2/robots/R1/commands/${CMD}`]: () => json(200, { data: command('succeeded', { outcome: 'executed' }) })
});

test('recovery V2 mapping preserves the detailed Pi phase and normalizes decisions', () => {
  assert.deepEqual(v1RecoveryFromV2({ enabled: true, phase: 'standing', source_phase: 'standing_up', recovery_id: '0123456789abcdef0123456789abcdef',
    attempt: 1, max_attempts: 3, recovering: true, awaiting_approval: false, controls_held: true,
    requires_fresh_input: true, resume_requires_fresh_target: false, supported_modes: [1, 2], last_error: null,
    last_decision: { recovery_id: '0123456789abcdef0123456789abcdef', decision: 'approve' } }), {
    enabled: true, phase: 'standing_up', recovery_id: '0123456789abcdef0123456789abcdef', attempt: 1, max_attempts: 3,
    recovering: true, awaiting_approval: false, controls_held: true, requires_fresh_input: true,
    resume_requires_fresh_target: false, supported_modes: [1, 2], last_error: null,
    last_decision: { recovery_id: '0123456789abcdef0123456789abcdef', decision: 'approved' }
  });
});

test('recovery uses V2 reads and a single successful decision POST', async () => {
  const id = '0123456789abcdef0123456789abcdef';
  const status = { enabled: true, phase: 'awaiting_approval', source_phase: 'awaiting_approval', recovery_id: id,
    attempt: 1, max_attempts: 3, recovering: false, awaiting_approval: true, controls_held: true,
    requires_fresh_input: true, resume_requires_fresh_target: false, supported_modes: [1] };
  const routes = { ...defaultRoutes(),
    'GET /api/v2/robots/R1/recovery': () => json(200, { data: status }),
    [`POST /api/v2/robots/R1/recovery/${id}/decisions`]: () => json(202, { data: command('succeeded', { kind: 'recovery_decision', outcome: 'executed', result: { ...status, phase: 'resuming', source_phase: 'resuming', awaiting_approval: false, controls_held: false, last_decision: { recovery_id: id, decision: 'approve' } } }) }, { Location: `/api/v2/robots/R1/commands/${CMD}` })
  };
  const t = setup({ routes });
  let v1Reads = 0, v1Writes = 0;
  assert.equal((await t.bridge.readRecovery({ robotId: 'R1', v1Read: async () => { v1Reads++; } })).phase, 'awaiting_approval');
  const decided = await t.bridge.decideRecovery({ robotId: 'R1', recoveryId: id, decision: 'approve', v1Decide: async () => { v1Writes++; } });
  assert.equal(decided.last_decision.decision, 'approved');
  assert.equal(t.net.count('POST', `/api/v2/robots/R1/recovery/${id}/decisions`), 1);
  assert.equal(v1Reads, 0); assert.equal(v1Writes, 0);
});

test('recovery read may fall back, but an uncertain decision never sends V1', async () => {
  const id = '0123456789abcdef0123456789abcdef';
  const routes = { ...defaultRoutes(),
    'GET /api/v2/robots/R1/recovery': () => { throw new Error('offline'); },
    [`POST /api/v2/robots/R1/recovery/${id}/decisions`]: () => { throw new Error('lost'); }
  };
  const t = setup({ routes });
  let reads = 0, writes = 0;
  const fallback = await t.bridge.readRecovery({ robotId: 'R1', v1Read: async () => { reads++; return { enabled: true, phase: 'monitoring' }; } });
  assert.equal(fallback.phase, 'monitoring'); assert.equal(reads, 1);
  await assert.rejects(() => t.bridge.decideRecovery({ robotId: 'R1', recoveryId: id, decision: 'approve', v1Decide: async () => { writes++; } }), /could not be reached|not confirm|failed/i);
  assert.equal(t.net.count('POST', `/api/v2/robots/R1/recovery/${id}/decisions`), 1);
  assert.equal(writes, 0);
});

function manualTimers() {
  let next = 0;
  const pending = new Map();
  return {
    setTimer: (fn, ms) => { pending.set(++next, { fn, ms }); return next; },
    clearTimer: id => { pending.delete(id); },
    get size() { return pending.size; },
    // Fire every timer currently scheduled (new ones wait for the next call).
    async fire() {
      const due = [...pending.entries()];
      for (const [id, { fn }] of due) { pending.delete(id); fn(); }
      await settle();
    }
  };
}

function setup({ flag = 'v2', provider = () => TOKEN, routes = defaultRoutes(), clock = { t: 0 }, ...extra } = {}) {
  const host = createV2Host();
  if (flag !== 'v1' || provider) host.configure({ flag, credentialProvider: provider });
  const net = gateway(routes);
  const timers = manualTimers();
  const v1 = { lists: 0, stops: [] };
  const changes = [];
  let keys = 0;
  const bridge = createV2Bridge({
    host,
    v1ListRobots: async () => { v1.lists++; return V1_ROBOTS; },
    fetch: net.fetch, origin: ORIGIN,
    randomUUID: () => `00000000-0000-4000-8000-${String(++keys).padStart(12, '0')}`,
    setTimer: timers.setTimer, clearTimer: timers.clearTimer, now: () => clock.t,
    commandPollMs: 1000, commandPollBudgetMs: 10000,
    onChange: status => changes.push(status),
    ...extra
  });
  const globalStop = createGlobalStop({ v2: bridge, v1Stop: async args => { v1.stops.push(args); } });
  return { host, net, timers, v1, changes, bridge, globalStop, clock };
}
const page = (extra = {}) => ({ demo: false, page: 'overview', robot: { id: 'R1', status: 'online' }, poseDesigner: { running: null }, ...extra });
const phases = changes => changes.map(s => s.stop?.phase).filter(Boolean).filter((p, i, all) => p !== all[i - 1]);
function leaks(value) {
  return [String(value), JSON.stringify(value), inspect(value, { depth: 10, showHidden: true })].some(text => text.includes(TOKEN));
}

// ---------- Default V1 / dark flag ----------

test('the page default is V1: the singleton host starts on V1 with no provider', () => {
  assert.equal(V2_FLAG_DEFAULT, 'v1');
  assert.equal(v2Host.get().flag, 'v1');
  assert.equal(v2Host.get().hasCredentialProvider, false);
});

test('flag off is dark: V1 reads and Stop, no V2 request, no timer, nothing shown', async () => {
  const t = setup({ flag: 'v1', provider: null });
  const read = await t.bridge.listRobots();
  assert.deepEqual(read, { robots: V1_ROBOTS, source: 'v1' });
  t.bridge.selectRobot('R1');
  const stopped = await t.globalStop({ state: page(), v1Args: 'token-1' });
  assert.deepEqual(stopped, { route: 'v1', reason: 'flag_off' });
  assert.deepEqual(t.v1.stops, ['token-1'], 'the V1 Stop receives exactly what it did before');
  assert.equal(t.net.calls.length, 0, 'no V2 request at all');
  assert.equal(t.timers.size, 0, 'no polling scheduled');
  const status = t.bridge.status();
  assert.equal(status.visible, false);
  assert.deepEqual(apiStatusView(status), { hidden: true, text: '', tone: '' });
});

test('even a provider does nothing while the flag is V1', async () => {
  let asked = 0;
  const t = setup({ flag: 'v1', provider: () => { asked++; return TOKEN; } });
  await t.bridge.listRobots();
  t.bridge.selectRobot('R1');
  await t.globalStop({ state: page() });
  assert.equal(t.net.calls.length, 0);
  assert.equal(asked, 0, 'the credential is not even requested');
  assert.equal(t.v1.stops.length, 1);
});

test('unknown flag values fall back to V1, never to V2', () => {
  const host = createV2Host();
  host.configure({ flag: 'V2', credentialProvider: () => TOKEN });
  assert.equal(host.get().flag, 'v1');
  assert.throws(() => host.configure({ flag: 'v2', credentialProvider: TOKEN }), TypeError, 'a raw token is not accepted, only a provider function');
});

// ---------- Flag on, V2 unavailable ----------

test('flag on without a credential provider: clear fallback, V1 reads and Stop keep working', async () => {
  const t = setup({ flag: 'v2', provider: null });
  assert.deepEqual((await t.bridge.listRobots()).source, 'v1');
  const stopped = await t.globalStop({ state: page(), v1Args: null });
  assert.equal(stopped.route, 'v1');
  assert.equal(stopped.reason, 'credential_unavailable');
  assert.equal(t.v1.stops.length, 1);
  assert.equal(t.net.calls.length, 0);
  const status = t.bridge.status();
  assert.equal(status.mode, 'v1_fallback');
  const view = apiStatusView(status);
  assert.equal(view.hidden, false);
  assert.match(view.text, /no secure V2 credential/);
  assert.match(view.text, /Using V1 for the robot list and Stop/);
});

test('flag on but the client cannot be built: fallback, not a broken page', async () => {
  const t = setup({ createClient: () => { throw new TypeError('fetch is not available'); } });
  assert.equal((await t.bridge.listRobots()).source, 'v1');
  assert.equal((await t.globalStop({ state: page() })).route, 'v1');
  assert.equal(t.bridge.status().reason, 'client_unavailable');
});

test('the browser event stream is reported unavailable; V2 runs in polled mode', () => {
  const t = setup();
  const status = t.bridge.status();
  assert.equal(status.mode, 'v2');
  assert.equal(status.realtime, false);
  assert.equal(status.eventStream.available, false);
  assert.match(apiStatusView(status).text, /No live events; status is polled/);
});

// ---------- Safe reads ----------

test('robot list and presence use V2 when a host injects a provider, mapped to the V1 shape', async () => {
  const t = setup();
  const read = await t.bridge.listRobots();
  assert.equal(read.source, 'v2');
  assert.equal(t.v1.lists, 0);
  assert.deepEqual(read.robots[0], { id: 'R1', model: 'TonyPi', version: '2.0', ip: '10.0.0.5', ips: ['10.0.0.5'], online: true, status: 'online', conflictIds: [], lastSeen: '2026-11-12T00:00:00Z', apiHealth: null });
  assert.equal(read.robots[1].status, 'stale', 'V2 offline keeps the V1 wording');
  assert.equal(read.robots[1].online, false);
  const [call] = t.net.calls;
  assert.equal(call.init.headers.Authorization, 'Bearer ' + TOKEN, 'credential only in the header');
  assert.ok(!call.path.includes(TOKEN));
});

test('v1RobotFromV2 drops invalid entries and unknown fields', () => {
  assert.equal(v1RobotFromV2({ id: 'bad id', status: 'online' }), null);
  assert.equal(v1RobotFromV2(null), null);
  const robot = v1RobotFromV2({ id: 'R9', status: 'conflict', ip: '10.0.0.9', token: TOKEN, extra: 1 });
  assert.equal(robot.ip, null);
  assert.equal(robot.status, 'conflict');
  assert.ok(!('token' in robot) && !('extra' in robot));
});

test('a failed V2 read falls back to V1 for that read only', async () => {
  let fail = true;
  const routes = { ...defaultRoutes(), 'GET /api/v2/robots': () => { if (fail) throw new TypeError('offline'); return defaultRoutes()['GET /api/v2/robots'](); } };
  const t = setup({ routes });
  const first = await t.bridge.listRobots();
  assert.deepEqual([first.source, first.fallback], ['v1', 'network_error']);
  assert.equal(t.v1.lists, 1);
  assert.match(apiStatusView(t.bridge.status()).text, /Last robot list read used V1 \(network_error\)/);
  fail = false;
  assert.equal((await t.bridge.listRobots()).source, 'v2', 'the next read tries V2 again');
  assert.equal(t.bridge.status().reads.fallback, null);
});

test('401 on a read switches to V1 until the host configuration changes', async () => {
  const routes = { ...defaultRoutes(), 'GET /api/v2/robots': () => json(401, { code: 'authentication_required', title: 'no' }) };
  const t = setup({ routes });
  assert.equal((await t.bridge.listRobots()).source, 'v1');
  assert.equal(t.bridge.status().reason, 'unauthorized');
  const before = t.net.calls.length;
  assert.equal((await t.bridge.listRobots()).source, 'v1');
  assert.equal((await t.globalStop({ state: page() })).route, 'v1', 'Stop also uses V1 now');
  assert.equal(t.net.calls.length, before, 'a refused credential is not used again');
  t.host.configure({ flag: 'v2', credentialProvider: () => TOKEN });
  assert.equal(t.bridge.status().mode, 'v2');
});

test('selecting a robot polls GET /state and reads capabilities once; mode stays unknown', async () => {
  const t = setup();
  t.bridge.selectRobot('R1');
  await settle();
  assert.equal(t.net.count('GET', '/api/v2/robots/R1/state'), 1);
  assert.equal(t.net.count('GET', '/api/v2/robots/R1/capabilities'), 1);
  assert.equal(t.bridge.status().connection, 'polling');
  assert.equal(t.bridge.status().apiVersion, '2.0-compat-v1');
  await t.timers.fire();
  assert.equal(t.net.count('GET', '/api/v2/robots/R1/state'), 2);
  assert.equal(t.net.count('GET', '/api/v2/robots/R1/capabilities'), 1);
  t.bridge.selectRobot(null);
  assert.equal(t.timers.size, 0, 'polling stops when nothing is selected');
});

test('401 while polling state turns V2 off for the page', async () => {
  const routes = { ...defaultRoutes(), 'GET /api/v2/robots/R1/state': () => json(403, { code: 'forbidden', title: 'no' }) };
  const t = setup({ routes });
  t.bridge.selectRobot('R1');
  await settle();
  assert.equal(t.bridge.status().mode, 'v1_fallback');
  assert.equal(t.timers.size, 0);
});

// ---------- V2 Stop ----------

test('V2 Stop: hold, one idempotency key, accepted -> running -> succeeded by GET polling', async () => {
  let polls = 0;
  const routes = { ...defaultRoutes(), [`GET /api/v2/robots/R1/commands/${CMD}`]: () => json(200, { data: ++polls === 1 ? command('running') : command('succeeded', { outcome: 'executed' }) }) };
  const t = setup({ routes });
  let after = 0;
  const globalStop = createGlobalStop({ v2: t.bridge, v1Stop: async () => { t.v1.stops.push('v1'); }, afterV2Stop: () => { after++; } });
  const result = await globalStop({ state: page(), v1Args: 'manual-token' });
  assert.deepEqual(result, { route: 'v2', phase: 'accepted', commandId: CMD });
  assert.equal(after, 1, 'local mode ownership/heartbeat are cleared like the V1 Stop');
  const [post] = t.net.calls.filter(c => c.method === 'POST');
  assert.equal(post.path, '/api/v2/robots/R1/stop');
  assert.deepEqual(JSON.parse(post.init.body), { finish_behavior: 'hold' });
  assert.equal(post.init.headers['Idempotency-Key'], '00000000-0000-4000-8000-000000000001');
  assert.match(apiStatusView(t.bridge.status()).text, /accepted, waiting/);
  await t.timers.fire();
  assert.equal(t.bridge.status().stop.phase, 'running');
  assert.match(apiStatusView(t.bridge.status()).text, /running/);
  await t.timers.fire();
  assert.equal(t.bridge.status().stop.phase, 'succeeded');
  assert.equal(t.bridge.status().stop.outcome, 'executed');
  assert.match(apiStatusView(t.bridge.status()).text, /succeeded/);
  assert.deepEqual(phases(t.changes), ['sending', 'accepted', 'running', 'succeeded']);
  assert.equal(t.timers.size, 0, 'polling ends at a terminal state');
  assert.equal(t.net.count('POST'), 1);
  assert.equal(t.v1.stops.length, 0, 'no V1 Stop');
});

test('each user action uses a new idempotency key', async () => {
  const t = setup();
  await t.globalStop({ state: page() });
  await t.globalStop({ state: page() });
  const keys = t.net.calls.filter(c => c.method === 'POST').map(c => c.init.headers['Idempotency-Key']);
  assert.equal(keys.length, 2);
  assert.notEqual(keys[0], keys[1]);
});

test('a confirmed command failure is shown as failed and nothing else is sent', async () => {
  const routes = { ...defaultRoutes(), [`GET /api/v2/robots/R1/commands/${CMD}`]: () => json(200, { data: command('failed', { outcome: 'not_executed', problem: { code: 'robot_unavailable', title: 'The robot did not answer.' } }) }) };
  const t = setup({ routes });
  await t.globalStop({ state: page() });
  await t.timers.fire();
  const stop = t.bridge.status().stop;
  assert.deepEqual([stop.phase, stop.outcome, stop.reason], ['failed', 'not_executed', 'robot_unavailable']);
  const view = apiStatusView(t.bridge.status());
  assert.match(view.text, /failed/); assert.equal(view.tone, 'error');
  await t.timers.fire();
  assert.equal(t.net.count('POST'), 1);
  assert.equal(t.v1.stops.length, 0);
});

test('outcome_unknown reported by the gateway is final and never retried', async () => {
  const routes = { ...defaultRoutes(), [`GET /api/v2/robots/R1/commands/${CMD}`]: () => json(200, { data: command('outcome_unknown', { outcome: 'unknown' }) }) };
  const t = setup({ routes });
  await t.globalStop({ state: page() });
  await t.timers.fire(); await t.timers.fire();
  assert.equal(t.bridge.status().stop.phase, 'outcome_unknown');
  assert.match(apiStatusView(t.bridge.status()).text, /outcome unknown. Check the robot; it was not sent again/);
  assert.equal(t.net.count('POST'), 1);
  assert.equal(t.v1.stops.length, 0);
});

for (const [name, respond] of [
  ['a lost response (network error)', () => { throw new TypeError('connection reset'); }],
  ['a 502 from the gateway', () => json(502, { code: 'bad_gateway', title: 'Upstream failed', outcome: 'unknown' })],
  ['an unreadable 202', () => new Response('not json', { status: 202 })]
]) {
  test(`uncertain Stop after ${name}: outcome_unknown, not reissued, no V1 second Stop`, async () => {
    const t = setup({ routes: { ...defaultRoutes(), 'POST /api/v2/robots/R1/stop': respond } });
    await assert.rejects(t.globalStop({ state: page(), v1Args: 'manual-token' }), error => {
      assert.equal(error.code, 'V2_STOP_OUTCOME_UNKNOWN');
      assert.equal(error.details.outcomeUnknown, true);
      assert.match(error.message, /may have reached the robot/);
      return true;
    });
    assert.equal(t.bridge.status().stop.phase, 'outcome_unknown');
    for (let i = 0; i < 3; i++) await t.timers.fire();
    assert.equal(t.timers.size, 0, 'nothing scheduled to resend it');
    assert.equal(t.net.count('POST'), 1, 'sent exactly once');
    assert.equal(t.v1.stops.length, 0, 'no silent V1 Stop');
  });
}

test('a certain V2 refusal (409) is failed, not retried, and does not fall back to V1', async () => {
  const t = setup({ routes: { ...defaultRoutes(), 'POST /api/v2/robots/R1/stop': () => json(409, { code: 'identity_conflict', title: 'Conflict', outcome: 'not_executed' }) } });
  await assert.rejects(t.globalStop({ state: page() }), /did not execute the Stop \(identity_conflict\)\. Press Stop again/);
  assert.deepEqual([t.bridge.status().stop.phase, t.bridge.status().stop.outcome], ['failed', 'not_executed']);
  assert.equal(t.net.count('POST'), 1);
  assert.equal(t.v1.stops.length, 0);
});

test('an accepted Stop that cannot be confirmed in time becomes outcome_unknown without resending', async () => {
  const clock = { t: 0 };
  const routes = { ...defaultRoutes(), [`GET /api/v2/robots/R1/commands/${CMD}`]: () => json(200, { data: command('running') }) };
  const t = setup({ routes, clock });
  await t.globalStop({ state: page() });
  for (let i = 0; i < 3; i++) { clock.t += 1000; await t.timers.fire(); }
  assert.equal(t.bridge.status().stop.phase, 'running');
  clock.t = 20000; await t.timers.fire();
  const stop = t.bridge.status().stop;
  assert.deepEqual([stop.phase, stop.reason], ['outcome_unknown', 'reconcile_timeout']);
  assert.equal(t.timers.size, 0);
  assert.equal(t.net.count('POST'), 1);
  assert.equal(t.v1.stops.length, 0);
});

test('status reads during reconciliation may be retried; the Stop itself is not', async () => {
  let polls = 0;
  const routes = { ...defaultRoutes(), [`GET /api/v2/robots/R1/commands/${CMD}`]: () => { if (++polls < 3) throw new TypeError('blip'); return json(200, { data: command('succeeded', { outcome: 'executed' }) }); } };
  const t = setup({ routes });
  await t.globalStop({ state: page() });
  for (let i = 0; i < 3; i++) await t.timers.fire();
  assert.equal(t.bridge.status().stop.phase, 'succeeded');
  assert.equal(polls, 3);
  assert.equal(t.net.count('POST'), 1);
});

test('a command that vanished (404) is outcome_unknown, not resent', async () => {
  const routes = { ...defaultRoutes() };
  delete routes[`GET /api/v2/robots/R1/commands/${CMD}`];
  const t = setup({ routes });
  await t.globalStop({ state: page() });
  await t.timers.fire();
  assert.deepEqual([t.bridge.status().stop.phase, t.bridge.status().stop.reason], ['outcome_unknown', 'command_not_found']);
  assert.equal(t.net.count('POST'), 1);
});

test('a provider that yields no credential at Stop time: nothing is sent to V2, the V1 Stop is the only Stop', async () => {
  let value = TOKEN;
  const t = setup({ provider: () => value });
  value = null;
  const result = await t.globalStop({ state: page(), v1Args: 'manual-token' });
  assert.deepEqual(result, { route: 'v1', reason: 'credential_unavailable' });
  assert.equal(t.net.calls.length, 0);
  assert.deepEqual(t.v1.stops, ['manual-token']);
  assert.equal(t.bridge.status().stop, null);
});

test('Stop eligibility: control page, Pose Designer preview, demo and no robot keep V1', async () => {
  assert.deepEqual(v2StopEligibility(page()), { eligible: true, ineligibleReason: null });
  for (const [state, reason] of [
    [page({ page: 'control' }), 'control_stop_task'],
    [page({ poseDesigner: { running: { kind: 'preview' } } }), 'pose_designer_running'],
    [page({ demo: true }), 'demo'],
    [page({ robot: null }), 'no_robot']
  ]) {
    const t = setup();
    assert.equal(v2StopEligibility(state).ineligibleReason, reason);
    assert.deepEqual(await t.globalStop({ state }), { route: 'v1', reason });
    assert.equal(t.net.count('POST'), 0);
    assert.equal(t.v1.stops.length, 1);
  }
});

test('a robot ID V2 cannot address keeps the V1 Stop', async () => {
  const t = setup();
  const result = await t.globalStop({ state: page({ robot: { id: 'robot:with:colons' } }) });
  assert.deepEqual(result, { route: 'v1', reason: 'robot_id_not_addressable' });
  assert.equal(t.net.calls.length, 0);
});

test('instant fallback: resetting the host mid-reconciliation stops V2 polling and hides V2', async () => {
  const routes = { ...defaultRoutes(), [`GET /api/v2/robots/R1/commands/${CMD}`]: () => json(200, { data: command('running') }) };
  const t = setup({ routes });
  t.bridge.selectRobot('R1');
  await t.globalStop({ state: page() });
  await tick();
  t.host.reset();
  assert.equal(t.bridge.status().visible, false);
  assert.equal(t.bridge.status().stop, null);
  const before = t.net.calls.length;
  for (let i = 0; i < 3; i++) await t.timers.fire();
  assert.equal(t.net.calls.length, before, 'no V2 request after the reset');
  assert.equal((await t.globalStop({ state: page() })).route, 'v1');
  assert.equal((await t.bridge.listRobots()).source, 'v1');
});

test('dispose ends polling and routes later Stops to V1', async () => {
  const t = setup();
  t.bridge.selectRobot('R1');
  t.bridge.dispose();
  assert.equal(t.timers.size, 0);
  assert.deepEqual(await t.globalStop({ state: page() }), { route: 'v1', reason: 'disposed' });
});

// ---------- Credential exposure ----------

test('the credential never appears in status, status text, errors, host config or globals', async () => {
  const globalsBefore = Object.keys(globalThis).sort();
  const t = setup({ routes: { ...defaultRoutes(), 'POST /api/v2/robots/R1/stop': () => { throw new TypeError(`failed with ${TOKEN}`); } } });
  await t.bridge.listRobots();
  t.bridge.selectRobot('R1');
  await tick();
  let thrown;
  try { await t.globalStop({ state: page() }); } catch (error) { thrown = error; }
  assert.ok(thrown);
  for (const value of [t.bridge.status(), apiStatusView(t.bridge.status()), thrown, thrown.details, t.host.get(), ...t.changes]) {
    assert.ok(!leaks(value), 'credential leaked');
  }
  assert.deepEqual(JSON.parse(JSON.stringify(t.host.get())), { flag: 'v2', auth: 'bearer', hasCredentialProvider: true });
  assert.deepEqual(Object.keys(globalThis).sort(), globalsBefore, 'no global variable added');
  for (const call of t.net.calls) {
    assert.ok(!call.path.includes(TOKEN) && !String(call.init.body ?? '').includes(TOKEN));
    assert.equal(call.init.credentials, 'omit');
  }
});

// ---------- Non-Stop operations stay V1 ----------

test('the bridge only ever sends the allowed V2 reads and POST /stop', async () => {
  const t = setup();
  await t.bridge.listRobots();
  t.bridge.selectRobot('R1');
  await t.globalStop({ state: page() });
  for (let i = 0; i < 3; i++) await t.timers.fire();
  const allowed = [/^GET \/api\/v2\/robots$/, /^GET \/api\/v2\/robots\/R1\/(state|capabilities)$/, /^GET \/api\/v2\/robots\/R1\/commands\/[0-9a-f-]{36}$/, /^POST \/api\/v2\/robots\/R1\/stop$/];
  for (const call of t.net.calls) assert.ok(allowed.some(re => re.test(`${call.method} ${call.path}`)), `unexpected ${call.method} ${call.path}`);
  for (const call of t.net.calls.filter(c => c.method === 'POST')) assert.deepEqual(JSON.parse(call.init.body), { finish_behavior: 'hold' }, 'never stand_slow');
  assert.deepEqual(Object.keys(t.bridge).sort(), ['changeServoId', 'decideRecovery', 'dispose', 'listRobots', 'listUserActions', 'readBoard', 'readCameraConfig', 'readModeSession', 'readRecovery', 'readServoStatus', 'saveBoard', 'saveCameraConfig', 'saveUserAction', 'selectRobot', 'selectedRobot', 'servoWorkspace', 'startModeSession', 'status', 'stop', 'stopModeSession']);
});

test('the new V2 modules never use storage, cookies, console, globals or a WebSocket', () => {
  for (const name of ['v2/host.mjs', 'v2/bridge.mjs', 'controls/global-stop.mjs', 'components/v2-status.mjs']) {
    const source = readFileSync(new URL('../public/' + name, import.meta.url), 'utf8').replace(/^\s*\/\/.*$/gm, '');
    for (const banned of [/localStorage/, /sessionStorage/, /indexedDB/, /document\.cookie/, /console\./, /new\s+WebSocket/, /EventSource/, /[?&](access_)?token=/, /\bwindow\./, /globalThis\.(?!crypto\.randomUUID)/, /innerHTML/]) {
      assert.doesNotMatch(source, banned, `${name} must not contain ${banned}`);
    }
  }
});

test('only app.js and the bridge use V2; every other control, page and component stays V1', () => {
  const root = new URL('../public/', import.meta.url);
  const files = [];
  for (const dir of ['', 'controls/', 'pages/', 'components/']) {
    for (const name of readdirSync(new URL(dir, root))) if (/\.(m?js)$/.test(name)) files.push(dir + name);
  }
  const users = files.filter(file => /v2\/|createV2|\/api\/v2/.test(readFileSync(new URL(file, root), 'utf8')));
  // pages/status.mjs only mentions V2 because it renders the presentation-only
  // apiSessionPanel (Servo Workspace sign-in); it must never reach V2 itself.
  assert.deepEqual(users.sort(), ['app.js', 'pages/status.mjs']);
  const statusPage = readFileSync(new URL('pages/status.mjs', root), 'utf8');
  const statusImports = [...statusPage.matchAll(/^\s*import\b[^;]*?from\s+['"]([^'"]+)['"]/gm)].map(m => m[1]);
  assert.ok(statusImports.includes('../components/api-session.mjs'), 'Status imports the session panel component');
  for (const spec of statusImports) assert.ok(!/(^|\/)v2\//.test(spec), `pages/status.mjs must not import V2 module ${spec}`);
  const statusCode = statusPage.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  assert.ok(!/\/api\/v2|createV2|\bimport\s*\(/.test(statusCode), 'pages/status.mjs builds no V2 URL, creates no V2 client and loads nothing dynamically');
  assert.ok(!/\bfetch\s*\(|XMLHttpRequest|\bv2\.\w+\s*\(/.test(statusCode), 'pages/status.mjs calls no V2 API directly');
  const app =readFileSync(new URL('app.js', root), 'utf8');
  const uses = [...new Set([...app.matchAll(/\bv2\.(\w+)/g)].map(m => m[1]))].sort();
  assert.deepEqual(uses, ['changeServoId', 'decideRecovery', 'dispose', 'listRobots', 'listUserActions', 'readBoard', 'readCameraConfig', 'readModeSession', 'readRecovery', 'readServoStatus', 'saveBoard', 'saveCameraConfig', 'saveUserAction', 'selectRobot', 'selectedRobot', 'servoWorkspace', 'startModeSession', 'status', 'stopModeSession'], 'Stop reaches V2 only through controls/global-stop.mjs');
  assert.equal([...app.matchAll(/\bv2\.readServoStatus\(/g)].length, 1, 'only Status -> Positions reads servos through V2');
  assert.equal([...app.matchAll(/\bv2\.servoWorkspace\(/g)].length, 1, 'Servo Workspace writes reach V2 only through its single app.js send hook');
  assert.ok(!app.includes('/api/v2'), 'app.js builds no V2 URL itself');
  assert.ok(!/localStorage[^\n]*(v2|credential|token)/i.test(app) && !/sessionStorage|document\.cookie/.test(app), 'nothing V2 is stored');
  const host = readFileSync(new URL('v2/host.mjs', root), 'utf8');
  assert.ok(!/(localStorage|sessionStorage|document\.cookie|location\.|globalThis\.|window\.)\w*/.test(host.replace(/^\s*\/\/.*$/gm, '')), 'the host module reads no URL, storage or global');
});

test('the V2 sidebar status text is plain ASCII in every Stop phase and fallback', () => {
  const phases = ['sending', 'accepted', 'running', 'succeeded', 'failed', 'rejected', 'cancelled', 'outcome_unknown'];
  const views = [
    ...phases.map(phase => apiStatusView({ visible: true, mode: 'v2', connection: 'error', reads: { fallback: 'timeout' }, stop: { phase } })),
    ...['credential_unavailable', 'unauthorized', 'client_unavailable', 'other'].map(reason => apiStatusView({ visible: true, mode: 'v1', reason }))
  ];
  for (const view of views) assert.match(view.text, /^[\x20-\x7e]+$/, view.text);
});
