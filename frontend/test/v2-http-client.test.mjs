import test from 'node:test';
import assert from 'node:assert/strict';
import { inspect } from 'node:util';
import { createRequire } from 'node:module';
import { createV2Client, createCredentialHolder, V2Problem } from '../public/v2/http-client.mjs';

const require = createRequire(import.meta.url);
const TOKEN = 'phase-two-client-token-32-characters-min';
const ORIGIN = 'http://gateway.test';
const COMMAND_ID = '0f8fad5b-d9cb-469f-a165-70867728950e';

function json(status, body, headers = {}) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
}
function recorder(respond) {
  const calls = [];
  const fetch = async (url, init) => { calls.push({ url, init }); return respond(url, init); };
  return { calls, fetch };
}
function client(fetch, extra = {}) {
  return createV2Client({ getCredential: () => TOKEN, fetch, origin: ORIGIN, ...extra });
}
function leaks(value) {
  return [String(value), JSON.stringify(value), inspect(value, { depth: 10, showHidden: true })].some(text => text.includes(TOKEN));
}

test('the credential goes only in the Authorization header, with safe fetch options', async () => {
  const { calls, fetch } = recorder(() => json(200, { data: [{ id: 'R1', status: 'online' }] }));
  const robots = await client(fetch).listRobots();
  assert.deepEqual(robots, [{ id: 'R1', status: 'online' }]);
  const [{ url, init }] = calls;
  assert.equal(url, ORIGIN + '/api/v2/robots');
  assert.ok(!url.includes(TOKEN), 'no credential in the URL');
  assert.equal(init.headers.Authorization, 'Bearer ' + TOKEN);
  assert.equal(init.method, 'GET');
  assert.equal(init.credentials, 'omit', 'no cookies');
  assert.equal(init.redirect, 'error', 'the header is never forwarded on a redirect');
  assert.equal(init.cache, 'no-store');
  assert.equal(init.referrerPolicy, 'no-referrer');
  assert.equal(init.body, undefined);
});

test('the credential is fetched per request and never cached by the client', async () => {
  const holder = createCredentialHolder();
  const { calls, fetch } = recorder(() => json(200, { data: [] }));
  const v2 = createV2Client({ getCredential: holder.get, fetch, origin: ORIGIN });
  await assert.rejects(v2.listRobots(), e => e instanceof V2Problem && e.code === 'credential_unavailable' && e.outcome === 'not_executed');
  assert.equal(calls.length, 0, 'no request without a credential');
  holder.set(TOKEN);
  await v2.listRobots();
  holder.clear();
  await assert.rejects(v2.listRobots(), e => e.code === 'credential_unavailable');
  assert.equal(calls.length, 1);
  assert.ok(!leaks(v2), 'client object does not expose the credential');
});

test('credential holder redacts itself and refuses header-injection values', () => {
  const holder = createCredentialHolder();
  holder.set(TOKEN);
  assert.equal(holder.get(), TOKEN);
  assert.equal(JSON.stringify({ holder }), '{"holder":"[redacted]"}');
  assert.equal(String(holder), '[redacted]');
  assert.ok(!inspect(holder, { showHidden: true }).includes(TOKEN));
  for (const bad of ['', 'a b', 'tok\r\nX-Evil: 1', 42, null]) assert.throws(() => holder.set(bad), V2Problem);
});

test('invalid credentials from a provider are refused before any request', async () => {
  for (const bad of ['tok\nen', ' ', undefined, () => { throw new Error(TOKEN); }]) {
    const { calls, fetch } = recorder(() => json(200, { data: [] }));
    const v2 = createV2Client({ getCredential: typeof bad === 'function' ? bad : () => bad, fetch, origin: ORIGIN });
    await assert.rejects(v2.listRobots(), e => e.code === 'credential_unavailable' && !leaks(e));
    assert.equal(calls.length, 0);
  }
});

test('IDs are validated so a path can never leave /api/v2 or reach another origin', async () => {
  const { calls, fetch } = recorder(() => json(200, { data: {} }));
  const v2 = client(fetch);
  for (const id of ['../health', 'a/b', '//evil.example', 'x'.repeat(129), '', 'R1?token=1', 7]) {
    await assert.rejects(v2.getState(id), e => e.code === 'invalid_request' && e.outcome === 'not_executed');
  }
  await assert.rejects(v2.getCommand('R1', '../../robots'), e => e.code === 'invalid_request');
  assert.equal(calls.length, 0);
  assert.throws(() => createV2Client({ getCredential: () => TOKEN, fetch, origin: 'javascript:alert(1)' }), TypeError);
  assert.throws(() => createV2Client({ getCredential: () => TOKEN, fetch }), TypeError, 'origin is required outside a browser');
});

test('RFC 9457 problems are surfaced with sanitized fields and no secrets', async () => {
  const problem = { type: 'urn:rcsa:problem:authentication_required', title: 'Missing or invalid V2 credential', status: 401, code: 'authentication_required', outcome: 'not_executed', retryable: false };
  const { fetch } = recorder(() => new Response(JSON.stringify(problem), { status: 401, headers: { 'Content-Type': 'application/problem+json' } }));
  const error = await client(fetch).getState('R1').catch(e => e);
  assert.ok(error instanceof V2Problem);
  assert.deepEqual(error.toJSON(), { title: problem.title, status: 401, code: 'authentication_required', type: problem.type, outcome: 'not_executed', retryable: false });
  assert.ok(!leaks(error));
  assert.equal(error.cause, undefined);
});

test('a non-problem error body falls back to safe outcomes', async () => {
  const { fetch } = recorder(() => new Response('<html>bad gateway</html>', { status: 502 }));
  const read = await client(fetch).getState('R1').catch(e => e);
  assert.equal(read.code, 'http_error');
  assert.equal(read.outcome, 'not_executed', 'a failed read executed nothing');
  const stop = await client(fetch).stop('R1').catch(e => e);
  assert.equal(stop.outcome, 'unknown', 'a 5xx on Stop may still have reached the robot');
});

test('network failures and timeouts: reads not_executed, Stop unknown, never retried', async () => {
  let attempts = 0;
  const failing = async () => { attempts++; throw new TypeError(`connect failed Authorization: Bearer ${TOKEN}`); };
  const read = await client(failing).getState('R1').catch(e => e);
  assert.equal(read.code, 'network_error');
  assert.equal(read.outcome, 'not_executed');
  assert.ok(!leaks(read), 'the underlying fetch error is not passed through');
  const stop = await client(failing).stop('R1').catch(e => e);
  assert.equal(stop.outcome, 'unknown');
  assert.equal(stop.retryable, false);
  assert.equal(attempts, 2, 'exactly one attempt each');

  // Behaves like real fetch: rejects at once if the signal is already aborted,
  // otherwise never settles until it is aborted.
  let entered;
  const hanging = (_url, init) => new Promise((_resolve, reject) => {
    entered?.();
    if (init.signal.aborted) return reject(init.signal.reason);
    init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true });
  });
  const timedOut = await client(hanging, { timeoutMs: 20 }).stop('R1').catch(e => e);
  assert.equal(timedOut.code, 'timeout');
  assert.equal(timedOut.outcome, 'unknown');

  // Cancelled before fetch is entered (the credential lookup is async).
  const early = new AbortController();
  const pending = client(hanging).getState('R1', { signal: early.signal }).catch(e => e);
  early.abort();
  assert.equal((await pending).code, 'aborted');

  // Cancelled while the request is in flight.
  const late = new AbortController();
  const inFlight = new Promise(resolve => { entered = resolve; });
  const pendingLate = client(hanging).getState('R1', { signal: late.signal }).catch(e => e);
  await inFlight;
  late.abort();
  const cancelled = await pendingLate;
  assert.equal(cancelled.code, 'aborted');
  assert.equal(cancelled.outcome, 'not_executed');
});

test('malformed success bodies are not trusted', async () => {
  for (const body of ['not json', '{}', '{"data":null}', '{"data":[1]}']) {
    const { fetch } = recorder(() => new Response(body, { status: 200 }));
    await assert.rejects(client(fetch).getState('R1'), e => e.code === 'invalid_response');
  }
  const { fetch } = recorder(() => json(202, { data: { id: 'not-a-uuid', state: 'accepted' } }));
  await assert.rejects(client(fetch).stop('R1'), e => e.code === 'invalid_response' && e.outcome === 'unknown');
});

test('Stop sends hold with a generated idempotency key and validates Location', async () => {
  const { calls, fetch } = recorder(() => json(202, { data: { id: COMMAND_ID, state: 'accepted' } }, { Location: `/api/v2/robots/R1/commands/${COMMAND_ID}` }));
  const v2 = client(fetch, { randomUUID: () => 'generated-key-0000000000000000' });
  const result = await v2.stop('R1');
  const { init } = calls[0];
  assert.equal(init.method, 'POST');
  assert.equal(init.body, '{"finish_behavior":"hold"}');
  assert.equal(init.headers['Content-Type'], 'application/json');
  assert.equal(init.headers['Idempotency-Key'], 'generated-key-0000000000000000');
  assert.equal(result.commandId, COMMAND_ID);
  assert.equal(result.location, `/api/v2/robots/R1/commands/${COMMAND_ID}`);
  assert.equal(result.idempotencyKey, 'generated-key-0000000000000000', 'returned so a caller can repeat safely');
  assert.equal(result.replayed, false);

  const foreign = recorder(() => json(202, { data: { id: COMMAND_ID, state: 'accepted' } }, { Location: 'https://evil.example/x' }));
  assert.equal((await client(foreign.fetch).stop('R1')).location, null, 'an unexpected Location is never followed');
  await assert.rejects(v2.stop('R1', { finishBehavior: 'run' }), e => e.code === 'invalid_request');
  await assert.rejects(v2.stop('R1', { idempotencyKey: 'short' }), e => e.code === 'invalid_request');
  assert.equal(calls.length, 1);
});

// --- Against the real gateway V2 handler ---------------------------------------
async function startGateway(t) {
  const { createApplication } = require('../../backend/src/app.cjs');
  const { loadConfig } = require('../../backend/src/config.cjs');
  const { robot, hardware } = require('../../backend/test/fixtures.cjs');
  const stops = [];
  const app = createApplication({
    config: loadConfig({ PORT: '0', SCAN_INTERVAL_MS: '0', V2_ENABLED: 'true', V2_API_TOKEN: TOKEN, V2_DB_PATH: ':memory:' }),
    discover: async () => [robot],
    controlService: { handle: async (robotId, body) => { stops.push([robotId, body]); return { stopped: true }; } },
    callRobot: async (_ip, method) => (method === 'GetHardwareConfig' ? hardware : [true, {}, method])
  });
  const address = await app.start();
  t.after(() => app.close());
  const origin = `http://127.0.0.1:${address.port}`;
  await fetch(origin + '/api/discover', { method: 'POST' });
  return { origin, robot, stops };
}

test('works end to end against the gateway V2 compatibility API', async t => {
  const { origin, robot, stops } = await startGateway(t);
  const v2 = createV2Client({ getCredential: () => TOKEN, origin });
  assert.equal((await v2.listRobots())[0].id, robot.id);
  const state = await v2.getState(robot.id);
  assert.equal(state.robot.id, robot.id);
  assert.equal(state.mode.phase, 'unknown');
  const caps = await v2.getCapabilities(robot.id);
  assert.equal(caps.servo_count, 16);

  const first = await v2.stop(robot.id);
  assert.equal(first.location, `/api/v2/robots/${robot.id}/commands/${first.commandId}`);
  const replay = await v2.stop(robot.id, { idempotencyKey: first.idempotencyKey });
  assert.equal(replay.replayed, true);
  assert.equal(replay.commandId, first.commandId);
  let command;
  for (let i = 0; i < 50; i++) {
    command = await v2.getCommand(robot.id, first.commandId);
    if (command.state !== 'accepted' && command.state !== 'running') break;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.equal(command.state, 'succeeded');
  assert.equal(stops.length, 1, 'the idempotent replay did not stop twice');

  const unavailable = await v2.stop(robot.id, { finishBehavior: 'stand_slow' }).catch(e => e);
  assert.equal(unavailable.status, 501);
  assert.equal(unavailable.code, 'capability_unavailable');
  // The gateway labels every 5xx "unknown"; the client reports it unchanged.
  assert.equal(unavailable.outcome, 'unknown');

  const wrong = createV2Client({ getCredential: () => 'wrong-token-but-well-formed-000000', origin });
  const denied = await wrong.listRobots().catch(e => e);
  assert.equal(denied.status, 401);
  assert.equal(denied.code, 'authentication_required');
});
