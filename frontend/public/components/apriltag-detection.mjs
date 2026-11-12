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
  if (!ready(state)) return { tone: 'warn', text: 'Not connected. Connect a robot (or open demo mode) to start AprilTag mode.' };
  if (state.busy && !state.controlRunning) return { tone: '', text: 'Request in progress… wait for it to finish.' };
  if (!state.controlRunning) return { tone: '', text: 'Ready. Press Start AprilTag Mode to run Mode 7 on the robot.' };
  if (state.preview && state.cameraError) return { tone: 'warn', text: 'Started, but the camera stream is unavailable. AprilTag mode may still be running on the robot: press Stop Task to end it, or Reconnect camera.' };
  return { tone: 'ok', text: 'Started: the robot is looking for AprilTags. Watch the camera and the robot; this page receives no tag results.' };
}

// Prominent, always-shown notice: Mode 7 has no fall recovery, whatever the AUTO setting says.
function recoveryNotice(state) {
  const auto = state.recovery ? (state.recovery.enabled ? 'On' : 'Off') : 'unavailable';
  const covered = RECOVERY_MODES.map(id => `Mode ${id}`).join(', ').replace(/, ([^,]*)$/, ' and $1');
  return `<div id="tag-recovery-notice" class="tag-recovery" role="alert"><strong>AUTO stand up does not cover AprilTag mode.</strong>
      Pi fall recovery currently supports ${esc(covered)} only. Even with the global AUTO stand up setting On (now: ${esc(auto)}), the robot will <strong>not</strong> stand up by itself if it falls during Mode 7. If it falls, press <strong>■ Stop Task</strong>, then stand it up by hand.</div>`;
}

function actionCards() {
  return `<ul class="tag-cards" aria-label="Tag actions">${APRILTAG_ACTIONS.map(card => `
      <li class="tag-card" data-tag-id="${card.id}"><span class="tag-card-id">ID ${card.id}</span>
        <strong>${esc(card.title)}</strong><span class="tag-card-text">${esc(card.description)}</span>
        <code class="tag-card-action">${esc(card.action)}</code></li>`).join('')}
    </ul>
    <p class="tag-other">Any other tag ID: the robot draws it on the camera but does nothing.</p>`;
}

export function aprilTagGuide(state) {
  const running = !!state.controlRunning, busy = !!state.busy, connected = ready(state);
  const status = tagStatus(state);
  // Redesign 2026-11 (slide M7): D1 how to use it · D2 tag → action · D3 safety, then the guide.
  return `<section class="mode-settings tag-guide" aria-labelledby="tag-title"><h3 id="tag-title" class="sr-only">AprilTag detection</h3>
    <div class="m2-cards">
      <section class="m2-card" aria-label="How to use it"><h4 class="m2-card-title"><span class="m2-code">D1</span>How to use it</h4>
        ${recoveryNotice(state)}
        <p id="tag-status" class="tag-status ${status.tone}" role="status" aria-live="polite">${esc(status.text)}</p>
        <div class="mode-button-row tag-actions">
          <button class="button primary" data-op="mode-start" ${!connected || busy || running ? 'disabled' : ''}>${icon('play')} ${running ? 'AprilTag mode started' : 'Start AprilTag Mode'}</button>
          <button class="mode-stop" data-op="mode-stop" ${!connected ? 'disabled' : ''}>■ Stop Task</button>
        </div>
        <div class="tag-block"><h4 class="sr-only">How to use it</h4><ol class="tag-steps m-steps">
          <li>Stand the robot on a flat floor with clear space around it.</li>
          <li>Press <strong>Start AprilTag Mode</strong>. The robot centres its head.</li>
          <li>Hold <strong>one</strong> printed tag flat and still in front of the camera, in even light. Keep the whole tag, including its white border, inside the picture.</li>
          <li>Check the live camera: a box with the tag ID appears when the robot sees the tag.</li>
          <li>After the robot moves, take the tag away. Show it again only if you want the action again.</li>
          <li>Press <strong>■ Stop Task</strong> to end Mode 7. The robot stops and stands (stand_slow).</li>
        </ol></div>
      </section>
      <section class="m2-card" aria-label="Tag to action"><h4 class="m2-card-title"><span class="m2-code">D2</span>Tag → action</h4>
        <div class="tag-block"><h4 class="sr-only">What each tag does</h4>${actionCards()}</div>
        <p class="mode-hint">Fixed by the robot program · read-only.</p>
      </section>
      <section class="m2-card m2-safety" aria-label="Safety and tips"><h4 class="m2-card-title"><span class="m2-code">D3</span>Safety &amp; tips</h4>
        <p class="tag-warning" role="note"><strong>The robot moves by itself in this mode.</strong> A supported tag starts an action without asking, and a tag left in view can make the robot <strong>repeat</strong> the action. Show only one tag at a time: only the first tag found is used. Keep hands and objects clear and keep <strong>■ Stop Task</strong> within reach; Stop Task is a software stop, not an instant emergency stop.</p>
        <p class="m2-fall">The robot does not send tag results to this page. The box and labels on the camera come from the robot program.</p>
      </section>
    </div>
    <div class="m2-guide">
      <p class="tag-intro"><strong>Camera-driven mode.</strong> The robot looks for AprilTag markers. On the live camera it outlines each tag and writes its ID and family. Tags with ID 1, 2 or 3 make the robot do an action.</p>
      <ul class="tag-limits">
        <li>The robot does not send tag results (ID, family, position, angle or whether a tag is seen) to this page. The box and labels on the camera picture come from the robot program.</li>
        <li>Mode 7 has no settings on this page: the robot offers no AprilTag setting through its API, and the tag actions cannot be changed here.</li>
        <li>Selecting another mode, Stop Task, Reboot system or a disconnect ends Mode 7. Press Start again to run it.</li>
      </ul>
    </div>
  </section>`;
}
