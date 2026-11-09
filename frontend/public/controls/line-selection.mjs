import { frameReady } from './ball-selection.mjs';

// Mode 4 "Line following": choosing the line colour and starting the follow.
// Separate from the Mode 2 ball selection (state.ballSelection); this owns state.lineSelection.
//
// Workflow on the Control page (components/line-following.mjs renders it):
//   1. Start Mode 4        the existing mode-start operation (controls/mode-controller.mjs).
//                          VisualPatrol starts camera processing but does NOT walk: it has no
//                          line colour yet.
//   2. Select line         arms exactly ONE click on the visible camera picture. app.js maps the
//                          click through object-fit:contain (clickToPoint) to normalized [x, y].
//                          This is a draft only; nothing is sent.
//   3. Apply line          SetThreshold(4,threshold) ONCE, then SetPoint(4,[x,y]) ONCE, then
//                          read-only GetRGBValue(4) checks. The threshold goes first so no new
//                          line target is active while the threshold write is uncertain; a
//                          certainly refused threshold means SetPoint is not sent. Line
//                          following begins on the robot as soon as it has a colour.
//
// Pi contract (Functions/VisualPatrol.py + RPCServer.py, inspected, not changed):
//   * set_point / set_threshold return None, so runbymainth reports a failure ("E04") after
//     about 2 s even when the value WAS applied. The gateway marks a failed write that was sent
//     as details.outcomeUnknown. Such a write is uncertain: it is never sent again.
//   * set_point clears target_color and arms a ColorPicker; the next camera frame samples the
//     colour. GetRGBValue(4) returns that colour ([r, g, b]) or [] when there is none.
//     A reported colour is therefore the readback that the line was applied.
//   * The threshold is not reported back by the robot.
//   * Stop / exit clear target_color. Fall recovery keeps it (pause_for_recovery), and Continue
//     resumes from a fresh frame with the same colour.

export const DEFAULT_THRESHOLD = 0.3;
// Read-only checks after Apply: up to READBACK_TRIES reads, READBACK_INTERVAL_MS apart.
export const READBACK_TRIES = 8;
export const READBACK_INTERVAL_MS = 400;

// result.status: confirmed | unknown | refused
export function freshLineSelection() {
  return { armed: false, draft: null, threshold: String(DEFAULT_THRESHOLD), applying: false, applied: null, result: null, session: 0 };
}
// Forget the draft and armed click. keepApplied keeps the colour the robot confirmed
// (fall-recovery Continue; camera reconnect), otherwise everything is forgotten.
export function clearLineSelection(selection, { keepApplied = false } = {}) {
  const current = selection || freshLineSelection();
  return { ...current, armed: false, draft: null, applying: false, session: current.session + 1,
    applied: keepApplied ? current.applied : null, result: keepApplied ? current.result : null };
}

const validPoint = point => !!point && [point.x, point.y].every(v => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1);
export function parseThreshold(value) {
  const text = typeof value === 'string' ? value.trim() : value;
  if (text === '' || text === null || text === undefined) return null;
  const number = Number(text);
  return Number.isFinite(number) && number >= 0 && number <= 1 ? number : null;
}
// A colour the robot reported for Mode 4: [r, g, b], each 0..255.
export const validRgb = value => Array.isArray(value) && value.length >= 3
  && value.slice(0, 3).every(v => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 255);

const mode4Running = state => state.robotMode === 4 && !!state.controlRunning;

// Why Select line cannot be used now, or ''.
export function lineSelectBlocker(state) {
  if (!mode4Running(state)) return 'Press Start Mode 4 first. Select line works on the live view of the running mode.';
  if (state.recoveryLock) return 'Paused for fall recovery.';
  if (state.lineSelection?.applying) return 'Wait for Apply to finish.';
  if (!frameReady(state)) return 'The camera is not showing a frame. Press Reconnect camera.';
  return '';
}
// Why Apply line cannot be used now, or ''.
export function lineApplyBlocker(state) {
  const selection = state.lineSelection;
  if (!mode4Running(state)) return 'Available after Start Mode 4.';
  if (state.recoveryLock) return 'Paused for fall recovery.';
  if (selection?.applying) return 'Apply is in progress.';
  if (state.busy) return 'Another request is in progress.';
  if (!validPoint(selection?.draft)) return 'Press Select line, then click the line in the camera picture.';
  if (parseThreshold(selection.threshold) === null) return 'Color threshold must be a number from 0 to 1.';
  return '';
}

// A write that failed after it may have reached the robot: never resend, reconcile by readback.
export function uncertainWrite(error) {
  return !!error?.details?.outcomeUnknown || ['TimeoutError', 'AbortError', 'TypeError'].includes(error?.name);
}
const reasonOf = error => error?.details?.reason || error?.message || 'no reply';
const fmt = n => Number(n).toFixed(2);

// ctx: { state, render, toast, command, runWrite, sleep?, tries?, interval? }
export function createLineSelection(ctx) {
  const { state, render, toast, command, runWrite,
    sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
    tries = READBACK_TRIES, interval = READBACK_INTERVAL_MS } = ctx;
  const selection = () => state.lineSelection || (state.lineSelection = freshLineSelection());
  const update = changes => { state.lineSelection = { ...selection(), ...changes }; };
  const inMode4 = () => state.robotMode === 4;

  // Select line toggles "waiting for one click on the camera".
  function arm() {
    if (!inMode4()) return;
    if (selection().armed) { update({ armed: false }); render(); return; }
    const problem = lineSelectBlocker(state);
    if (problem) { toast(problem); return; }
    update({ armed: true }); render();
  }
  // One click while armed. Disarms after one point. Returns true when used.
  function pick(point) {
    if (!inMode4() || !selection().armed) return false;
    if (lineSelectBlocker(state) || !validPoint(point)) return false;
    update({ armed: false, draft: { x: point.x, y: point.y } });
    render(); return true;
  }
  // Clear / choose again: drops the draft only. A line already applied keeps running on the
  // robot (only Stop ends it), so the confirmed colour stays shown.
  function clear() {
    if (!inMode4()) return;
    update({ armed: false, draft: null });
    render();
  }
  function setThreshold(value) { if (inMode4()) update({ threshold: String(value) }); }

  // SetThreshold once, SetPoint once, then read-only GetRGBValue(4) checks. Never resends.
  async function apply() {
    if (!inMode4()) return;
    const problem = lineApplyBlocker(state);
    if (problem) { toast(problem, 'error'); render(); return; }
    const current = selection();
    const point = [current.draft.x, current.draft.y], threshold = parseThreshold(current.threshold);
    const previousRgb = current.applied?.rgb || null;
    const session = current.session;
    const stale = () => selection().session !== session;
    const cancelled = () => Object.assign(new Error('Mode 4 stopped or changed. The line selection was cancelled.'), { code: 'COMMAND_CANCELLED' });

    update({ armed: false, applying: true, result: null });
    render();
    let result = null;
    try {
      await runWrite('Line target', async guard => {
        // 1. SetThreshold(4,threshold) — exactly once, BEFORE the point, so the robot never holds a
        //    newly selected line target while the threshold write is still waiting / uncertain.
        let thresholdError = null;
        try { await command('SetThreshold', [4, threshold]); } catch (error) { thresholdError = error; }
        guard(); if (stale()) throw cancelled();
        if (thresholdError && !uncertainWrite(thresholdError)) {
          // Certain failure (refused / not sent): nothing changed, SetPoint is not sent.
          result = { status: 'refused', point, threshold, message: `Not applied: ${reasonOf(thresholdError)}. Nothing was sent again and the line point was not sent. Press Select line and choose again.` };
          return;
        }
        // Threshold sent without a confirmed reply: the Pi applies it before timing out, so the
        // point is sent once; the uncertainty is kept in the messages below.
        const thresholdNote = !thresholdError ? `Threshold ${fmt(threshold)} was sent once; the robot does not report the threshold back.`
          : `Threshold ${fmt(threshold)} was sent once without a confirmed reply (normal for this robot); it was not sent again and the robot does not report it back, so it is not confirmed.`;
        // 2. SetPoint(4,[x,y]) — exactly once.
        let pointError = null;
        try { await command('SetPoint', [4, point]); } catch (error) { pointError = error; }
        guard(); if (stale()) throw cancelled();
        if (pointError && !uncertainWrite(pointError)) {
          // Certain failure (refused / not sent): the line target did not change.
          result = { status: 'refused', point, threshold, message: `Not applied: ${reasonOf(pointError)}. The line point was not sent and nothing was sent again. ${thresholdNote} Press Select line and choose again.` };
          return;
        }
        // 3. Readback (read-only): did the robot pick a line colour?
        let rgb = null;
        for (let attempt = 0; attempt < tries && !rgb; attempt++) {
          if (attempt) { await sleep(interval); guard(); if (stale()) throw cancelled(); }
          try { const reply = await command('GetRGBValue', [4]); if (validRgb(reply)) rgb = reply.slice(0, 3); } catch { /* read failed: try the next read */ }
          guard(); if (stale()) throw cancelled();
        }
        if (rgb) {
          const same = previousRgb && previousRgb.every((v, i) => v === rgb[i]);
          result = { status: 'confirmed', point, threshold, rgb, message: `Confirmed: the robot reports line colour RGB ${rgb.join(', ')}${same ? ' (the same colour as before)' : ''}. Line following is active: the robot walks whenever it sees this colour. ${thresholdNote}` };
        } else {
          result = { status: 'unknown', point, threshold, message: `Not confirmed: the robot reported no line colour after ${tries} checks, so the line was probably not applied and the robot does not walk. Nothing was sent again. ${thresholdNote} Press Select line and choose again (click directly on the line).` };
        }
      }, { message: 'Line selection finished. The result is shown in the Mode 4 panel.' });
    } finally {
      if (!stale()) {
        if (result?.status === 'confirmed') update({ applying: false, draft: null, result, applied: { x: point[0], y: point[1], threshold: result.threshold, rgb: result.rgb } });
        // Not confirmed / refused: the draft is dropped so the panel shows the result and asks
        // for a new selection (choose again) instead of offering the same Apply again.
        else if (result) update({ applying: false, draft: null, result, applied: result.status === 'unknown' ? null : selection().applied });
        else update({ applying: false }); // runWrite refused or failed before a result
        if (result) toast(result.message, result.status === 'confirmed' ? undefined : 'error');
        render();
      }
    }
  }

  // Stop / Start / mode change / reset / restart / reboot / disconnect / Stay stopped.
  function invalidate() { if (state.lineSelection) state.lineSelection = clearLineSelection(state.lineSelection); }
  // The camera picture changed or closed: a draft no longer matches what is shown. The
  // colour the robot already uses is not affected.
  function cameraChanged() { if (state.lineSelection) state.lineSelection = clearLineSelection(state.lineSelection, { keepApplied: true }); }
  // Fall recovery Continue: the Pi kept the line colour and restarts from a fresh frame.
  // Any draft marker belongs to the pre-fall picture, so it is dropped.
  function recoveryContinued() {
    if (!state.lineSelection) return;
    state.lineSelection = clearLineSelection(state.lineSelection, { keepApplied: true });
  }

  return { arm, pick, clear, setThreshold, apply, invalidate, cameraChanged, recoveryContinued };
}
