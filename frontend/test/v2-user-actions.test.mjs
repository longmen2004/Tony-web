// Phase 4 step 6 (frontend half): Pose Designer saved actions list and Save / Save as
// through the bridge. V2 GET/POST /robots/{id}/actions only in mode 'v2', V1 otherwise.
// The list may fall back to one V1 read. A save is exactly one write: V1 only when
// nothing V2 could be sent (flag off, unusable ID, no credential / CSRF token); once
// the POST may have left the browser it is never retried, never read back and never
// followed by a V1 save. Open, rename, delete, play, preview, torque and stops stay V1.
// Uses the real V2 HTTP client with a recording fake fetch.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createV2Host } from '../public/v2/host.mjs';
import { createV2Bridge } from '../public/v2/bridge.mjs';
import { createDemo } from '../public/demo.mjs';
import { createPoseDesigner, freshDesigner, normalizeActionList } from '../public/controls/pose-designer.mjs';

const require = createRequire(import.meta.url);
const definitions = require('../../backend/src/domain/commands/index.cjs');
const { validateCommand } = require('../../backend/src/domain/validateCommand.cjs');
const catalog = Object.entries(definitions).map(([method, details]) => ({ method, ...details }));

const TOKEN = 'phase-four-user-actions-token-32-chars';
const CSRF = 'csrf-token-abcdefghijklmnopqrstuvwxyz-0123';
const ORIGIN = 'http://gateway.test';
const PATH = '/api/v2/robots/R1/actions';
const GET = 'GET ' + PATH, POST = 'POST ' + PATH;
const FRAMES = Object.freeze([{ duration_ms: 300, servos: { 1: 500, 2: 388 } }, { duration_ms: 700, servos: { 1: 520, 2: 400 } }]);
const WIRE_FRAMES = [{ duration_ms: 300, servos: { '1': 500, '2': 388 } }, { duration_ms: 700, servos: { '1': 520, '2': 400 } }];
const LISTED = [{ name: 'wave', library: 'UserActions', frame_count: 2, duration_ms: 1000 }];
const json = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
const problem = (status, code, outcome = 'not_executed') => json(status, { type: 'urn:rcsa:problem:' + code, title: `Problem ${code}`, status, code, outcome });
const created = body => json(201, { data: { name: body.name, library: 'UserActions', frame_count: body.frames.length,
  duration_ms: body.frames.reduce((sum, f) => sum + f.duration_ms, 0), result: { saved: true, name: body.name } } });
const sessionBody = () => ({ data: { authenticated: true, csrf_token: CSRF, expires_at: '2026-11-12T16:00:00.000Z', idle_expires_at: '2026-11-12T08:30:00.000Z' } });

function setup({ flag = 'v2', auth = 'bearer', credential = () => TOKEN, routes = {} } = {}) {
  const host = createV2Host();
  if (flag === 'v2') host.configure(auth === 'session' ? { flag, auth } : { flag, credentialProvider: credential });
  const calls = [];
  const table = {
    'GET /api/v2/auth/session': () => json(200, sessionBody()),
    [GET]: () => json(200, { data: LISTED }),
    [POST]: init => created(JSON.parse(init.body)),
    ...routes
  };
  const fetch = async (url, init) => {
    const path = new URL(url).pathname;
    calls.push({ key: `${init.method} ${path}`, init });
    const handler = table[`${init.method} ${path}`];
    return handler ? handler(init, calls) : problem(404, 'not_found');
  };
  const v1 = { lists: 0, saves: 0 };
  const v1List = async () => { v1.lists++; return { actions: [{ name: 'bow' }] }; };
  const v1Save = async () => { v1.saves++; return { ok: true }; };
  const bridge = createV2Bridge({ host, fetch, origin: ORIGIN, v1ListRobots: async () => [], setTimer: () => 0, clearTimer: () => {} });
  return {
    bridge, calls, v1, v1List, v1Save,
    list: (robotId = 'R1') => bridge.listUserActions({ robotId, v1List }),
    save: (args = {}) => bridge.saveUserAction({ robotId: 'R1', name: 'wave', frames: FRAMES, overwrite: false, v1Save, ...args }),
    posts: () => calls.filter(c => c.key === POST),
    gets: () => calls.filter(c => c.key === GET)
  };
}

// ---------- V1 default and routing ----------

test('V1 default: list and save use V1 only, no V2 request is built', async () => {
  const t = setup({ flag: 'v1' });
  assert.deepEqual(await t.list(), { reply: { actions: [{ name: 'bow' }] }, source: 'v1' });
  assert.deepEqual(await t.save(), { action: { ok: true }, source: 'v1' });
  assert.deepEqual(t.v1, { lists: 1, saves: 1 });
  assert.equal(t.calls.length, 0);
});

test('V2 route with an unusable robot ID: one V1 list and one V1 save, nothing V2 sent', async () => {
  const t = setup();
  await t.list('bad id/..');
  await t.bridge.saveUserAction({ robotId: 'bad id/..', name: 'wave', frames: FRAMES, overwrite: false, v1Save: t.v1Save });
  await t.bridge.saveUserAction({ robotId: undefined, name: 'wave', frames: FRAMES, overwrite: false, v1Save: t.v1Save });
  assert.deepEqual(t.v1, { lists: 1, saves: 2 });
  assert.equal(t.calls.length, 0);
});

// ---------- List ----------

test('list: one V2 GET returns the summaries the page normalizer reads', async () => {
  const t = setup();
  const read = await t.list();
  assert.equal(read.source, 'v2');
  assert.deepEqual(read.reply, LISTED);
  assert.ok(Object.isFrozen(read.reply) && Object.isFrozen(read.reply[0]));
  assert.equal(t.calls[0].init.headers.Authorization, 'Bearer ' + TOKEN);
  assert.equal(t.calls[0].init.body, undefined);
  assert.equal(t.v1.lists, 0);
  assert.deepEqual(normalizeActionList(read.reply), [{ name: 'wave', frames: 2, modified: null }]);
});

test('list: a failed or unreadable V2 GET falls back to exactly one V1 read, never retried', async () => {
  const failures = [
    () => problem(503, 'robot_unreachable', 'unknown'),
    () => problem(502, 'outcome_unknown', 'unknown'),
    () => { throw new TypeError('network down'); },
    () => json(200, { data: { actions: [] } }),
    () => json(200, { data: [{ name: '../x', library: 'UserActions', frame_count: 1, duration_ms: 100 }] }),
    () => json(200, { data: [{ name: 'wave', library: 'Other', frame_count: 1, duration_ms: 100 }] }),
    () => json(200, { data: [LISTED[0], LISTED[0]] })
  ];
  for (const failure of failures) {
    const t = setup({ routes: { [GET]: failure } });
    const read = await t.list();
    assert.equal(read.source, 'v1');
    assert.deepEqual(read.reply, { actions: [{ name: 'bow' }] });
    assert.equal(t.v1.lists, 1);
    assert.equal(t.gets().length, 1, 'the GET is not retried');
  }
});

test('list: 401 falls back once and later calls use V1 without contacting V2', async () => {
  const t = setup({ routes: { [GET]: () => problem(401, 'authentication_required') } });
  assert.equal((await t.list()).source, 'v1');
  assert.equal((await t.list()).source, 'v1');
  assert.equal(t.gets().length, 1);
  assert.equal(t.v1.lists, 2);
  assert.equal(t.bridge.status().reason, 'unauthorized');
});

// ---------- Save ----------

test('save: exactly one POST with body { name, frames, overwrite }; 201 summary returned', async () => {
  const t = setup();
  const saved = await t.save({ overwrite: true });
  assert.deepEqual(saved, { action: { name: 'wave', library: 'UserActions', frame_count: 2, duration_ms: 1000 }, source: 'v2' });
  const [post] = t.posts();
  assert.deepEqual(JSON.parse(post.init.body), { name: 'wave', frames: WIRE_FRAMES, overwrite: true });
  assert.deepEqual(Object.keys(JSON.parse(post.init.body)), ['name', 'frames', 'overwrite']);
  assert.equal(post.init.headers['Content-Type'], 'application/json');
  assert.equal(post.init.headers['Idempotency-Key'], undefined);
  assert.equal(t.calls.length, 1, 'no list or readback around the save');
  assert.equal(t.v1.saves, 0);
  assert.ok(!JSON.stringify(saved).includes(TOKEN));
});

test('session: the POST carries X-CSRF-Token from GET /auth/session and no Authorization header', async () => {
  const t = setup({ auth: 'session' });
  await t.save();
  assert.deepEqual(t.calls.map(c => c.key), ['GET /api/v2/auth/session', POST]);
  const [post] = t.posts();
  assert.equal(post.init.headers['X-CSRF-Token'], CSRF);
  assert.equal(post.init.headers.Authorization, undefined);
  assert.equal(post.init.credentials, 'include');
  // The token was cached: a second save sends no extra session read.
  await t.save();
  assert.equal(t.calls.filter(c => c.key === 'GET /api/v2/auth/session').length, 1);
});

test('no credential or CSRF token before the POST is built: one V1 save, no POST', async () => {
  for (const t of [
    setup({ auth: 'session', routes: { 'GET /api/v2/auth/session': () => problem(401, 'authentication_required') } }),
    setup({ auth: 'session', routes: { 'GET /api/v2/auth/session': () => { throw new TypeError('down'); } } }),
    setup({ credential: () => null })
  ]) {
    const saved = await t.save();
    assert.equal(saved.source, 'v1');
    assert.equal(t.v1.saves, 1);
    assert.equal(t.posts().length, 0);
  }
});

test('invalid name or frames: refused before sending, never a V1 save', async () => {
  const t = setup();
  for (const args of [{ name: '../x' }, { frames: [] }, { frames: [{ duration_ms: 500, servos: { 254: 1 } }] },
    { frames: [{ duration_ms: 500, servos: { 1: 1001 } }] }, { frames: [{ duration_ms: 500, servos: { 1: 5 }, extra: 1 }] }, { overwrite: 'yes' }]) {
    await assert.rejects(t.save(args), error => error.code === 'V2_ACTION_INVALID' && error.details.outcomeUnknown === false && /Nothing was sent/.test(error.message), JSON.stringify(args));
  }
  assert.equal(t.calls.length + t.v1.saves, 0);
});

test('certain 4xx refusals are not saved: one POST, no readback, no V1 save', async () => {
  for (const [status, code, outcome] of [[400, 'invalid_request'], [409, 'robot_busy'], [422, 'robot_rejected', 'rejected'], [404, 'robot_not_found'], [401, 'authentication_required'], [403, 'permission_denied']]) {
    const t = setup({ routes: { [POST]: () => problem(status, code, outcome) } });
    await assert.rejects(t.save(), error => error.code === 'V2_ACTION_REFUSED' && error.details.outcomeUnknown === false && /wave was not saved/.test(error.message), code);
    assert.equal(t.posts().length, 1, code);
    assert.equal(t.gets().length, 0, code);
    assert.equal(t.v1.saves, 0, code);
  }
});

test('uncertain outcomes: user told to refresh / open before saving again; never resent or V1', async () => {
  const uncertain = [
    () => problem(504, 'robot_timeout', 'unknown'),
    () => problem(502, 'outcome_unknown', 'unknown'),
    () => problem(500, 'internal_error', 'unknown'),
    () => { throw new TypeError('network down'); },
    () => json(201, { data: 'garbage' }),
    () => json(201, { data: { name: 'other', library: 'UserActions', frame_count: 2, duration_ms: 1000 } }),
    () => json(200, { data: { name: 'wave', library: 'UserActions', frame_count: 2, duration_ms: 1000 } }),
    () => new Response('not json', { status: 201 })
  ];
  for (const failure of uncertain) {
    const t = setup({ routes: { [POST]: failure } });
    await assert.rejects(t.save(), error => error.code === 'V2_ACTION_OUTCOME_UNKNOWN' && error.details.outcomeUnknown === true
      && /may or may not be saved/.test(error.message) && /not sent again/.test(error.message) && /Refresh the saved actions list or open wave/.test(error.message));
    assert.equal(t.posts().length, 1, 'never retried');
    assert.equal(t.gets().length, 0, 'no automatic readback');
    assert.equal(t.v1.saves, 0, 'no V1 save after a V2 POST may have been sent');
  }
});

test('a timeout is uncertain too (the request may have reached the gateway)', async () => {
  // The client's own timer aborts the fetch; the client reports code 'timeout', status 0.
  const t = setup({ routes: { [POST]: init => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))) } });
  const realSetTimeout = globalThis.setTimeout;
  globalThis.setTimeout = (fn, ms, ...rest) => realSetTimeout(fn, ms >= 30000 ? 1 : ms, ...rest);
  try {
    await assert.rejects(t.save(), error => error.code === 'V2_ACTION_OUTCOME_UNKNOWN' && error.details.outcomeUnknown === true);
  } finally { globalThis.setTimeout = realSetTimeout; }
  assert.equal(t.posts().length, 1);
  assert.equal(t.v1.saves, 0);
});

test('errors carry no credential, CSRF token or response internals', async () => {
  const t = setup({ auth: 'session', routes: { [POST]: () => problem(502, 'outcome_unknown', 'unknown') } });
  const error = await t.save().catch(e => e);
  const dump = JSON.stringify({ message: error.message, ...error });
  assert.ok(!dump.includes(CSRF) && !dump.includes(TOKEN));
  assert.deepEqual(Object.keys(error).sort(), ['code', 'details']);
});

// ---------- Controller wired to the real bridge ----------

const CONFIG = { schema_version: 1, servos: [{ id: 1, min: 0, max: 1000 }, { id: 2, min: 0, max: 1000 }], duration_ms: { min: 100, max: 30000 }, max_frames: 64 };

async function designerWith(t, { confirmAnswer = true, demo = false } = {}) {
  const state = { demo, robot: { id: 'R1', status: 'online' }, hardware: createDemo().hardware, catalog, epoch: 1, busy: false, revision: 0, positions: [], poseDesigner: freshDesigner() };
  const methods = [], log = [];
  const command = async (method, params = []) => {
    validateCommand(method, params); methods.push(method);
    if (method === 'GetActionDesignerConfig') return structuredClone(CONFIG);
    if (method === 'GetBusServosPulse') return [500, 388];
    if (method === 'ListUserActions') return { actions: [] };
    return { ok: true };
  };
  const runWrite = async (label, task) => {
    const revision = ++state.revision; state.busy = true;
    try { await task(() => { if (revision !== state.revision) throw Object.assign(new Error('cancelled'), { code: 'COMMAND_CANCELLED' }); }); log.push(['ok', label]); }
    catch (error) { log.push(['error', label, error.code || error.message]); }
    finally { state.busy = false; }
  };
  // Same wiring as app.js.
  const designer = createPoseDesigner({ state, command, runWrite, confirm: async () => confirmAnswer, promptName: async () => 'wave', schedule: () => 1, unschedule: () => {},
    listActions: ({ v1List }) => state.demo ? v1List().then(reply => ({ reply, source: 'v1' })) : t.bridge.listUserActions({ robotId: state.robot?.id, v1List }),
    saveAction: ({ name, frames, overwrite, v1Save }) => state.demo ? v1Save().then(() => ({ source: 'v1' })) : t.bridge.saveUserAction({ robotId: state.robot?.id, name, frames, overwrite, v1Save }) });
  await designer.loadConfig();
  await designer.capture({ asNewFrame: true });
  designer.setName('wave');
  return { state, designer, methods, log, d: () => state.poseDesigner };
}

test('controller V2: list via GET, new name saved with one POST overwrite=false; no V1 list/save', async () => {
  const t = setup({ routes: { [GET]: () => json(200, { data: [] }) } });
  const h = await designerWith(t);
  await h.designer.save();
  assert.deepEqual(t.calls.map(c => c.key), [GET, POST]);
  assert.deepEqual(JSON.parse(t.posts()[0].init.body), { name: 'wave', frames: [{ duration_ms: 500, servos: { '1': 500, '2': 388 } }], overwrite: false });
  assert.ok(!h.methods.includes('ListUserActions') && !h.methods.includes('SaveUserAction'));
  assert.equal(h.d().savedName, 'wave');
  assert.equal(h.d().dirty, false);
  assert.match(h.d().notice.text, /Saved wave to the robot/);
});

test('controller V2: an existing name listed by V2 asks first, then sends one POST overwrite=true', async () => {
  const t = setup();
  const h = await designerWith(t);
  await h.designer.save();
  assert.equal(t.posts().length, 1);
  assert.equal(JSON.parse(t.posts()[0].init.body).overwrite, true);
  const no = setup();
  const declined = await designerWith(no, { confirmAnswer: false });
  await declined.designer.save();
  assert.equal(no.posts().length, 0, 'declined replace sends nothing');
});

test('controller V2: uncertain save keeps the project unsaved, shows the refresh/open message, no duplicate write', async () => {
  const t = setup({ routes: { [GET]: () => json(200, { data: [] }), [POST]: () => problem(504, 'robot_timeout', 'unknown') } });
  const h = await designerWith(t);
  await h.designer.save();
  assert.equal(t.posts().length, 1);
  assert.ok(!h.methods.includes('SaveUserAction'), 'no V1 save follows');
  assert.equal(h.d().savedName, null);
  assert.equal(h.d().dirty, true);
  assert.equal(h.d().notice.tone, 'error');
  assert.match(h.d().notice.text, /may or may not be saved.*Refresh the saved actions list or open wave/);
  assert.deepEqual(h.log.at(-1), ['error', 'Save wave', 'V2_ACTION_OUTCOME_UNKNOWN']);
});

test('controller V2: certain refusal shows not saved, no V1 save', async () => {
  const t = setup({ routes: { [GET]: () => json(200, { data: [] }), [POST]: () => problem(422, 'robot_rejected', 'rejected') } });
  const h = await designerWith(t);
  await h.designer.save();
  assert.equal(t.posts().length, 1);
  assert.ok(!h.methods.includes('SaveUserAction'));
  assert.match(h.d().notice.text, /wave was not saved: Problem robot_rejected/);
});

test('controller V1 default and demo routing: V1 ListUserActions + SaveUserAction, nothing V2', async () => {
  const off = setup({ flag: 'v1' });
  const h = await designerWith(off);
  await h.designer.save();
  assert.deepEqual(h.methods.filter(m => /UserAction/.test(m)), ['ListUserActions', 'SaveUserAction']);
  assert.equal(off.calls.length, 0);
  assert.equal(h.d().savedName, 'wave');
  // Demo with V2 selected: the app wiring never asks the bridge.
  const v2 = setup();
  const demo = await designerWith(v2, { demo: true });
  await demo.designer.refreshList();
  assert.equal(v2.calls.length, 0);
  // Without the hooks (tests, older wiring) the controller calls V1 directly.
  const plain = createPoseDesigner({ state: { ...h.state, poseDesigner: freshDesigner() }, command: async m => { h.methods.push('plain:' + m); return { actions: [] }; }, runWrite: async () => {} });
  await plain.refreshList();
  assert.ok(h.methods.includes('plain:ListUserActions'));
});

test('controller V2: open, delete, play, preview and stops stay V1', async () => {
  const t = setup();
  const h = await designerWith(t);
  await h.designer.save();
  const before = t.calls.length;
  await h.designer.preview();
  await h.designer.play();
  await h.designer.stop();
  await h.designer.stop({ stand: true });
  await h.designer.open('wave');
  await h.designer.remove('wave');
  for (const method of ['PreviewPose', 'PlayUserAction', 'StopUserAction', 'StopUserActionAndStand', 'GetUserAction', 'DeleteUserAction']) {
    assert.ok(h.methods.includes(method), `${method} through V1`);
  }
  // Only the list refresh after delete reaches V2 (GET), never a playback or write.
  assert.ok(t.calls.slice(before).every(c => c.key === GET), t.calls.slice(before).map(c => c.key).join());
});

// ---------- Page wiring ----------

test('app.js: Pose Designer list/save use the bridge; demo stays V1; controller has no V2 import', () => {
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.equal([...app.matchAll(/\bv2\.listUserActions\(/g)].length, 1);
  assert.equal([...app.matchAll(/\bv2\.saveUserAction\(/g)].length, 1);
  assert.match(app, /listActions: \(\{ v1List \}\) => state\.demo \? v1List\(\)/);
  assert.match(app, /saveAction: \(\{ name, frames, overwrite, v1Save \}\) => state\.demo \? v1Save\(\)/);
  const controller = readFileSync(new URL('../public/controls/pose-designer.mjs', import.meta.url), 'utf8');
  assert.ok(!/v2\/|createV2|\/api\/v2/.test(controller));
  for (const method of ['GetUserAction', 'RenameUserAction', 'DeleteUserAction', 'PlayUserAction', 'PreviewPose', 'UnloadBusServoIDs', 'HoldBusServoIDs', 'GetBusServosPulse']) {
    assert.match(controller, new RegExp(`command\\('${method}'`), `${method} stays a V1 command`);
  }
  // Both stops are sent as command(method, []) with one of these two names.
  assert.match(controller, /const method = stand \? 'StopUserActionAndStand' : 'StopUserAction';[\s\S]{0,1000}await command\(method, \[\]\)/);
  // Only the list and the save have a V2 hook; the V1 calls they fall back to are unchanged.
  assert.match(controller, /command\('ListUserActions', \[\]\)/);
  assert.match(controller, /command\('SaveUserAction', \[name, payload\.frames, overwrite\]\)/);
  assert.ok(!/localStorage|sessionStorage|document\.cookie/.test(controller));
});
