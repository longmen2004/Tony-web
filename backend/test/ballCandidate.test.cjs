// Mode 2 Automatic ball selection: the color detector on synthetic JPEG frames, the
// bounded snapshot service and the read-only HTTP endpoint. A local mock camera server
// stands in for the robot; no request leaves this computer and no robot command is sent.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const jpeg = require('jpeg-js');
const { findBall, colorList } = require('../src/vision/ballDetector.cjs');
const { createBallCandidateService, SNAPSHOT_PATH } = require('../src/services/ballCandidateService.cjs');
const { createRobotRepository } = require('../src/repositories/robotRepository.cjs');
const { createApplication } = require('../src/app.cjs');
const { loadConfig } = require('../src/config.cjs');

// ---------- synthetic frames ----------
const GRAY = [128, 128, 120], RED = [210, 35, 30], GREEN = [40, 160, 60], BLUE = [30, 70, 200], WHITE = [250, 250, 250];
function canvas(width = 320, height = 240, background = GRAY) {
  const data = Buffer.alloc(width * height * 4);
  for (let i = 0; i < width * height; i++) data.set([...background, 255], i * 4);
  const set = (x, y, color) => { if (x >= 0 && y >= 0 && x < width && y < height) data.set([...color, 255], (y * width + x) * 4); };
  return {
    width, height, data, set,
    disk(cx, cy, r, color) { for (let y = Math.floor(cy - r); y <= cy + r; y++) for (let x = Math.floor(cx - r); x <= cx + r; x++) if ((x - cx) ** 2 + (y - cy) ** 2 <= r * r) set(x, y, color); return this; },
    ring(cx, cy, r, thickness, color) { for (let y = Math.floor(cy - r); y <= cy + r; y++) for (let x = Math.floor(cx - r); x <= cx + r; x++) { const d = Math.hypot(x - cx, y - cy); if (d <= r && d >= r - thickness) set(x, y, color); } return this; },
    rect(x0, y0, w, h, color) { for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) set(x, y, color); return this; },
    jpeg(quality = 90) { return jpeg.encode({ width, height, data }, quality).data; }
  };
}
const decode = bytes => jpeg.decode(bytes, { useTArray: true, formatAsRGBA: true });
const detect = (frame, color) => findBall(decode(frame.jpeg()), color);
const close = (actual, expected, tolerance, label) => assert.ok(Math.abs(actual - expected) <= tolerance, `${label}: ${actual} vs ${expected}`);

// ---------- detector ----------
test('finds an off-center red ball in a JPEG and reports its real position and bounds', () => {
  const result = detect(canvas().disk(70, 170, 22, RED), 'red');
  assert.equal(result.found, true, JSON.stringify(result));
  assert.deepEqual(result.frame, { width: 320, height: 240 });
  const { candidate } = result;
  close(candidate.center.x, 70.5 / 320, 0.01, 'center x'); close(candidate.center.y, 170.5 / 240, 0.01, 'center y');
  close(candidate.x, 70.5 / 320, 0.02, 'sample x'); close(candidate.y, 170.5 / 240, 0.02, 'sample y');
  close(candidate.bounds.left, 48 / 320, 0.01, 'left'); close(candidate.bounds.right, 93 / 320, 0.01, 'right');
  close(candidate.bounds.top, 148 / 240, 0.01, 'top'); close(candidate.bounds.bottom, 193 / 240, 0.01, 'bottom');
  close(candidate.radiusPx, 22, 2, 'radius');
});

test('the result follows the ball: never a constant image center', () => {
  const spots = [[60, 50], [250, 60], [160, 120], [270, 200]].map(([x, y]) => detect(canvas().disk(x, y, 18, RED), 'red').candidate);
  spots.forEach((c, i) => assert.ok(c, `spot ${i}`));
  assert.equal(new Set(spots.map(c => `${c.x},${c.y}`)).size, 4);
  close(spots[0].x, 60.5 / 320, 0.02, 'first x'); close(spots[3].y, 200.5 / 240, 0.02, 'last y');
});

test('green and blue balls are found with their own color only', () => {
  const frame = canvas().disk(90, 80, 20, GREEN).disk(230, 160, 20, BLUE);
  const green = detect(frame, 'green'), blue = detect(frame, 'blue');
  close(green.candidate.center.x, 90.5 / 320, 0.01, 'green'); close(blue.candidate.center.x, 230.5 / 320, 0.01, 'blue');
  assert.deepEqual(colorList().map(c => c.id), ['red', 'green', 'blue']);
});

test('a ball of another color is not reported', () => {
  for (const color of ['blue', 'green']) assert.equal(detect(canvas().disk(100, 100, 25, RED), color).found, false, color);
  assert.equal(detect(canvas(), 'red').reason, 'none', 'empty frame');
});

test('noise, thin rings, squares, bars and large background patches are rejected', () => {
  const noise = canvas();
  for (let i = 0; i < 400; i++) noise.set((i * 97) % 320, (i * 53) % 240, RED);
  const cases = {
    noise, ring: canvas().ring(160, 120, 40, 3, RED), square: canvas().rect(120, 80, 60, 60, RED),
    bar: canvas().rect(40, 100, 220, 14, RED), background: canvas().rect(0, 120, 320, 120, RED),
    tiny: canvas().disk(100, 100, 3, RED)
  };
  for (const [name, frame] of Object.entries(cases)) assert.equal(detect(frame, 'red').found, false, name);
});

test('two similar balls are ambiguous; a clearly dominant one wins', () => {
  const two = detect(canvas().disk(80, 120, 20, RED).disk(240, 120, 18, RED), 'red');
  assert.equal(two.found, false); assert.equal(two.reason, 'ambiguous'); assert.equal(two.count, 2);
  const dominant = detect(canvas().disk(80, 120, 26, RED).disk(250, 60, 8, RED), 'red');
  assert.equal(dominant.found, true); close(dominant.candidate.center.x, 80.5 / 320, 0.01, 'dominant');
  // A real ball next to a red square: the square is not a ball, so no ambiguity.
  const withSquare = detect(canvas().disk(80, 120, 20, RED).rect(200, 90, 50, 50, RED), 'red');
  assert.equal(withSquare.found, true); close(withSquare.candidate.center.x, 80.5 / 320, 0.01, 'square ignored');
});

test('a white highlight in the middle: the sample point is a solid red pixel, not the hole', () => {
  const frame = canvas().disk(150, 110, 30, RED).disk(150, 110, 7, WHITE);
  const image = decode(frame.jpeg());
  const centroidPixel = image.data.subarray(((110 * 320) + 150) * 4, ((110 * 320) + 150) * 4 + 3);
  assert.ok(centroidPixel[1] > 200, 'the geometric center really is white');
  const { found, candidate } = findBall(image, 'red');
  assert.equal(found, true);
  close(candidate.center.x, 150.5 / 320, 0.01, 'center still reported');
  const px = Math.floor(candidate.x * 320), py = Math.floor(candidate.y * 240);
  assert.ok(Math.hypot(px - 150, py - 110) > 7 + candidate.sampleHalfPx - 2, 'sample neighborhood (almost) avoids the highlight');
  assert.ok(Math.hypot(px - 150, py - 110) < 30 * 0.6 + 1, 'sample stays inside the ball');
  const [r, g, b] = image.data.subarray((py * 320 + px) * 4, (py * 320 + px) * 4 + 3);
  assert.ok(r > 150 && g < 90 && b < 90, `sample pixel is red: ${r},${g},${b}`);
});

test('a ring-shaped ball (big hole) is rejected rather than sampled on the hole', () => {
  assert.equal(detect(canvas().disk(150, 110, 30, RED).disk(150, 110, 20, WHITE), 'red').found, false);
});

// ---------- snapshot service ----------
function service(fetchImpl, extra = {}) {
  const repository = createRobotRepository();
  repository.saveRobot({ id: 'R1', model: 'M', version: '1', ip: '10.0.0.9' });
  return createBallCandidateService({ repository, cameraPort: 8080, timeoutMs: 300, fetchImpl, ...extra });
}
const jpegResponse = bytes => new Response(bytes, { status: 200, headers: { 'Content-Type': 'image/jpeg' } });

test('the snapshot comes from the fixed robot address and only color is accepted', async () => {
  const urls = [];
  const svc = service(async (url, options) => { urls.push([url, options.redirect]); return jpegResponse(canvas().disk(200, 60, 20, RED).jpeg()); });
  const result = await svc.find('R1', { color: 'red' });
  assert.deepEqual(urls, [['http://10.0.0.9:8080/?action=snapshot', 'manual']]);
  assert.equal(result.found, true); assert.equal(result.robotId, 'R1'); assert.equal(result.color, 'red');
  assert.ok(Date.parse(result.capturedAt));
  await assert.rejects(svc.find('R1', { color: 'purple' }), { code: 'INVALID_COLOR' });
  await assert.rejects(svc.find('R1', { color: 'red', url: 'http://evil/' }), { code: 'INVALID_PARAMS' });
  await assert.rejects(svc.find('R1', { color: 'red', ip: '1.2.3.4' }), { code: 'INVALID_PARAMS' });
  await assert.rejects(svc.find('NOPE', { color: 'red' }), { code: 'ROBOT_NOT_FOUND' });
  assert.equal(urls.length, 1, 'rejected requests fetched nothing');
});

test('network, status, redirect, size, format and decode failures are errors, never a candidate', async () => {
  const cases = [
    ['SNAPSHOT_UNAVAILABLE', async () => { throw new TypeError('fetch failed'); }],
    ['SNAPSHOT_TIMEOUT', (url, { signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)))],
    ['SNAPSHOT_UNAVAILABLE', async () => new Response('nope', { status: 503 })],
    ['SNAPSHOT_UNAVAILABLE', async () => new Response(null, { status: 302, headers: { Location: 'http://elsewhere/' } })],
    ['SNAPSHOT_TOO_LARGE', async () => new Response(Buffer.alloc(10), { status: 200, headers: { 'Content-Length': String(5 * 1024 * 1024) } })],
    ['SNAPSHOT_TOO_LARGE', async () => new Response(new ReadableStream({ pull(c) { c.enqueue(new Uint8Array(1024 * 1024)); } }), { status: 200 })],
    ['SNAPSHOT_INVALID', async () => new Response('<html>camera</html>', { status: 200 })],
    ['SNAPSHOT_INVALID', async () => jpegResponse(Buffer.concat([canvas().jpeg().subarray(0, 300), Buffer.alloc(200)]))]
  ];
  for (const [code, fetchImpl] of cases) await assert.rejects(service(fetchImpl).find('R1', { color: 'red' }), { code }, code);
  // A header that claims 4000 x 4000 pixels is refused before decoding the image data.
  const big = Buffer.from(canvas(16, 16).jpeg());
  const sof = big.indexOf(Buffer.from([0xff, 0xc0]));
  big.writeUInt16BE(4000, sof + 5); big.writeUInt16BE(4000, sof + 7);
  await assert.rejects(service(async () => jpegResponse(big)).find('R1', { color: 'red' }), { code: 'SNAPSHOT_TOO_LARGE' });
});

test('one Find at a time per robot; the next one works after it finishes', async () => {
  let release;
  const svc = service(() => new Promise(resolve => { release = () => resolve(jpegResponse(canvas().disk(100, 100, 20, RED).jpeg())); }), { timeoutMs: 5000 });
  const first = svc.find('R1', { color: 'red' });
  await new Promise(resolve => setImmediate(resolve));
  await assert.rejects(svc.find('R1', { color: 'red' }), { code: 'FIND_IN_PROGRESS' });
  release();
  assert.equal((await first).found, true);
  const again = svc.find('R1', { color: 'red' }); await new Promise(resolve => setImmediate(resolve)); release();
  assert.equal((await again).found, true);
});

// ---------- HTTP endpoint against a mock camera server ----------
async function mockCamera(t, handler) {
  const requests = [];
  const server = http.createServer((request, response) => { requests.push(request.url); handler(request, response); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  return { port: server.address().port, requests };
}
async function gateway(t, cameraPort) {
  const calls = [];
  const app = createApplication({
    config: loadConfig({ PORT: '0', SCAN_INTERVAL_MS: '0', CAMERA_STREAM_PORT: String(cameraPort), SNAPSHOT_TIMEOUT_MS: '1000' }),
    discover: async () => [{ id: 'CAM_ROBOT', model: 'M', version: '1', ip: '127.0.0.1' }],
    callRobot: async (ip, method) => { calls.push(method); return [true, {}, method]; }
  });
  const address = await app.start();
  t.after(() => app.close());
  const base = 'http://127.0.0.1:' + address.port;
  await fetch(base + '/api/discover', { method: 'POST' });
  return { base, calls };
}
const postJson = body => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

test('POST /api/robots/:id/ball-candidate reads one snapshot and sends no robot command', async t => {
  const camera = await mockCamera(t, (request, response) => { response.writeHead(200, { 'Content-Type': 'image/jpeg' }); response.end(canvas(640, 480).disk(480, 330, 40, RED).jpeg()); });
  const { base, calls } = await gateway(t, camera.port);
  const response = await fetch(base + '/api/robots/CAM_ROBOT/ball-candidate', postJson({ color: 'red' }));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.found, true); assert.deepEqual(body.frame, { width: 640, height: 480 });
  close(body.candidate.center.x, 480.5 / 640, 0.01, 'x'); close(body.candidate.center.y, 330.5 / 480, 0.01, 'y');
  assert.deepEqual(camera.requests, [SNAPSHOT_PATH], 'exactly one fixed-path snapshot');
  assert.deepEqual(calls, [], 'no RPC call reached the robot');
  // Validation at the route.
  assert.equal((await fetch(base + '/api/robots/CAM_ROBOT/ball-candidate')).status, 405);
  assert.equal((await (await fetch(base + '/api/robots/CAM_ROBOT/ball-candidate', postJson({ color: 'pink' }))).json()).error.code, 'INVALID_COLOR');
  assert.equal((await (await fetch(base + '/api/robots/CAM_ROBOT/ball-candidate', postJson({ color: 'red', host: 'x' }))).json()).error.code, 'INVALID_PARAMS');
  assert.equal((await fetch(base + '/api/robots/UNKNOWN/ball-candidate', postJson({ color: 'red' }))).status, 404);
  assert.equal((await fetch(base + '/api/robots/CAM_ROBOT/ball-candidate', { method: 'POST', body: '{"color":"red"}' })).status, 415);
  assert.equal(camera.requests.length, 1, 'invalid requests fetched nothing');
});

test('the endpoint reports a missing camera as an error and no match as found: false', async t => {
  let mode = 'error';
  const camera = await mockCamera(t, (request, response) => {
    if (mode === 'error') { response.writeHead(500); response.end(); return; }
    response.writeHead(200, { 'Content-Type': 'image/jpeg' }); response.end(canvas().jpeg());
  });
  const { base } = await gateway(t, camera.port);
  const failed = await fetch(base + '/api/robots/CAM_ROBOT/ball-candidate', postJson({ color: 'red' }));
  assert.equal(failed.status, 502); assert.equal((await failed.json()).error.code, 'SNAPSHOT_UNAVAILABLE');
  mode = 'empty';
  const empty = await (await fetch(base + '/api/robots/CAM_ROBOT/ball-candidate', postJson({ color: 'red' }))).json();
  assert.equal(empty.found, false); assert.equal(empty.reason, 'none'); assert.equal(empty.candidate, undefined);
});
