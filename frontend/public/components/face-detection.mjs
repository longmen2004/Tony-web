import { esc, icon } from '../ui-core.mjs';
import { ready } from '../shared/view-helpers.mjs';
import { RECOVERY_MODES } from '../controls/recovery-monitor.mjs';

// Control rail for Mode 6 "Face detection". HTML only: nothing here sends a robot command.
// The large live camera stays on the left (components/control-camera.mjs) and the global
// bar (AUTO stand up, Stop, Reboot system) stays above.
//
// Buttons reuse the existing mode lifecycle in controls/mode-controller.mjs:
//   Start Face Detection   data-op="mode-start"  — the SAME operation as the global Start
//                          (POST /control {action:'start', mode:6}; the gateway runs
//                          StopFunc/StopActionGroup/UnloadFunc → LoadFunc(6) → StartFunc),
//                          so it obeys the same running / busy state and never starts twice.
//   Stop                   data-op="mode-stop"   — the SAME operation as the global Stop.
// Mode 6 has no settings: the robot API offers no Mode 6 setter (no SetPoint / SetThreshold).
//
// What the text may claim (TonyPi Functions/FaceDetect.py, mode map 6 = FaceDetect, as
// summarised in the robot's API field guide):
//   * The robot looks for a face in the camera picture and waves when it finds one.
//   * It does not identify who the person is.
//   * LoadFunc / StartFunc may move the robot into its start pose.
//   * The robot reports no face result, count or position to this page (no telemetry).
//   * Fall recovery: this website and the Pi follow Modes 1–4 only (RECOVERY_MODES),
//     even when the global AUTO stand up setting is On.

// The one sentence that says what state Mode 6 is in. Only facts this page knows.
function faceStatus(state) {
  if (!ready(state)) return { tone: 'warn', text: 'Not connected. Connect a robot to start Face detection.' };
  if (state.busy && !state.controlRunning) return { tone: '', text: 'Request in progress…' };
  if (!state.controlRunning) return { tone: '', text: 'Ready · press Start above to begin.' };
  if (state.preview && state.cameraError) return { tone: 'warn', text: 'Started · camera stream unavailable (press Stop or Reconnect camera).' };
  return { tone: 'ok', text: 'Started · watching for faces (waves when found).' };
}

function recoveryNotice(state) {
  const auto = state.recovery ? (state.recovery.enabled ? 'On' : 'Off') : 'unavailable';
  const covered = RECOVERY_MODES.map(id => `Mode ${id}`).join(', ').replace(/, ([^,]*)$/, ' and $1');
  return `<span id="face-recovery-notice" class="mode-hint" role="alert"><strong>No fall recovery:</strong> AUTO stand up covers ${esc(covered)} only (now: ${esc(auto)}). If it falls, press Stop and stand it up by hand.</span>`;
}

export function faceDetectionGuide(state) {
  const status = faceStatus(state);
  return `<section class="mode-settings face-guide m2-compact" aria-labelledby="face-title"><h3 id="face-title" class="sr-only">Face detection</h3>
    <div class="m3-bar">
      <div class="m3-head">
        <dl class="m3-dirs m6-dirs" aria-label="Face detection behavior">
          <div><dt>Face in view</dt><dd>Waves (wave)</dd></div>
          <div><dt>No face</dt><dd>Keeps looking</dd></div>
        </dl>
        <span id="face-status" class="m3-status${status.tone ? ` ${status.tone}` : ''}" role="status" aria-live="polite">${esc(status.text)}</span>
      </div>
    </div>
    <div class="m5-footer">
      <p class="m5-safety-line" role="note"><strong>Safety:</strong> The robot moves by itself when waving. Keep hands clear of its arms and <strong>■ Stop</strong> within reach.</p>
      ${recoveryNotice(state)}
    </div>
  </section>`;
}
