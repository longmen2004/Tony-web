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
  // Redesign 2026-11 (slide M3): D1 steps · D2 line → movement · D3 safety, then the guide.
  return `<section class="mode-settings gesture-guide" aria-labelledby="gesture-title"><h3 id="gesture-title" class="sr-only">Gesture control guide</h3>
    <div class="m2-cards">
      <section class="m2-card" aria-label="Three steps"><h4 class="m2-card-title"><span class="m2-code">D1</span>3 steps</h4>
        <p class="gesture-status mode-hint" role="status">${esc(status)}</p>
        <ol class="gesture-steps m-steps">
          <li><strong>Arm.</strong> Hold up only your index finger, steady, until a red line starts following the fingertip.</li>
          <li><strong>Trace.</strong> Draw one mostly straight line: up, down, left or right. Keep moving: a still fingertip adds no points. The robot needs <strong>more than 10 recorded points</strong>.</li>
          <li><strong>Execute.</strong> Open all five fingers. The robot beeps and walks. With 10 points or fewer the trace is only cleared.</li>
        </ol>
      </section>
      <section class="m2-card" aria-label="Line direction and movement"><h4 class="m2-card-title"><span class="m2-code">D2</span>Line → movement</h4>
        <dl class="gesture-map m-map" aria-label="Line direction and robot movement">
          <div><dt>Line up ↑</dt><dd>Walk forward</dd></div>
          <div><dt>Line down ↓</dt><dd>Walk backward</dd></div>
          <div><dt>Line left / right ↔</dt><dd>Step sideways</dd></div>
          <div><dt>Diagonal ⤢</dt><dd>Ignored</dd></div>
        </dl>
        <span class="mode-hint">A longer line gives more steps. The camera picture is mirrored, so check the sideways direction with a short line first.</span>
      </section>
      <section class="m2-card m2-safety" aria-label="Safety and tips"><h4 class="m2-card-title"><span class="m2-code">D3</span>Safety &amp; tips</h4>
        <p class="gesture-warning" role="note"><strong>The robot walks as soon as you open your hand after a valid trace</strong>, even if you only meant to wave. Start also moves the head and body to the stand pose. Keep the floor around the robot clear and <strong>■ Stop</strong> within reach; Stop is a software stop, not an instant emergency stop.</p>
        <p class="m2-fall">The robot does not send its trace or gesture state to this page. Follow the camera picture.</p>
      </section>
    </div>
    <div class="m2-guide">
      <p class="gesture-intro"><strong>Camera-driven mode.</strong> Draw a line in the air with your fingertip, then open your hand: the robot walks in that direction. There are no movement buttons here.</p>
      <div class="gesture-block"><h4>Camera and lighting</h4><ul>
        <li>One hand only, fully inside the camera view, palm toward the robot.</li>
        <li>Even light on the hand. Avoid a bright window behind you and a busy background.</li>
        <li>Watch the live camera: the hand skeleton means your hand is seen; the red line is the recorded trace.</li>
      </ul></div>
      <ul class="gesture-limits">
        <li>${esc(autoStandUpLine(state))}</li>
        <li>The robot does not send its trace or gesture state to this page. Follow the camera picture.</li>
      </ul>
    </div>
  </section>`;
}
