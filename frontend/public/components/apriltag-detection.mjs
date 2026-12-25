import { esc, icon } from '../ui-core.mjs';
import { ready } from '../shared/view-helpers.mjs';
import { RECOVERY_MODES } from '../controls/recovery-monitor.mjs';

// Control rail for Mode 7 "AprilTag detection". HTML only: nothing here sends a robot command.
// The large live camera stays on the left (components/control-camera.mjs) and the global
// bar (AUTO stand up, Stop, Reboot system) stays above.
//
// Buttons reuse the existing mode lifecycle in controls/mode-controller.mjs:
//   Start AprilTag Mode   data-op="mode-start" — the SAME operation as the global Start
//                         (POST /control {action:'start', mode:7}; the gateway runs
//                         StopFunc/StopActionGroup/UnloadFunc → LoadFunc(7) → StartFunc),
//                         so it obeys the same running / busy state and never starts twice.
//                         The heartbeat starts only after the gateway accepts Start.
//   Stop Task             data-op="mode-stop"  — the SAME operation as the global Stop:
//                         POST /control {action:'reset'} (stops the task, then stand_slow).
// Mode 7 has no settings: the robot API offers no Mode 7 setter.
//
// What the text may claim (installed /home/pi/TonyPi/Functions/ApriltagDetect.py):
//   * LoadFunc(7) centres the head.
//   * The processed camera stream draws the tag boundary, tag_id and tag_family.
//   * Tag ID 1 → action group "bow", ID 2 → "stepping" (march in place), ID 3 → "twist";
//     any other ID → no action. Only the first detected tag is processed.
//   * A supported tag that stays visible can make the robot repeat its action.
//   * No RPC reports tag ID / family / position / angle / detection state (no telemetry).
//   * Fall recovery: this website and the Pi follow Modes 1–4 only (RECOVERY_MODES),
//     even when the global AUTO stand up setting is On. Mode 7 is never added.

// Tag ID → action group, exactly as ApriltagDetect.py maps them.
export const APRILTAG_ACTIONS = Object.freeze([
  Object.freeze({ id: 1, action: 'bow', title: 'Bow', description: 'The robot bows.' }),
  Object.freeze({ id: 2, action: 'stepping', title: 'March in place', description: 'The robot steps on the spot.' }),
  Object.freeze({ id: 3, action: 'twist', title: 'Twist', description: 'The robot twists its body.' })
]);

// The one sentence that says what state Mode 7 is in. Only facts this page knows.
function tagStatus(state) {
  if (!ready(state)) return { tone: 'warn', text: 'Not connected. Connect a robot to start AprilTag mode.' };
  if (state.busy && !state.controlRunning) return { tone: '', text: 'Request in progress…' };
  if (!state.controlRunning) return { tone: '', text: 'Ready · press Start above, then hold one tag flat in front of the camera.' };
  if (state.preview && state.cameraError) return { tone: 'warn', text: 'Started · camera stream unavailable (press Stop or Reconnect camera).' };
  return { tone: 'ok', text: 'Started · looking for AprilTags (ID 1, 2, or 3).' };
}

function recoveryNotice(state) {
  const auto = state.recovery ? (state.recovery.enabled ? 'On' : 'Off') : 'unavailable';
  const covered = RECOVERY_MODES.map(id => `Mode ${id}`).join(', ').replace(/, ([^,]*)$/, ' and $1');
  return `<span id="tag-recovery-notice" class="mode-hint" role="alert"><strong>No fall recovery:</strong> AUTO stand up covers ${esc(covered)} only (now: ${esc(auto)}). If it falls, press Stop and stand it up by hand.</span>`;
}

function actionCards() {
  return `<ul class="tag-cards" aria-label="Tag actions">${APRILTAG_ACTIONS.map(card => `
      <li class="tag-card" data-tag-id="${card.id}"><span class="tag-card-id">ID ${card.id}</span>
        <strong>${esc(card.title)}</strong><span class="tag-card-text">${esc(card.description)}</span>
        <code class="tag-card-action">${esc(card.action)}</code></li>`).join('')}
    </ul>`;
}

export function aprilTagGuide(state) {
  const status = tagStatus(state);
  return `<section class="mode-settings tag-guide m2-compact" aria-labelledby="tag-title"><h3 id="tag-title" class="sr-only">AprilTag detection</h3>
    <div class="m3-bar">
      <div class="m3-head">
        <span class="mode-hint tag-other">Show one printed tag at a time · other IDs do nothing.</span>
        <span id="tag-status" class="m3-status${status.tone ? ` ${status.tone}` : ''}" role="status" aria-live="polite">${esc(status.text)}</span>
      </div>
      ${actionCards()}
    </div>
    <div class="m5-footer">
      <p class="m5-safety-line" role="note"><strong>Safety:</strong> A supported tag triggers its action automatically (take the tag away so it does not repeat). Keep <strong>■ Stop</strong> within reach.</p>
      ${recoveryNotice(state)}
    </div>
  </section>`;
}
