// Mode 4 "Line following" workflow: Start Mode 4 → Select line (one camera click) → Apply line
// (SetThreshold(4) once, then SetPoint(4) once + read-only GetRGBValue(4) readback), and the cleanup
// lifecycle. Fake command functions and the in-browser demo only; nothing reaches a robot.
import test from 'node:test';
import assert from 'node:assert/strict';
import { control } from '../public/pages/control.mjs';
import { controlCamera } from '../public/components/control-camera.mjs';
import { lineFollowingGuide, lineOverlay } from '../public/components/line-following.mjs';
import { createDemo } from '../public/demo.mjs';
import { createModeController } from '../public/controls/mode-controller.mjs';
import { createRecoveryMonitor, APPROVAL_METHODS } from '../public/controls/recovery-monitor.mjs';
import { clickToPoint, freshBallSelection } from '../public/controls/ball-selection.mjs';
import {
  createLineSelection, freshLineSelection, lineApplyBlocker, lineSelectBlocker, parseThreshold, uncertainWrite, DEFAULT_THRESHOLD
} from '../public/controls/line-selection.mjs';

const text = html => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const WRITES = ['SetPoint', 'SetThreshold'];
// The gateway's error for a write that was sent but failed (robot "E04" / RPC timeout).
const uncertain = (code = 'ROBOT_REJECTED') => Object.assign(new Error('Robot rejected'), { code, details: { reason: 'E04 - Operation timeout!', outcomeUnknown: true } });
// A failure before anything reached the robot (e.g. the gateway lock).
const refused = () => Object.assign(new Error('Another command request is still running for this robot'), { code: 'ROBOT_BUSY' });

function pageState(extra = {}) {
  const demo = createDemo();
  return { demo: true, robot: demo.robot, hardware: demo.hardware, catalog: [], positions: [], busy: false,
    recovery: { enabled: true, supported_modes: [1, 2, 3, 4] }, page: 'control', robotMode: 4, controlMethod: 'pc', controlRunning: false,
    lineSelection: freshLineSelection(), ballSelection: freshBallSelection(), ...extra };
}

// A runWrite like app.js: refuses while busy (unless stop), bumps a revision, guard() detects replacement.
function fakeRunWrite(state, log = []) {
  return async (label, task, { stop = false } = {}) => {
    if (state.busy && !stop) { log.push(['refused', label]); return; }
    const revision = ++state.revision; state.busy = true;
    const guard = () => { if (revision !== state.revision) throw Object.assign(new Error('cancelled'), { code: 'COMMAND_CANCELLED' }); };
    try { await task(guard); guard(); log.push(['ok', label]); } catch (error) { log.push(['error', label, error.code || error.message]); }
    finally { if (revision === state.revision) state.busy = false; }
  };
}

// Line selection with a scripted robot. reply(method, params, n) may return or throw.
function lineHarness({ reply = () => [], state: extra = {}, tries = 4 } = {}) {
  const state = pageState({ controlRunning: true, modeOwned: true, preview: true, revision: 0, ...extra });
  const calls = [], toasts = [], sleeps = [], log = [];
  const counts = {};
  const command = async (method, params) => {
    calls.push([method, params]); counts[method] = (counts[method] || 0) + 1;
    return reply(method, params, counts[method]);
  };
  const line = createLineSelection({ state, render: () => {}, toast: (t, tone) => toasts.push([t, tone]), command,
    runWrite: fakeRunWrite(state, log), sleep: async ms => { sleeps.push(ms); }, tries, interval: 400 });
  return { state, line, calls, toasts, sleeps, log, writes: () => calls.filter(([m]) => WRITES.includes(m)), reads: () => calls.filter(([m]) => m === 'GetRGBValue') };
}
const select = (h, point = { x: .5, y: .75 }) => { h.line.arm(); assert.equal(h.line.pick(point), true); };

// ---------- Panel: ordered workflow ----------

test('Mode 4 panel shows the ordered workflow: Start Mode 4 → Select line → Apply / Clear / Stop', () => {
  const html = lineFollowingGuide(pageState());
  const order = ['data-op="mode-start"', 'data-op="line-select"', 'data-op="line-clear"', 'id="line-threshold"', 'data-op="line-apply"', 'data-op="mode-stop"'];
  const positions = order.map(needle => html.indexOf(needle));
  positions.forEach((at, i) => assert.ok(at > 0, order[i]));
  assert.deepEqual([...positions].sort((a, b) => a - b), positions, 'controls appear in workflow order');
  const words = text(html);
  assert.match(words, /1 Start Mode 4 Opens Mode 4 camera processing and waits for line selection\. The robot does not walk yet/);
  assert.match(words, /2 Select the line/);
  assert.match(words, /3 Apply line and start following/);
  assert.match(html, /data-op="mode-start"[^>]*>.*Start Mode 4<\/button>/);
  assert.match(html, />Select line<\/button>/);
  assert.match(html, />Apply line and start following<\/button>/);
  assert.match(html, />Clear \/ choose again<\/button>/);
  assert.match(html, /id="line-threshold" type="number" min="0" max="1" step="\.01" value="0\.3"/);
  assert.equal(DEFAULT_THRESHOLD, 0.3);
});

test('before Start: Select and Apply are disabled and the status says Start only opens Mode 4', () => {
  const html = lineFollowingGuide(pageState());
  assert.match(html, /data-op="mode-start"(?![^>]*disabled)/, 'Start Mode 4 available');
  assert.match(html, /data-op="line-select"[^>]*disabled/);
  assert.match(html, /data-op="line-apply"[^>]*disabled/);
  assert.match(html, /id="line-threshold"[^>]*disabled/);
  assert.match(text(html), /Start only opens Mode 4 camera processing and waits for line selection; the robot does not walk yet/);
  assert.match(text(html), /Available after Start Mode 4/);
});

test('the panel Start and the global Start are the same operation and both lock while running or busy', () => {
  const count = html => html.split('data-op="mode-start"').length - 1;
  const ready = control(pageState());
  assert.equal(count(ready), 2, 'global Start + Start Mode 4');
  for (const html of [control(pageState({ controlRunning: true })), control(pageState({ busy: true }))]) {
    assert.equal((html.match(/data-op="mode-start"[^>]*disabled/g) || []).length, 2, 'both disabled');
  }
  assert.match(lineFollowingGuide(pageState({ controlRunning: true })), />.*Mode 4 started<\/button>/);
});

test('Start is issued once even when both Start buttons are pressed', async () => {
  const state = pageState({ revision: 0, programStatus: null });
  const calls = [];
  const controller = createModeController({ state, command: async (method, params) => { calls.push([method, params]); return []; },
    runWrite: fakeRunWrite(state), render: () => {}, toast: () => {}, openEditor: () => {},
    releaseBody: () => {}, stopHead: () => {}, centerHead: async () => {}, startHeartbeat: () => {}, stopHeartbeat: () => {} });
  await Promise.all([controller.operation('mode-start'), controller.operation('mode-start')]);
  await controller.operation('mode-start'); // already running: nothing
  assert.deepEqual(calls.filter(([m]) => m === 'LoadFunc'), [['LoadFunc', [4]]]);
  assert.equal(calls.filter(([m]) => m === 'StartFunc').length, 1);
  assert.equal(calls.filter(([m]) => WRITES.includes(m)).length, 0, 'Start never sends a line target');
  assert.equal(state.controlRunning, true);
});

test('the Start toast for Mode 4 says it only opens Mode 4 and waits for line selection', async () => {
  const state = pageState({ revision: 0 });
  let message = '';
  const controller = createModeController({ state, command: async () => [],
    runWrite: async (label, task, opts) => { await task(() => {}); message = opts.message; },
    render: () => {}, toast: () => {}, openEditor: () => {}, releaseBody: () => {}, stopHead: () => {}, centerHead: async () => {}, startHeartbeat: () => {}, stopHeartbeat: () => {} });
  await controller.start();
  assert.match(message, /Mode 4 started\. It only opens camera processing and waits for line selection; the robot does not walk yet/);
  state.controlRunning = false; state.robotMode = 5;
  await controller.start();
  assert.equal(message, 'Mode started. The camera shows its output.', 'other modes keep their message');
});

// ---------- Select line: one click, letterbox mapping, marker ----------

test('a click maps through object-fit:contain to normalized coordinates; letterbox clicks are ignored', () => {
  // 800 × 400 box showing a 640 × 480 picture: 533.33 px wide, centred (133.33 px bars).
  const rect = { left: 100, top: 50, width: 800, height: 400 };
  assert.deepEqual(clickToPoint(rect, 640, 480, 100 + 400, 50 + 200), { x: .5, y: .5 });
  assert.deepEqual(clickToPoint(rect, 640, 480, 100 + 133.333 + 533.333 * .25, 50 + 400 * .8), { x: .25, y: .8 });
  assert.equal(clickToPoint(rect, 640, 480, 100 + 60, 50 + 200), null, 'left bar');
  assert.equal(clickToPoint(rect, 640, 480, 100 + 780, 50 + 200), null, 'right bar');
  // No picture size (demo placeholder): the whole box is the picture.
  assert.deepEqual(clickToPoint(rect, 0, 0, 100 + 200, 50 + 100), { x: .25, y: .25 });
});

test('Select line arms exactly one click, shows the marker and X/Y, and sends nothing', () => {
  const h = lineHarness();
  h.line.arm();
  assert.equal(h.state.lineSelection.armed, true);
  assert.match(controlCamera(h.state), /control-camera-view selecting/);
  assert.match(lineOverlay(h.state), /Click the line/);
  assert.equal(h.line.pick({ x: .4, y: .7 }), true);
  assert.equal(h.line.pick({ x: .9, y: .1 }), false, 'a second click is ignored: one click per Select');
  assert.deepEqual(h.state.lineSelection.draft, { x: .4, y: .7 });
  assert.equal(h.state.lineSelection.armed, false);
  const overlay = lineOverlay(h.state);
  assert.match(overlay, /data-line-overlay/);
  assert.match(overlay, /class="ball-marker line-marker" style="left:40\.00%;top:70\.00%"/);
  assert.match(overlay, /Line point X 0\.40 · Y 0\.70/);
  const panel = lineFollowingGuide(h.state);
  assert.match(text(panel), /Selected point: X 0\.40 · Y 0\.70/);
  assert.match(text(panel), /Nothing is sent yet: press Apply line and start following/);
  assert.match(panel, /data-op="line-apply"(?![^>]*disabled)/, 'Apply enabled once a point is selected');
  assert.equal(h.calls.length, 0, 'selecting never talks to the robot');
  assert.deepEqual(h.state.ballSelection, freshBallSelection(), 'Mode 2 ball state untouched');
  assert.equal(lineOverlay({ ...h.state, robotMode: 2 }), '', 'no line marker in other modes');
});

test('Select line needs Mode 4 started and a camera frame', () => {
  for (const [extra, reason] of [
    [{ controlRunning: false }, /Press Start Mode 4 first/],
    [{ preview: false }, /camera is not showing a frame/],
    [{ demo: false, streamUrl: null }, /camera is not showing a frame/],
    [{ demo: false, streamUrl: 'http://x/stream', cameraError: true }, /camera is not showing a frame/],
    [{ recoveryLock: true }, /fall recovery/]
  ]) {
    const h = lineHarness({ state: extra });
    assert.match(lineSelectBlocker(h.state), reason);
    h.line.arm();
    assert.equal(h.state.lineSelection.armed, false, String(reason));
    assert.equal(h.line.pick({ x: .5, y: .5 }), false);
    assert.equal(h.state.lineSelection.draft, null);
  }
  assert.equal(lineSelectBlocker(lineHarness({ state: { demo: false, streamUrl: 'http://x/stream' } }).state), '', 'real frame is enough');
});

// ---------- Apply: exact writes, prerequisites ----------

test('Apply sends SetThreshold(4,threshold) once, then SetPoint(4,[x,y]) once, then reads the colour', async () => {
  const h = lineHarness({ reply: method => method === 'GetRGBValue' ? [40, 42, 50] : [] });
  select(h, { x: .41, y: .77 });
  h.line.setThreshold('0.45');
  await h.line.apply();
  assert.deepEqual(h.writes(), [['SetThreshold', [4, .45]], ['SetPoint', [4, [.41, .77]]]], 'threshold first, then point');
  assert.deepEqual(h.calls.map(([m]) => m), ['SetThreshold', 'SetPoint', 'GetRGBValue'], 'stops reading once confirmed');
  const s = h.state.lineSelection;
  assert.equal(s.result.status, 'confirmed');
  assert.deepEqual(s.applied, { x: .41, y: .77, threshold: .45, rgb: [40, 42, 50] });
  assert.equal(s.draft, null); assert.equal(s.applying, false);
  const panel = lineFollowingGuide(h.state);
  assert.match(text(panel), /Confirmed: the robot reports line colour RGB 40, 42, 50\. Line following is active/);
  assert.match(text(panel), /Following line colour RGB 40, 42, 50 · point X 0\.41 · Y 0\.77 · threshold 0\.45/);
  assert.equal(h.state.busy, false);
});

test('the default threshold is 0.30 and invalid thresholds block Apply without any request', async () => {
  const ok = lineHarness({ reply: method => method === 'GetRGBValue' ? [1, 2, 3] : [] });
  select(ok); await ok.line.apply();
  assert.deepEqual(ok.writes()[0], ['SetThreshold', [4, .3]]);
  for (const bad of ['1.5', '-0.1', '', 'abc']) {
    const h = lineHarness();
    select(h); h.line.setThreshold(bad);
    assert.match(lineApplyBlocker(h.state), /threshold must be a number from 0 to 1/);
    await h.line.apply();
    assert.equal(h.calls.length, 0, `threshold ${JSON.stringify(bad)}`);
  }
  assert.equal(parseThreshold('0'), 0); assert.equal(parseThreshold('1'), 1); assert.equal(parseThreshold(' 0.3 '), .3);
});

test('Apply is not possible before its prerequisites (Mode 4 running, point selected, not busy / recovering)', async () => {
  const cases = [
    [{ controlRunning: false }, /Available after Start Mode 4/, false],
    [{}, /Press Select line/, false],
    [{ busy: true }, /Another request is in progress/, true],
    [{ recoveryLock: true }, /fall recovery/, true]
  ];
  for (const [extra, reason, withPoint] of cases) {
    const h = lineHarness();
    if (withPoint) select(h);
    Object.assign(h.state, extra);
    assert.match(lineApplyBlocker(h.state), reason);
    assert.match(lineFollowingGuide(h.state), /data-op="line-apply"[^>]*disabled/);
    await h.line.apply();
    assert.equal(h.calls.length, 0, String(reason));
  }
  // Another mode: Apply does nothing even with a leftover draft.
  const other = lineHarness(); select(other); other.state.robotMode = 5;
  await other.line.apply();
  assert.equal(other.calls.length, 0);
});

// ---------- Uncertain writes: readback reconciliation, never retried ----------

test('SetPoint / SetThreshold timeouts are reconciled by GetRGBValue readback and never retried', async () => {
  const h = lineHarness({ reply: (method, params, n) => {
    if (WRITES.includes(method)) throw uncertain();
    return n < 3 ? [] : [12, 200, 30];
  } });
  select(h); await h.line.apply();
  assert.deepEqual(h.writes(), [['SetThreshold', [4, .3]], ['SetPoint', [4, [.5, .75]]]], 'each write exactly once, threshold first');
  assert.equal(h.reads().length, 3);
  assert.ok(h.reads().every(([, params]) => params[0] === 4));
  assert.deepEqual(h.sleeps, [400, 400]);
  assert.equal(h.state.lineSelection.result.status, 'confirmed');
  assert.match(h.state.lineSelection.result.message, /RGB 12, 200, 30/);
  assert.match(h.state.lineSelection.result.message, /sent once without a confirmed reply.*not sent again/);
  assert.deepEqual(h.state.lineSelection.applied.rgb, [12, 200, 30]);
});

test('no colour after the readback window: unknown / not applied, choose again; nothing is resent', async () => {
  const h = lineHarness({ tries: 5, reply: method => { if (method === 'SetPoint') throw uncertain('ROBOT_TIMEOUT'); return []; } });
  select(h); await h.line.apply();
  assert.equal(h.writes().filter(([m]) => m === 'SetPoint').length, 1);
  assert.equal(h.writes().filter(([m]) => m === 'SetThreshold').length, 1);
  assert.deepEqual(h.writes().map(([m]) => m), ['SetThreshold', 'SetPoint']);
  assert.equal(h.reads().length, 5, 'bounded read-only checks');
  const s = h.state.lineSelection;
  assert.equal(s.result.status, 'unknown');
  assert.equal(s.applied, null, 'never claims a line is applied');
  assert.equal(s.draft, null, 'choose again');
  assert.match(s.result.message, /Not confirmed: the robot reported no line colour after 5 checks.*does not walk.*Nothing was sent again.*choose again/);
  assert.match(text(lineFollowingGuide(h.state)), /Not confirmed/);
  assert.ok(!/Following line colour/.test(lineFollowingGuide(h.state)));
  assert.ok(h.toasts.some(([t, tone]) => /Not confirmed/.test(t) && tone === 'error'));
});

test('failed reads count as no colour; a timeout in the browser also counts as uncertain', async () => {
  const h = lineHarness({ tries: 3, reply: method => {
    if (method === 'SetPoint') throw Object.assign(new Error('timed out'), { name: 'TimeoutError' });
    if (method === 'GetRGBValue') throw new Error('read failed');
    return [];
  } });
  select(h); await h.line.apply();
  assert.deepEqual(h.calls.map(([m]) => m), ['SetThreshold', 'SetPoint', 'GetRGBValue', 'GetRGBValue', 'GetRGBValue']);
  assert.equal(h.state.lineSelection.result.status, 'unknown');
  assert.equal(uncertainWrite(uncertain()), true);
  assert.equal(uncertainWrite(refused()), false);
});

test('a certain refusal of SetThreshold: not applied, SetPoint not sent, no readback, no retry', async () => {
  const h = lineHarness({ reply: method => { if (method === 'SetThreshold') throw refused(); return [9, 9, 9]; } });
  select(h); await h.line.apply();
  assert.deepEqual(h.calls, [['SetThreshold', [4, .3]]], 'only the threshold was attempted');
  const s = h.state.lineSelection;
  assert.equal(s.result.status, 'refused');
  assert.match(s.result.message, /Not applied: Another command request is still running.*line point was not sent.*choose again/);
  assert.equal(s.applied, null);
  assert.equal(s.draft, null, 'the user is asked to choose again');
  assert.match(text(lineFollowingGuide(h.state)), /Not applied/);
  assert.match(lineFollowingGuide(h.state), /data-op="line-apply"[^>]*disabled/, 'no one-click re-apply of the same request');
});

test('a certain refusal of SetThreshold keeps the line the robot already confirmed', async () => {
  let refuse = false;
  const h = lineHarness({ reply: method => { if (method === 'SetThreshold' && refuse) throw refused(); return method === 'GetRGBValue' ? [5, 6, 7] : []; } });
  select(h); await h.line.apply();
  assert.equal(h.state.lineSelection.result.status, 'confirmed');
  refuse = true; h.calls.length = 0;
  select(h, { x: .2, y: .9 }); await h.line.apply();
  assert.deepEqual(h.calls.map(([m]) => m), ['SetThreshold']);
  assert.equal(h.state.lineSelection.result.status, 'refused');
  assert.deepEqual(h.state.lineSelection.applied.rgb, [5, 6, 7], 'nothing changed on the robot');
});

test('an uncertain SetThreshold (sent, no reply) still sends SetPoint once and keeps the uncertainty in the message', async () => {
  const h = lineHarness({ reply: (method, params, n) => {
    if (method === 'SetThreshold') throw uncertain();
    return method === 'GetRGBValue' ? (n < 2 ? [] : [7, 8, 9]) : [];
  } });
  select(h); await h.line.apply();
  assert.deepEqual(h.writes(), [['SetThreshold', [4, .3]], ['SetPoint', [4, [.5, .75]]]], 'each write exactly once, threshold first');
  assert.equal(h.reads().length, 2);
  assert.equal(h.state.lineSelection.result.status, 'confirmed');
  assert.match(h.state.lineSelection.result.message, /Threshold 0\.30 was sent once without a confirmed reply.*not sent again.*not confirmed/);
  // The same uncertainty is kept when no colour appears.
  const u = lineHarness({ tries: 3, reply: method => { if (method === 'SetThreshold') throw uncertain('ROBOT_TIMEOUT'); return []; } });
  select(u); await u.line.apply();
  assert.deepEqual(u.calls.map(([m]) => m), ['SetThreshold', 'SetPoint', 'GetRGBValue', 'GetRGBValue', 'GetRGBValue']);
  assert.equal(u.state.lineSelection.result.status, 'unknown');
  assert.equal(u.state.lineSelection.applied, null);
  assert.match(u.state.lineSelection.result.message, /Not confirmed.*Threshold 0\.30 was sent once without a confirmed reply.*not confirmed.*choose again/);
});

test('a certain refusal of SetPoint after the threshold: not applied, no readback, no retry', async () => {
  const h = lineHarness({ reply: method => { if (method === 'SetPoint') throw refused(); return [9, 9, 9]; } });
  select(h); await h.line.apply();
  assert.deepEqual(h.calls, [['SetThreshold', [4, .3]], ['SetPoint', [4, [.5, .75]]]]);
  const s = h.state.lineSelection;
  assert.equal(s.result.status, 'refused');
  assert.match(s.result.message, /Not applied: Another command request is still running.*line point was not sent.*Threshold 0\.30 was sent once.*choose again/);
  assert.equal(s.draft, null, 'the user is asked to choose again');
  assert.match(text(lineFollowingGuide(h.state)), /Not applied/);
  assert.match(lineFollowingGuide(h.state), /data-op="line-apply"[^>]*disabled/, 'no one-click re-apply of the same request');
});

// ---------- Cleanup lifecycle ----------

function controllerWithLine(extra = {}) {
  const h = lineHarness({ reply: method => method === 'GetRGBValue' ? [5, 6, 7] : [], state: extra });
  const controller = createModeController({ state: h.state, command: async () => [], runWrite: fakeRunWrite(h.state),
    render: () => {}, toast: () => {}, openEditor: (t, html, submit) => submit(), closeEditor: () => {},
    releaseBody: () => {}, stopHead: () => {}, centerHead: async () => {}, startHeartbeat: () => {}, stopHeartbeat: () => {},
    invalidateLine: () => h.line.invalidate() });
  return { ...h, controller };
}
async function appliedAndDrafted(h) {
  select(h); await h.line.apply();
  assert.equal(h.state.lineSelection.result.status, 'confirmed');
  select(h, { x: .2, y: .9 });
}

test('Stop, mode change, Reset, Restart, Reboot and Start clear the Mode 4 draft and applied line', async () => {
  for (const action of ['stop', 'select', 'reset', 'restart', 'reboot', 'start']) {
    const h = controllerWithLine();
    await appliedAndDrafted(h);
    if (action === 'stop') await h.controller.stop();
    if (action === 'select') await h.controller.select(5);
    if (action === 'reset') await h.controller.reset();
    if (action === 'restart') await h.controller.operation('confirm-restart');
    if (action === 'reboot') await h.controller.operation('confirm-reboot');
    if (action === 'start') { h.state.controlRunning = false; await h.controller.start(); }
    const s = h.state.lineSelection;
    assert.equal(s.draft, null, action); assert.equal(s.applied, null, action);
    assert.equal(s.result, null, action); assert.equal(s.armed, false, action);
  }
});

for (const [waitOn, expected] of [['SetThreshold', ['SetThreshold']], ['SetPoint', ['SetThreshold', 'SetPoint']]]) {
  test(`Stop while Apply waits on ${waitOn} cancels it: no result is shown and nothing more is sent`, async () => {
    let release;
    const h = controllerWithLine();
    const line = createLineSelection({ state: h.state, render: () => {}, toast: t => h.toasts.push([t]), runWrite: fakeRunWrite(h.state),
      sleep: async () => {}, tries: 3,
      command: async (method, params) => { h.calls.push([method, params]); if (method === waitOn) await new Promise(r => { release = r; }); return []; } });
    select({ line, state: h.state });
    const pending = line.apply();
    await new Promise(r => setTimeout(r, 0));
    assert.equal(h.state.lineSelection.applying, true);
    await h.controller.stop(); // pause() → invalidateLine clears the same state.lineSelection
    release();
    await pending;
    assert.deepEqual(h.calls.map(([m]) => m), expected, 'no SetPoint after a pending threshold, no readback after Stop');
    assert.equal(h.state.lineSelection.result, null);
    assert.equal(h.state.lineSelection.applying, false);
    assert.equal(h.toasts.length, 0);
  });
}

test('camera change drops the draft but keeps the line the robot confirmed; disconnect-style invalidate clears all', async () => {
  const h = lineHarness({ reply: method => method === 'GetRGBValue' ? [5, 6, 7] : [] });
  await appliedAndDrafted(h);
  h.line.cameraChanged();
  assert.equal(h.state.lineSelection.draft, null);
  assert.deepEqual(h.state.lineSelection.applied.rgb, [5, 6, 7]);
  h.line.invalidate();
  assert.equal(h.state.lineSelection.applied, null);
  // Clear / choose again drops only the draft.
  const c = lineHarness({ reply: method => method === 'GetRGBValue' ? [5, 6, 7] : [] });
  await appliedAndDrafted(c);
  c.line.clear();
  assert.equal(c.state.lineSelection.draft, null);
  assert.deepEqual(c.state.lineSelection.applied.rgb, [5, 6, 7], 'the robot keeps following until Stop');
});

// Fall recovery: Continue keeps the Pi-preserved colour but drops the draft; Stay stopped clears.
const ID = '44444444444444444444444444444444';
const pi = (phase, extra = {}) => ({ enabled: true, phase, recovering: false, last_error: null, supported_modes: [1, 2, 3, 4],
  recovery_mode: 4, recovery_id: ['monitoring'].includes(phase) ? null : ID, attempt: 1, max_attempts: 3,
  awaiting_approval: phase === 'awaiting_approval', controls_held: phase !== 'monitoring', requires_fresh_input: true, last_decision: null, ...extra });

function recoveryWithLine(reply) {
  const h = lineHarness({ reply: method => method === 'GetRGBValue' ? [5, 6, 7] : [] });
  const monitor = createRecoveryMonitor({ state: h.state, render: () => {}, toast: () => {}, releaseInputs: () => {},
    command: async method => reply(method),
    approved: mode => { if (mode === 4) h.line.recoveryContinued(); },
    markStopped: () => { h.state.controlRunning = false; h.state.modeOwned = false; h.line.invalidate(); } });
  return { ...h, monitor };
}

test('recovery Continue keeps the Pi-preserved line colour, drops the draft marker and blocks Apply until recovered', async () => {
  const h = recoveryWithLine(method => method === APPROVAL_METHODS.approve ? pi('monitoring', { last_decision: { recovery_id: ID, decision: 'approved', time: 1 } }) : null);
  await appliedAndDrafted(h);
  h.line.arm();
  h.state.recovery = pi('awaiting_approval'); h.monitor.apply(h.state.recovery);
  assert.equal(h.state.recoveryLock, true);
  assert.match(lineApplyBlocker(h.state), /fall recovery/);
  assert.match(lineSelectBlocker(h.state), /fall recovery/);
  await h.monitor.approve();
  const s = h.state.lineSelection;
  assert.equal(s.draft, null, 'draft from the pre-fall picture dropped');
  assert.equal(s.armed, false);
  assert.deepEqual(s.applied.rgb, [5, 6, 7], 'the colour the Pi preserved stays shown');
  assert.equal(lineOverlay(h.state), '', 'no stale marker on the fresh frame');
  assert.equal(h.writes().length, 2, 'Continue sends no line target');
});

test('recovery Stay stopped clears the Mode 4 line state', async () => {
  const h = recoveryWithLine(method => method === APPROVAL_METHODS.decline ? pi('cancelled', { last_decision: { recovery_id: ID, decision: 'declined', time: 1 } }) : null);
  await appliedAndDrafted(h);
  h.state.recovery = pi('awaiting_approval'); h.monitor.apply(h.state.recovery);
  await h.monitor.decline();
  assert.equal(h.state.controlRunning, false);
  assert.equal(h.state.lineSelection.applied, null);
  assert.equal(h.state.lineSelection.draft, null);
});

// ---------- Demo workspace ----------

test('demo: SetPoint(4) while Mode 4 runs gives a colour readback; Stop clears it; other modes unchanged', async () => {
  const demo = createDemo();
  assert.deepEqual(await demo.command('GetRGBValue', [4]), []);
  await demo.command('LoadFunc', [4]); await demo.command('StartFunc');
  assert.deepEqual(await demo.command('GetRGBValue', [4]), [], 'Start alone picks no line');
  await demo.command('SetPoint', [4, [.5, .7]]); await demo.command('SetThreshold', [4, .3]);
  const rgb = await demo.command('GetRGBValue', [4]);
  assert.equal(rgb.length, 3);
  assert.deepEqual(await demo.command('GetRGBValue', [2]), [], 'Mode 2 demo reply unchanged');
  await demo.command('StopFunc');
  assert.deepEqual(await demo.command('GetRGBValue', [4]), []);
});
