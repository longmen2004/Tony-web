import { requestApi } from '../ui-core.mjs';

// Mode 2 "Kick ball": how the ball is picked before Apply ball target.
//
//   Manual     press Select ball, then click the ball in the live camera view.
//   Automatic  choose a color, press Find ball: the gateway reads ONE camera snapshot and
//              looks for one round patch of that color (POST /api/robots/:id/ball-candidate).
//
// Both only produce a draft point in state.ballSelection. Nothing here sends a robot
// command: the point reaches the robot only through Apply ball target
// (controls/mode-controller.mjs -> SetPoint(2,[x,y]) + SetThreshold(2,threshold)).
//
// Validity rules:
//   * Select / Find need Mode 2 started with a camera frame (Start may move the head,
//     so nothing picked before Start is kept: pause() in the mode controller clears it).
//   * Method and color change only while Mode 2 is stopped (changing them would not stop
//     a target that already runs on the robot).
//   * Stop, Start, mode change, robot change, disconnect and camera changes clear the
//     draft; a Find reply that arrives after that is ignored (session + token check).
//   * An Automatic candidate expires CANDIDATE_MAX_AGE_MS after it arrived: the ball or
//     the head may have moved since the snapshot.

export const BALL_COLORS = [
  { id: 'red', label: 'Red', swatch: '#d93025' },
  { id: 'green', label: 'Green', swatch: '#2e9d48' },
  { id: 'blue', label: 'Blue', swatch: '#2563eb' }
];
export const CANDIDATE_MAX_AGE_MS = 15000;
const colorIds = BALL_COLORS.map(c => c.id);
export const colorLabel = id => BALL_COLORS.find(c => c.id === id)?.label || id;

// auto.status: idle | finding | found | none | error | expired
const idleAuto = () => ({ status: 'idle', candidate: null, frame: null, message: '', receivedAt: null, demo: false });
export function freshBallSelection({ method = 'manual', color = 'red' } = {}) {
  return { method, color, armed: false, manual: null, auto: idleAuto(), session: 0, token: 0, applied: null };
}
// Forget every point/candidate (keeps the chosen method and color). Bumping the session
// makes any Find still in flight land nowhere.
export function clearBallSelection(selection, { keepApplied = false } = {}) {
  const current = selection || freshBallSelection();
  return { ...current, armed: false, manual: null, auto: idleAuto(), session: current.session + 1, applied: keepApplied ? current.applied : null };
}

const validPoint = point => !!point && [point.x, point.y].every(v => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1);
const fresh = (auto, now) => auto.status === 'found' && Number.isFinite(auto.receivedAt) && now - auto.receivedAt <= CANDIDATE_MAX_AGE_MS;

// The point Apply would send, or null.
export function selectedPoint(selection, now = Date.now()) {
  if (!selection) return null;
  if (selection.method === 'manual') return validPoint(selection.manual) ? { x: selection.manual.x, y: selection.manual.y } : null;
  const candidate = selection.auto.candidate;
  return fresh(selection.auto, now) && validPoint(candidate) ? { x: candidate.x, y: candidate.y } : null;
}

// Camera frame available for Select / Find (the demo has a simulated view instead).
export const frameReady = state => !!state.preview && (state.demo || (!!state.streamUrl && !state.cameraError));

// Why Select / Find cannot be used now, or ''.
export function pickBlocker(state) {
  if (!state.controlRunning) return 'Press Start first. Select and Find work on the live view of the running mode.';
  if (!frameReady(state)) return 'The camera is not showing a frame. Press Reconnect camera.';
  return '';
}
// Why Apply ball target is not available now, or ''.
export function applyBlocker(state, now = Date.now()) {
  const selection = state.ballSelection;
  if (!state.controlRunning) return 'Available after Start.';
  if (state.busy) return 'Another request is in progress.';
  if (selection?.auto?.status === 'finding') return 'Wait for Find ball to finish.';
  if (selection?.method === 'auto' && selection.auto.status === 'found' && !fresh(selection.auto, now)) return 'The candidate is too old. Press Find ball again.';
  if (!selectedPoint(selection, now)) return selection?.method === 'auto' ? 'Press Find ball first.' : 'Select the ball first.';
  return '';
}
// Method / color can change only while Mode 2 is stopped.
export const methodLocked = state => !!(state.controlRunning || state.modeOwned || state.busy);

// The area of an <img object-fit:contain> (or a plain box) that shows the picture.
// rect: the element's box; natural: the picture's pixel size (0 if unknown).
export function contentBox(rect, naturalWidth, naturalHeight) {
  if (!(naturalWidth > 0 && naturalHeight > 0)) return { left: 0, top: 0, width: rect.width, height: rect.height };
  const scale = Math.min(rect.width / naturalWidth, rect.height / naturalHeight);
  const width = naturalWidth * scale, height = naturalHeight * scale;
  return { left: (rect.width - width) / 2, top: (rect.height - height) / 2, width, height };
}
// Click position -> normalized picture coordinates, or null outside the picture (letterbox bars).
export function clickToPoint(rect, naturalWidth, naturalHeight, clientX, clientY) {
  const box = contentBox(rect, naturalWidth, naturalHeight);
  const x = (clientX - rect.left - box.left) / box.width, y = (clientY - rect.top - box.top) / box.height;
  if (!(x >= 0 && x <= 1 && y >= 0 && y <= 1)) return null;
  return { x: Math.round(x * 1000) / 1000, y: Math.round(y * 1000) / 1000 };
}

// The operations. ctx: { state, render, toast, api?, now?, setTimer?, demoCandidate? }.
export function createBallSelection(ctx) {
  const { state, render, toast, api = requestApi, now = () => Date.now(), setTimer = (fn, ms) => setTimeout(fn, ms) } = ctx;
  const selection = () => state.ballSelection || (state.ballSelection = freshBallSelection());
  const update = changes => { state.ballSelection = { ...selection(), ...changes }; };
  const inMode2 = () => state.robotMode === 2;

  function setMethod(method) {
    if (!inMode2() || !['manual', 'auto'].includes(method) || method === selection().method) return false;
    if (methodLocked(state)) { toast('Stop Mode 2 before changing how the ball is picked.'); return false; }
    state.ballSelection = { ...clearBallSelection(selection()), method };
    render(); return true;
  }
  function setColor(color) {
    if (!inMode2() || !colorIds.includes(color) || color === selection().color) return false;
    if (methodLocked(state)) { toast('Stop Mode 2 before changing the ball color.'); return false; }
    state.ballSelection = { ...clearBallSelection(selection()), color };
    render(); return true;
  }
  // Manual: Select ball toggles "waiting for a click on the camera".
  function arm() {
    if (!inMode2() || selection().method !== 'manual') return;
    if (selection().armed) { update({ armed: false }); render(); return; }
    const problem = pickBlocker(state);
    if (problem) { toast(problem); return; }
    update({ armed: true }); render();
  }
  // A click on the picture while armed. Returns true when it was used.
  function pick(point) {
    if (!inMode2() || selection().method !== 'manual' || !selection().armed) return false;
    if (pickBlocker(state) || !validPoint(point)) return false;
    update({ armed: false, manual: { x: point.x, y: point.y, source: 'click' }, applied: null });
    render(); return true;
  }
  // Typed coordinates (Manual): both valid numbers count as a selection.
  function type(x, y) {
    if (!inMode2() || selection().method !== 'manual' || !state.controlRunning) return;
    const point = { x, y };
    update({ manual: validPoint(point) ? { ...point, source: 'typed' } : null, applied: null });
  }
  function clear() { if (inMode2()) { state.ballSelection = clearBallSelection(selection()); render(); } }

  // Automatic: one read-only snapshot search. Never retried or repeated by itself.
  async function find() {
    const current = selection();
    if (!inMode2() || current.method !== 'auto') return;
    if (current.auto.status === 'finding') return;
    const problem = pickBlocker(state);
    if (problem) { toast(problem); return; }
    const token = current.token + 1, session = current.session, epoch = state.epoch, color = current.color;
    update({ token, applied: null, auto: { ...idleAuto(), status: 'finding' } });
    render();
    let auto;
    try {
      const reply = state.demo ? await (ctx.demoCandidate || demoCandidate)(color) : await api(`/api/robots/${encodeURIComponent(state.robot.id)}/ball-candidate`, {
        method: 'POST', timeout: 12000, body: JSON.stringify({ color })
      });
      const point = reply?.candidate;
      if (reply?.found === true && validPoint(point)) auto = { status: 'found', candidate: point, frame: reply.frame || null, message: '', receivedAt: now(), demo: !!reply.demo };
      else if (reply?.found === false) auto = { ...idleAuto(), status: 'none', message: noMatchText(reply, color), frame: reply.frame || null };
      else auto = { ...idleAuto(), status: 'error', message: 'The gateway sent an answer this page does not understand.' };
    } catch (error) {
      auto = { ...idleAuto(), status: 'error', message: `Find ball failed: ${error.message}` };
    }
    // Stopped, restarted, another robot, another method/color, or a newer Find: ignore.
    const latest = selection();
    if (latest.session !== session || latest.token !== token || state.epoch !== epoch || latest.method !== 'auto' || latest.color !== color || !state.controlRunning) return;
    update({ auto });
    if (auto.status === 'found') {
      setTimer(() => {
        const now_ = selection();
        if (now_.session === session && now_.token === token && now_.auto.status === 'found') { update({ auto: { ...idleAuto(), status: 'expired', message: 'The candidate expired. Press Find ball again.' } }); render(); }
      }, CANDIDATE_MAX_AGE_MS + 50);
    }
    render();
  }

  // Apply succeeded: the point is in use on the robot; a new one needs Select / Find again.
  function applied(point) { state.ballSelection = { ...clearBallSelection(selection()), applied: { x: point[0], y: point[1] } }; }
  // Stop / Start / mode change / disconnect / camera change.
  function invalidate() { if (state.ballSelection) state.ballSelection = clearBallSelection(state.ballSelection, { keepApplied: false }); }

  return { setMethod, setColor, arm, pick, type, clear, find, applied, invalidate };
}

export function noMatchText(reply, color) {
  const name = colorLabel(color).toLowerCase();
  if (reply?.reason === 'ambiguous') return `No single ball found: ${reply.count || 'several'} similar ${name} round shapes are in view. Remove the extras or use Manual.`;
  if (reply?.reason === 'no-solid-interior') return `A ${name} shape was found, but it has no solid ${name} area to sample (glare or a hole in the middle). Use Manual or change the lighting.`;
  return `No matching ball found. Nothing round and ${name} enough is in view.`;
}

// Demo workspace: there is no picture, so the candidate is simulated and labelled.
export async function demoCandidate() {
  await new Promise(resolve => setTimeout(resolve, 300));
  const x = Math.round((0.2 + Math.random() * 0.6) * 1000) / 1000, y = Math.round((0.35 + Math.random() * 0.5) * 1000) / 1000;
  return { found: true, demo: true, frame: { width: 640, height: 480 },
    candidate: { x, y, center: { x, y }, bounds: { left: x - 0.05, top: y - 0.066, right: x + 0.05, bottom: y + 0.066 } } };
}
