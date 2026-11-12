// Phase 4 step 5 (frontend half): Settings -> Camera config through the bridge.
// V2 GET/PUT /camera/config only in mode 'v2' (PUT only with the ETag of a V2
// read, as If-Match), V1 otherwise. A read may fall back to one V1 read; a save
// never becomes a V1 save once the V2 PUT may have left the browser, and it is
// never resent: an uncertain answer is decided by one safe GET readback.
// Preview start/stop and the live camera status stay V1.
// Uses the real V2 HTTP client with a recording fake fetch.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createV2Host } from '../public/v2/host.mjs';
import { createV2Bridge, cameraMatches } from '../public/v2/bridge.mjs';
import { readCamera, freshCamera } from '../public/controls/camera-settings.mjs';

const TOKEN = 'phase-four-camera-config-token-32-chars';
const CSRF = 'csrf-token-abcdefghijklmnopqrstuvwxyz-0123';
const ORIGIN = 'http://gateway.test';
const PATH = '/api/v2/robots/R1/camera/config';
const GET = 'GET ' + PATH, PUT = 'PUT ' + PATH;
const ETAG = '"camera-AAAA"', ETAG2 = '"camera-BBBB"';
const USB = Object.freeze({ backend: 'usb', usb_device: 'auto', width: 640, height: 480, fps: 30 });
const CSI = Object.freeze({ backend: 'csi', csi_index: 'auto', width: 1280, height: 720, fps: 15 });
const json = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
const problem = (status, code, outcome = 'not_executed') => json(status, { type: 'urn:rcsa:problem:' + code, title: `Problem ${code}`, status, code, outcome });
const config = saved => ({ data: { saved, applied: saved, restart_required: false } });
const sessionBody = () => ({ data: { authenticated: true, csrf_token: CSRF, expires_at: '2026-11-12T16:00:00.000Z', idle_expires_at: '2026-11-12T08:30:00.000Z' } });

function setup({ flag = 'v2', auth = 'bearer', routes = {} } = {}) {
  const host = createV2Host();
  if (flag === 'v2') host.configure(auth === 'session' ? { flag, auth } : { flag, credentialProvider: () => TOKEN });
  const calls = [];
  const table = {
    'GET /api/v2/auth/session': () => json(200, sessionBody()),
    [GET]: () => json(200, config(USB), { ETag: ETAG }),
    [PUT]: init => json(200, config(JSON.parse(init.body)), { ETag: ETAG2 }),
    ...routes
  };
  const fetch = async (url, init) => {
    const path = new URL(url).pathname;
    calls.push({ key: `${init.method} ${path}`, init });
    const handler = table[`${init.method} ${path}`];
    return handler ? handler(init, calls) : problem(404, 'not_found');
  };
  const v1 = { reads: 0, saves: 0 };
  const v1Read = async () => { v1.reads++; return USB; };
  const v1Save = async () => { v1.saves++; return { config: CSI, recovered: false, unverified: false }; };
  const bridge = createV2Bridge({ host, fetch, origin: ORIGIN, v1ListRobots: async () => [], setTimer: () => 0, clearTimer: () => {} });
  return {
    bridge, calls, v1,
    read: (robotId = 'R1') => bridge.readCameraConfig({ robotId, v1Read }),
    save: (args = {}) => bridge.saveCameraConfig({ robotId: 'R1', settings: CSI, source: 'v2', etag: ETAG, v1Save, ...args }),
    puts: () => calls.filter(c => c.key === PUT),
    gets: () => calls.filter(c => c.key === GET)
  };
}

// ---------- V1 default and routing ----------

test('V1 default: read and save use V1 only, no V2 request is built', async () => {
  const t = setup({ flag: 'v1' });
  assert.deepEqual(await t.read(), { camera: USB, source: 'v1', etag: null });
  const saved = await t.save({ source: 'v1', etag: null });
  assert.equal(saved.source, 'v1');
  assert.equal(t.v1.saves, 1);
  assert.equal(t.calls.length, 0);
});

test('V2 route but config shown from V1 or an unaddressable ID: one V1 save, no PUT', async () => {
  const t = setup();
  await t.save({ source: 'v1', etag: null });
  await t.save({ robotId: 'bad id/..' });
  assert.equal(t.v1.saves, 2);
  assert.equal(t.calls.length, 0);
});

test('V2 config shown but no ETag: nothing is sent, the user is asked to refresh', async () => {
  const t = setup();
  await assert.rejects(t.save({ etag: null }), error => error.code === 'V2_CAMERA_REFRESH');
  assert.equal(t.calls.length + t.v1.saves, 0);
});

test('invalid settings are refused before any request and never fall back to V1', async () => {
  const t = setup();
  for (const settings of [{ ...CSI, width: 'big' }, { ...CSI, backend: 'hdmi' }, { ...CSI, extra: { nested: true } }]) {
    await assert.rejects(t.save({ settings }), error => error.code === 'V2_CAMERA_REFRESH');
  }
  assert.equal(t.calls.length + t.v1.saves, 0);
});

// ---------- Read ----------

test('read: V2 GET returns the saved config and ETag; a failed GET falls back to one V1 read', async () => {
  let t = setup();
  assert.deepEqual(await t.read(), { camera: USB, source: 'v2', etag: ETAG });
  assert.equal(t.calls[0].init.headers.Authorization, 'Bearer ' + TOKEN);
  assert.equal(t.v1.reads, 0);
  for (const route of [() => problem(503, 'robot_unreachable'), () => json(200, config(USB)), () => json(200, { data: { saved: { backend: 'usb' } } }, { ETag: ETAG })]) {
    t = setup({ routes: { [GET]: route } });
    const read = await t.read();
    assert.equal(read.source, 'v1');
    assert.equal(read.etag, null);
    assert.equal(t.v1.reads, 1);
    assert.equal(t.gets().length, 1, 'the GET is not retried');
  }
});

// ---------- Save ----------

test('save: one PUT with If-Match and the exact settings body; the result carries the new ETag', async () => {
  const t = setup();
  const saved = await t.save();
  assert.deepEqual(saved, { config: { ...CSI }, source: 'v2', etag: ETAG2, recovered: false, unverified: false });
  const [put] = t.puts();
  assert.equal(put.init.headers['If-Match'], ETAG);
  assert.deepEqual(JSON.parse(put.init.body), CSI);
  assert.equal(t.calls.length, 1);
  assert.equal(t.v1.saves, 0);
});

test('session: the PUT carries X-CSRF-Token and no Authorization header', async () => {
  const t = setup({ auth: 'session' });
  await t.save();
  const [put] = t.puts();
  assert.equal(put.init.headers['X-CSRF-Token'], CSRF);
  assert.equal(put.init.headers.Authorization, undefined);
  assert.equal(put.init.credentials, 'include');
});

test('412 is certainly not saved: V2_CAMERA_STALE, no readback, no V1 save', async () => {
  const t = setup({ routes: { [PUT]: () => problem(412, 'precondition_failed') } });
  await assert.rejects(t.save(), error => error.code === 'V2_CAMERA_STALE' && error.details.outcomeUnknown === false);
  assert.equal(t.puts().length, 1);
  assert.equal(t.gets().length, 0);
  assert.equal(t.v1.saves, 0);
});

test('a running mode, an open camera or a Pi refusal is a certain refusal, never resent', async () => {
  for (const [status, code, outcome] of [[409, 'mode_not_idle'], [409, 'camera_in_use'], [422, 'robot_rejected', 'rejected'], [409, 'robot_busy']]) {
    const t = setup({ routes: { [PUT]: () => problem(status, code, outcome) } });
    await assert.rejects(t.save(), error => error.code === 'V2_CAMERA_REFUSED' && /not saved/.test(error.message), code);
    assert.equal(t.puts().length, 1, code);
    assert.equal(t.gets().length, 0, code);
    assert.equal(t.v1.saves, 0, code);
  }
});

test('uncertain answers are decided by one GET readback; the PUT is never resent', async () => {
  const uncertain = [
    () => problem(504, 'outcome_unknown', 'unknown'),
    () => problem(502, 'robot_unreachable', 'unknown'),
    () => { throw new TypeError('network down'); },
    () => json(200, { data: { saved: 'garbage' } })
  ];
  for (const failure of uncertain) {
    // Readback shows the requested settings: saved (recovered).
    let t = setup({ routes: { [PUT]: failure, [GET]: () => json(200, config(CSI), { ETag: ETAG2 }) } });
    const saved = await t.save();
    assert.equal(saved.recovered, true);
    assert.equal(saved.etag, ETAG2);
    assert.equal(t.puts().length, 1);
    assert.equal(t.gets().length, 1);
    // Readback shows the old settings, or fails: uncertain.
    for (const get of [() => json(200, config(USB), { ETag: ETAG }), () => problem(503, 'robot_unreachable')]) {
      t = setup({ routes: { [PUT]: failure, [GET]: get } });
      await assert.rejects(t.save(), error => error.code === 'V2_CAMERA_OUTCOME_UNKNOWN' && error.details.outcomeUnknown === true && /not sent again/.test(error.message));
      assert.equal(t.puts().length, 1);
      assert.equal(t.gets().length, 1);
      assert.equal(t.v1.saves, 0, 'no V1 save after a V2 PUT may have been sent');
    }
  }
});

test('a 200 whose saved config does not match is unconfirmed, not success', async () => {
  const t = setup({ routes: { [PUT]: () => json(200, config(USB), { ETag: ETAG2 }) } });
  await assert.rejects(t.save(), error => error.code === 'V2_CAMERA_OUTCOME_UNKNOWN');
  assert.equal(t.puts().length, 1);
});

test('401/403 on the PUT: refused, not resent through V1', async () => {
  for (const [status, code] of [[401, 'authentication_required'], [403, 'permission_denied']]) {
    const t = setup({ routes: { [PUT]: () => problem(status, code) } });
    await assert.rejects(t.save(), error => error.code === 'V2_CAMERA_REFUSED');
    assert.equal(t.v1.saves, 0);
  }
});

// ---------- Helpers and page wiring ----------

test('cameraMatches also verifies the backend-specific device selector', () => {
  assert.ok(cameraMatches(CSI, { ...CSI }));
  assert.ok(!cameraMatches(CSI, { ...CSI, csi_index: 0 }));
  assert.ok(!cameraMatches(CSI, USB));
  assert.ok(!cameraMatches(CSI, null));
});

test('readCamera: config from readConfig (V2) with source/ETag; status still from V1', async () => {
  const methods = [];
  const command = async method => { methods.push(method); return method === 'GetCameraStatus' ? { camera_open: false, running_func: 0 } : { camera: USB }; };
  const read = await readCamera(command, { readConfig: async () => ({ camera: CSI, source: 'v2', etag: ETAG }) });
  assert.deepEqual(read.config, CSI);
  assert.equal(read.source, 'v2');
  assert.equal(read.etag, ETAG);
  assert.deepEqual(methods, ['GetCameraStatus'], 'the saved config is not also read through V1');
  const v1 = await readCamera(command);
  assert.equal(v1.source, 'v1');
  assert.deepEqual(v1.config, USB);
  assert.deepEqual(freshCamera(), { config: null, status: null, draft: null, epoch: null, loading: false, error: '', note: null, source: null, etag: null, robotId: null });
});

test('app.js: camera config uses the bridge; preview and live status stay V1', () => {
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.equal([...app.matchAll(/\bv2\.readCameraConfig\(/g)].length, 1);
  assert.equal([...app.matchAll(/\bv2\.saveCameraConfig\(/g)].length, 1);
  assert.match(app, /command\('StartCameraPreview'\)/, 'preview start stays V1');
  assert.match(app, /command\('StopCameraPreview'\)/, 'preview stop stays V1');
  assert.match(app, /etag: camera\.robotId === robotId \? camera\.etag : null/, 'an ETag is only used for the robot it was read from');
});
