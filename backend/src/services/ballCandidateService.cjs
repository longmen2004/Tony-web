const jpeg = require('jpeg-js');
const { AppError } = require('../domain/errors.cjs');
const { findBall, isColorName } = require('../vision/ballDetector.cjs');

// Read-only "Find ball" for Mode 2 Automatic selection.
//
// One JPEG snapshot from the selected robot's own camera server, decoded here and
// searched for a ball of the chosen color (vision/ballDetector.cjs). Nothing is sent to
// the robot's RPC API, nothing moves, the movement write lock is not touched and there
// is no polling: one request = one snapshot. The frame never leaves this computer.
//
// The address is fixed: http://<robot IP from discovery>:<camera port>/?action=snapshot
// (the robot's MJPEG server, the same host and port as its /?action=stream). The client
// only chooses the robot ID and a color name; it cannot choose a URL, host or port.
const SNAPSHOT_PATH = '/?action=snapshot';
const MAX_SNAPSHOT_BYTES = 4 * 1024 * 1024;
const MAX_MEGAPIXELS = 2.1; // up to 1920 x 1080
const MAX_DECODE_MB = 64;

function snapshotUrl(ip, port) {
  return 'http://' + ip + ':' + port + SNAPSHOT_PATH;
}

// Bounded body read: aborts as soon as the size limit is passed.
async function readLimited(response, limit) {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > limit) throw new AppError('SNAPSHOT_TOO_LARGE', 'The camera snapshot is larger than ' + Math.round(limit / 1048576) + ' MB', 502);
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > limit) throw new AppError('SNAPSHOT_TOO_LARGE', 'The camera snapshot is larger than ' + Math.round(limit / 1048576) + ' MB', 502);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function createBallCandidateService({ repository, cameraPort = 8080, timeoutMs = 4000, fetchImpl = fetch, now = Date.now, decode = jpeg.decode }) {
  const inFlight = new Set();

  async function fetchSnapshot(robot) {
    const url = snapshotUrl(robot.ip, cameraPort);
    let response;
    try {
      // No redirects: a 3xx is reported as unavailable, never followed elsewhere.
      response = await fetchImpl(url, { redirect: 'manual', signal: AbortSignal.timeout(timeoutMs), headers: { Accept: 'image/jpeg' } });
    } catch (error) {
      if (error.name === 'TimeoutError' || error.name === 'AbortError') throw new AppError('SNAPSHOT_TIMEOUT', 'The camera did not send a snapshot within ' + (timeoutMs / 1000) + ' s', 504);
      throw new AppError('SNAPSHOT_UNAVAILABLE', 'The camera snapshot could not be read. Is the camera open (mode started)?', 502);
    }
    try {
      if (response.status !== 200) throw new AppError('SNAPSHOT_UNAVAILABLE', 'The camera answered ' + response.status + ' instead of a snapshot', 502, { status: response.status });
      return await readLimited(response, MAX_SNAPSHOT_BYTES);
    } catch (error) {
      if (error instanceof AppError) throw error;
      if (error.name === 'TimeoutError' || error.name === 'AbortError') throw new AppError('SNAPSHOT_TIMEOUT', 'The camera did not send a snapshot within ' + (timeoutMs / 1000) + ' s', 504);
      throw new AppError('SNAPSHOT_UNAVAILABLE', 'The camera snapshot was interrupted', 502);
    } finally {
      response.body?.cancel?.().catch?.(() => {});
    }
  }

  function decodeJpeg(bytes) {
    if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) throw new AppError('SNAPSHOT_INVALID', 'The camera did not send a JPEG image', 502);
    let image;
    try {
      image = decode(bytes, { useTArray: true, formatAsRGBA: true, tolerantDecoding: false, maxResolutionInMP: MAX_MEGAPIXELS, maxMemoryUsageInMB: MAX_DECODE_MB });
    } catch (error) {
      if (/maxResolutionInMP|maxMemoryUsageInMB/.test(String(error?.message))) throw new AppError('SNAPSHOT_TOO_LARGE', 'The camera image is larger than 1920 × 1080', 502);
      throw new AppError('SNAPSHOT_INVALID', 'The camera image could not be decoded', 502);
    }
    if (!image || !Number.isInteger(image.width) || !Number.isInteger(image.height) || image.width < 8 || image.height < 8 ||
      image.width * image.height > MAX_MEGAPIXELS * 1e6 || !image.data || image.data.length < image.width * image.height * 4) {
      throw new AppError('SNAPSHOT_INVALID', 'The camera image has invalid dimensions', 502);
    }
    return image;
  }

  // body: { color }. Returns the detector result plus the frame time.
  async function find(robotId, body) {
    if (!body || Object.keys(body).some(key => key !== 'color')) throw new AppError('INVALID_PARAMS', 'Only color is accepted');
    if (!isColorName(body.color)) throw new AppError('INVALID_COLOR', 'Choose red, green or blue');
    const robot = repository.requireRobot(robotId);
    if (!robot.ip) throw new AppError('ROBOT_STALE', 'The robot has no current address; run discovery again', 503);
    if (inFlight.has(robotId)) throw new AppError('FIND_IN_PROGRESS', 'A Find ball request is already running for this robot', 409);
    inFlight.add(robotId);
    try {
      const bytes = await fetchSnapshot(robot);
      const capturedAt = new Date(now()).toISOString();
      const image = decodeJpeg(bytes);
      const result = findBall(image, body.color);
      return { robotId, color: body.color, capturedAt, ...result };
    } finally { inFlight.delete(robotId); }
  }

  async function snapshot(robotId) {
    const robot = repository.requireRobot(robotId);
    if (!robot.ip) throw new AppError('ROBOT_STALE', 'The robot has no current address; run discovery again', 503);
    const bytes = await fetchSnapshot(robot);
    if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
      throw new AppError('SNAPSHOT_INVALID', 'The camera did not send a JPEG image', 502);
    }
    return bytes;
  }

  return { find, snapshot };
}

module.exports = { createBallCandidateService, snapshotUrl, SNAPSHOT_PATH, MAX_SNAPSHOT_BYTES };
