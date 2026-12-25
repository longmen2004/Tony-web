import { esc } from '../ui-core.mjs';
import { supportedRecoveryModes } from '../controls/recovery-monitor.mjs';

// Control rail for Mode 3 "Gesture control". HTML only: nothing here sends a robot command.
// Start / Stop / Reboot stay in the global bar; the live camera stays on the left.
//
// What the text may claim (the installed Functions/gesture_control.py on the robot):
//   * Start: the robot centers its head, plays its stand pose, then watches ONE hand
//     in the mirrored camera picture (the camera shows a hand skeleton).
//   * Only the index finger held up for a few frames in a row arms tracking. The fingertip is
//     then recorded as a red line; a fingertip that stays still adds no points.
//   * All five fingers open ends the trace. It runs only with MORE than 10 recorded points
//     (the robot beeps); otherwise the trace is just cleared.
//   * A straight line is fitted through the points: steep (60–90°) up → walk forward,
//     down → walk backward; flat (under 30°) → step sideways; in between → nothing.
//     More line length → more steps (about one per 70 pixels).
//   * The robot reports no gesture or trace state to this page.
//   * AUTO stand up covers Mode 3 only when GetAutoStandUpStatus.supported_modes includes 3.

function autoStandUpLine(state) {
  if (!state.recovery) return 'AUTO stand up status is unavailable, so fall recovery for this mode is unknown.';
  if (!supportedRecoveryModes(state.recovery).includes(3)) {
    return 'This robot does not report fall recovery for Mode 3: AUTO stand up does not cover Gesture control here.';
  }
  return `AUTO stand up covers Mode 3 on this robot (currently ${state.recovery.enabled ? 'On' : 'Off'}). After a fall, gestures are ignored and the unfinished trace is discarded. Once the robot stands, Continue watches for gestures again with a fresh trace; Stay stopped ends the session.`;
}

export function gestureControlGuide(state) {
  const status = state.controlRunning
    ? 'Started: the robot is watching for one hand.'
    : 'Press Start to begin. Gestures are ignored until then.';
  return `<section class="mode-settings gesture-guide m2-compact" aria-labelledby="gesture-title"><h3 id="gesture-title" class="sr-only">Gesture control</h3>
    <div class="m3-bar">
      <div class="m3-head">
        <ol class="m3-steps" aria-label="Gesture steps">
          <li><span class="m3-num">1</span><span><strong>Index finger up</strong> · arm red trace</span></li>
          <li><span class="m3-num">2</span><span><strong>Draw straight line</strong> · &gt;10 points</span></li>
          <li><span class="m3-num">3</span><span><strong>Open all 5 fingers</strong> · beep &amp; walk</span></li>
        </ol>
        <span class="m3-status${state.controlRunning ? ' ok' : ''}" role="status">${esc(status)}</span>
      </div>
      <dl class="m3-dirs" aria-label="Line direction and robot movement">
        <div><dt>Line up ↑</dt><dd>Walk forward</dd></div>
        <div><dt>Line down ↓</dt><dd>Walk backward</dd></div>
        <div><dt>Line left / right ↔</dt><dd>Step sideways</dd></div>
        <div><dt>Diagonal ⤢</dt><dd>Ignored</dd></div>
      </dl>
    </div>
    <div class="m5-footer">
      <p class="m5-safety-line" role="note"><strong>Safety:</strong> The robot walks as soon as you open your hand after a valid trace. Use one hand in even light and keep <strong>■ Stop</strong> within reach.</p>
      <span class="mode-hint">${esc(autoStandUpLine(state))}</span>
    </div>
  </section>`;
}
