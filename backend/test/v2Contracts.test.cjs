// Phase 0 contract smoke tests. These deliberately avoid adding a YAML runtime
// dependency; full semantic linting belongs in the contract toolchain. The
// existing Pi PyYAML parser separately verifies YAML syntax and required roots.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..', '..', 'contracts');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');

test('V2 contract set is complete and remains explicitly draft', () => {
  const expected = [
    'README.md', 'openapi-v0.1.yaml', 'asyncapi-v0.1.yaml',
    'problem-types.md', 'safety-invariants.md', 'pi-runtime-inventory.md',
    'web-inventory.md', 'v1-method-map-pi.md', 'frontend-migration-map.md',
    'phase0-baseline.md', 'phase1-compatibility.md', 'phase3-browser-sessions.md'
  ];
  for (const name of expected) assert.ok(fs.statSync(path.join(root, name)).isFile(), name);
  assert.match(read('openapi-v0.1.yaml'), /^openapi: 3\.1\.0/m);
  assert.match(read('openapi-v0.1.yaml'), /version: 0\.1\.0-draft/);
  assert.match(read('asyncapi-v0.1.yaml'), /^asyncapi: 3\.0\.0/m);
  assert.match(read('asyncapi-v0.1.yaml'), /version: 0\.1\.0-draft/);
});

test('OpenAPI keeps Pi-authoritative command, lease, capabilities and problem semantics', () => {
  const api = read('openapi-v0.1.yaml');
  for (const required of [
    '/robots/{robotId}/capabilities:', '/robots/{robotId}/commands/{commandId}:',
    '/robots/{robotId}/motion/leases:', '/robots/{robotId}/motion/walk:',
    '/robots/{robotId}/stop:', 'Idempotency-Key', 'application/problem+json',
    'outcome_unknown', 'hardware_verified', 'recovery_supported'
  ]) assert.ok(api.includes(required), required);
  assert.match(api, /accepted, queued, running, succeeded, failed, cancelled, rejected, outcome_unknown/);
  assert.match(api, /not_executed, rejected, partial, unknown, executed/);
  assert.match(api, /securitySchemes:[\s\S]*bearerAuth:/);
  assert.match(api, /outcome: \{enum: \[not_executed, rejected, executed, partial, unknown\]\}/);
  assert.match(api, /repeat: \{type: integer, minimum: 1, maximum: 100/);
  assert.match(api, /speed_scale: \{type: number, minimum: 0\.25, maximum: 4/);
  assert.match(api, /ModeSessionEnvelope:[\s\S]*loaded_mode_id[\s\S]*running[\s\S]*phase/);
  assert.match(api, /pose_designer: \{type: boolean\}/);
  assert.match(api, /program_restart: \{type: boolean\}/);
  assert.match(api, /system_reboot: \{type: boolean\}/);
});

test('Stop remains callable and safety-critical V2 writes are contracted', () => {
  const api = read('openapi-v0.1.yaml');
  const stop = api.slice(api.indexOf('/robots/{robotId}/stop:'), api.indexOf('/robots/{robotId}/motion/leases:'));
  assert.match(stop, /OptionalIdempotencyKey/);
  assert.match(stop, /default: hold/);
  assert.doesNotMatch(stop, /#\/components\/parameters\/IdempotencyKey/);
  for (const pathName of ['/servos/positions:', '/servos/torque:', '/servos/id-changes:', '/head/position:']) {
    assert.ok(api.includes(pathName), pathName);
  }
});

test('migration map names only contracted resources or marks them deferred', () => {
  const map = read('frontend-migration-map.md');
  for (const stale of ['/mode-sessions`', '/action-playbacks`', '/servo-setup/']) {
    assert.ok(!map.includes(stale), stale);
  }
  assert.match(map, /Deferred:/);
});

test('auth, preconditions and idempotency have stable problem semantics', () => {
  const problems = read('problem-types.md');
  for (const code of ['authentication_required', 'permission_denied', 'idempotency_conflict',
    'precondition_failed', 'diagnostic_motion_conflict', 'head_motion_blocked']) {
    assert.ok(problems.includes(`\`${code}\``), code);
  }
  assert.match(problems, /at\s+least 24 hours/);
  assert.match(problems, /Stop accepts a missing key/);
  assert.ok(problems.includes('`too_many_requests`'));
});

test('browser session endpoints and cookie/CSRF scheme are contracted', () => {
  const api = read('openapi-v0.1.yaml');
  for (const required of ['/auth/login:', '/auth/session:', '/auth/logout:', 'sessionCookie:',
    'name: __Host-rcsa_v2_sid', 'X-CSRF-Token', 'HttpOnly; SameSite=Strict', 'Retry-After', 'BrowserSessionEnvelope:']) {
    assert.ok(api.includes(required), required);
  }
  const logout = api.slice(api.indexOf('/auth/logout:'), api.indexOf('/robots:\n'));
  assert.match(logout, /CsrfToken/);
  assert.match(logout, /RequiredOrigin/);
});

test('event and safety contracts preserve reconnect sequencing and Pi interlocks', () => {
  const events = read('asyncapi-v0.1.yaml');
  const safety = read('safety-invariants.md');
  for (const required of ['robot.state.snapshot', 'command.status.changed', 'motion.phase.changed',
    'recovery.phase.changed', 'sequence:', 'latest_sequence:']) assert.ok(events.includes(required), required);
  for (const required of ['MotionArbiter', 'unknown outcome is never retried',
    'Stop requests bypass ordinary write queues', 'Recovery is the highest-level body owner',
    'TONYPI_SKIP_STARTUP_MOTION=1']) assert.ok(safety.includes(required), required);
});

