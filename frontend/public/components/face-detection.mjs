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
  if (!ready(state)) return { tone: 'warn', text: 'Not connected. Connect a robot (or open demo mode) to start Face detection.' };
  if (state.busy && !state.controlRunning) return { tone: '', text: 'Request in progress… wait for it to finish.' };
  if (!state.controlRunning) return { tone: '', text: 'Ready. Press Start Face Detection to run Mode 6 on the robot.' };
  if (state.preview && state.cameraError) return { tone: 'warn', text: 'Started, but the camera stream is unavailable. Face detection may still be running on the robot: press Stop to end it, or Reconnect camera.' };
  return { tone: 'ok', text: 'Started: the robot is running its face detection program. Watch the camera and the robot; this page receives no face results.' };
}

// Prominent, always-shown notice: Mode 6 has no fall recovery, whatever the AUTO setting says.
function recoveryNotice(state) {
  const auto = state.recovery ? (state.recovery.enabled ? 'On' : 'Off') : 'unavailable';
  const covered = RECOVERY_MODES.map(id => `Mode ${id}`).join(', ').replace(/, ([^,]*)$/, ' and $1');
  return `<div id="face-recovery-notice" class="face-recovery" role="alert"><strong>No fall recovery in Face detection.</strong>
      Pi fall recovery currently supports ${esc(covered)} only. Even with the global AUTO stand up setting On (now: ${esc(auto)}), the robot will <strong>not</strong> stand up by itself if it falls during Mode 6. If it falls, press <strong>■ Stop</strong>, then stand it up by hand.</div>`;
}

export function faceDetectionGuide(state) {
  const running = !!state.controlRunning, busy = !!state.busy, connected = ready(state);
  const status = faceStatus(state);
  // Redesign 2026-11 (slide M6): D1 how to use it · D2 what it does · D3 safety, then the guide.
  return `<section class="mode-settings face-guide" aria-labelledby="face-title"><h3 id="face-title" class="sr-only">Face detection</h3>
    <div class="m2-cards">
      <section class="m2-card" aria-label="How to use it"><h4 class="m2-card-title"><span class="m2-code">D1</span>How to use it</h4>
        ${recoveryNotice(state)}
        <p id="face-status" class="face-status ${status.tone}" role="status" aria-live="polite">${esc(status.text)}</p>
        <div class="mode-button-row face-actions">
          <button class="button primary" data-op="mode-start" ${!connected || busy || running ? 'disabled' : ''}>${icon('play')} ${running ? 'Face detection started' : 'Start Face Detection'}</button>
          <button class="mode-stop" data-op="mode-stop" ${!connected ? 'disabled' : ''}>■ Stop</button>
        </div>
        <div class="face-block"><h4 class="sr-only">How to use it</h4><ol class="face-steps m-steps">
          <li>Stand the robot on a flat floor with clear space around it.</li>
          <li>Press <strong>Start Face Detection</strong>. The robot may move into its start pose.</li>
          <li>Face the robot's camera in even light, with your whole face inside the camera picture.</li>
          <li>Watch the live camera and the robot. When it finds a face it waves.</li>
          <li>Press <strong>■ Stop</strong> to end Mode 6.</li>
        </ol></div>
      </section>
      <section class="m2-card" aria-label="What it does"><h4 class="m2-card-title"><span class="m2-code">D2</span>What it does</h4>
        <dl class="m-map"><div><dt>Face in the picture</dt><dd>Waves</dd></div><div><dt>No face</dt><dd>Keeps looking</dd></div></dl>
        <p class="mode-hint">It finds faces; it does not recognise who the person is.</p>
        <p class="mode-hint">No settings — the robot offers none for this mode.</p>
      </section>
      <section class="m2-card m2-safety" aria-label="Safety and tips"><h4 class="m2-card-title"><span class="m2-code">D3</span>Safety &amp; tips</h4>
        <p class="face-warning" role="note"><strong>The robot moves by itself in this mode</strong> (start pose and waving). Keep hands and objects clear of its arms and keep <strong>■ Stop</strong> within reach; Stop is a software stop, not an instant emergency stop.</p>
        <p class="m2-fall">The robot does not send face results to this page. Any markings on the camera come from the robot program.</p>
      </section>
    </div>
    <div class="m2-guide">
      <p class="face-intro"><strong>Camera-driven mode.</strong> The robot looks for a face in its camera picture and waves when it finds one. It does not recognise who the person is.</p>
      <ul class="face-limits">
        <li>The robot does not send face results (found / not found, count or position) to this page. Any markings on the camera picture come from the robot program.</li>
        <li>Mode 6 has no settings on this page: the robot offers no face detection setting through its API.</li>
        <li>Selecting another mode, Stop, Reboot system or a disconnect ends Mode 6. Press Start again to run it.</li>
      </ul>
    </div>
  </section>`;
}
