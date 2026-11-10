import { esc, icon } from '../ui-core.mjs';
import { ready } from '../shared/view-helpers.mjs';
import { RECOVERY_MODES } from '../controls/recovery-monitor.mjs';

// Control rail for Mode 8 "Autonomous Transport". HTML only: nothing here sends a robot command.
// The large live camera stays on the left (components/control-camera.mjs) and the global
// bar (AUTO stand up, Stop, Reboot system) stays above.
//
// Buttons reuse the existing mode lifecycle in controls/mode-controller.mjs:
//   Start Transport   data-op="mode-start" — the SAME operation as the global Start
//                     (POST /control {action:'start', mode:8, method:'pc'}; the gateway runs
//                     StopFunc/StopActionGroup/UnloadFunc → LoadFunc(8) → StartFunc),
//                     so it obeys the same running / busy state and never starts twice.
//                     The heartbeat starts only after the gateway accepts Start.
//   Stop Task         data-op="mode-stop"  — the SAME operation as the global Stop:
//                     POST /control {action:'reset'} (stops the task, then stand_slow).
// Mode 8 has no settings: the robot API offers no Mode 8 setter.
//
// What the text may claim (installed /home/pi/TonyPi/Functions/Transport.py):
//   * The robot finds the nearest red / green / blue sponge block with the saved LAB colour
//     profiles, walks / turns / side-steps and scans with its head, and picks the block up.
//   * It carries the block to the matching tag36h11 AprilTag: red → ID 1, green → ID 2,
//     blue → ID 3, puts it down, and repeats. After all colours it resets its colour list, so
//     it may start another cycle instead of stopping.
//   * The camera picture may show block / tag outlines drawn by the robot program.
//   * No RPC chooses a colour, starts a single colour, changes the mapping, or reports the
//     current colour / phase / progress / completion (no telemetry).
//   * Pi-side limitation: apriltagDetect(img) converts the global `frame` instead of `img`;
//     when TonyPi imports the module, `frame` may be undefined when the delivery stage
//     begins. End-to-end delivery is therefore NOT verified, and this page never claims it.
//   * Fall recovery: this website and the Pi follow Modes 1–4 only (RECOVERY_MODES),
//     even when the global AUTO stand up setting is On. Mode 8 is never added.

// Block colour → destination tag, exactly as Transport.py maps them. Fixed: no RPC changes it.
export const TRANSPORT_ROUTES = Object.freeze([
  Object.freeze({ color: 'red', label: 'Red block', tagId: 1 }),
  Object.freeze({ color: 'green', label: 'Green block', tagId: 2 }),
  Object.freeze({ color: 'blue', label: 'Blue block', tagId: 3 })
]);

// The one sentence that says what state Mode 8 is in. Only facts this page knows: the page
// receives no colour, phase, progress or completion from the robot.
function transportStatus(state) {
  if (!ready(state)) return { tone: 'warn', text: 'Not connected. Connect a robot (or open demo mode) to start Transport.' };
  if (state.busy && !state.controlRunning) return { tone: '', text: 'Request in progress… wait for it to finish.' };
  if (!state.controlRunning) return { tone: '', text: 'Not running. Finish the checklist, then press Start Transport to run Mode 8 on the robot.' };
  if (state.preview && state.cameraError) return { tone: 'warn', text: 'Started, but the camera stream is unavailable. Transport may still be running on the robot: press Stop Task to end it, or Reconnect camera.' };
  return { tone: 'ok', text: 'Started: Mode 8 is running on the robot. Watch the robot and the camera; this page receives no colour, step or progress results.' };
}

// Prominent, always-shown notice: Mode 8 has no fall recovery, whatever the AUTO setting says.
function recoveryNotice(state) {
  const auto = state.recovery ? (state.recovery.enabled ? 'On' : 'Off') : 'unavailable';
  const covered = RECOVERY_MODES.map(id => `Mode ${id}`).join(', ').replace(/, ([^,]*)$/, ' and $1');
  return `<div id="transport-recovery-notice" class="transport-recovery" role="alert"><strong>AUTO stand up does not cover Transport.</strong>
      Pi fall recovery currently supports ${esc(covered)} only. Even with the global AUTO stand up setting On (now: ${esc(auto)}), the robot will <strong>not</strong> stand up by itself if it falls during Mode 8. If it falls, press <strong>■ Stop Task</strong>, then stand it up by hand.</div>`;
}

function routeCards() {
  return `<ul class="transport-cards" aria-label="Block colour to AprilTag destination">${TRANSPORT_ROUTES.map(route => `
      <li class="transport-card" data-color="${route.color}" data-tag-id="${route.tagId}"><span class="transport-swatch ${route.color}" aria-hidden="true"></span>
        <strong>${esc(route.label)}</strong><span class="transport-card-arrow">→ Tag ID ${route.tagId}</span></li>`).join('')}
    </ul>
    <p class="transport-other">Fixed by the robot program. Tag family: tag36h11. The colours and tags cannot be changed from this page.</p>`;
}

export function transportGuide(state) {
  const running = !!state.controlRunning, busy = !!state.busy, connected = ready(state);
  const status = transportStatus(state);
  return `<section class="mode-settings transport-guide" aria-labelledby="transport-title"><h3 id="transport-title">Autonomous Transport</h3>
    <p class="transport-intro"><strong>Fully autonomous mode.</strong> The robot looks for red, green and blue sponge blocks, picks one up, and is meant to carry it to the AprilTag of the same colour group, then repeat.</p>
    <p class="transport-warning" role="note"><strong>The robot moves its whole body and arms by itself.</strong> After Start it walks, turns, side-steps, scans with its head, bends and grips without asking. When it has done every colour it may <strong>start another cycle</strong> instead of stopping. Supervise it the whole time and keep <strong>■ Stop Task</strong> within reach; Stop Task is a software stop, not an instant emergency stop.</p>
    ${recoveryNotice(state)}
    <p id="transport-limitation" class="transport-limitation" role="note"><strong>Delivery to the tag is not verified.</strong> This is a known limitation in the robot's own software (Transport.py on the Pi), not a website error: its AprilTag step may fail when it starts the carry-to-tag stage. The robot may pick up a block but not finish the delivery.</p>
    <p id="transport-status" class="transport-status ${status.tone}" role="status" aria-live="polite">${esc(status.text)}</p>
    <div class="mode-button-row transport-actions">
      <button class="button primary" data-op="mode-start" ${!connected || busy || running ? 'disabled' : ''}>${icon('play')} ${running ? 'Transport started' : 'Start Transport'}</button>
      <button class="mode-stop" data-op="mode-stop" ${!connected ? 'disabled' : ''}>■ Stop Task</button>
    </div>
    <div class="transport-block"><h4>Before you start</h4><ul class="transport-checklist">
      <li>A large, clear, flat area with nothing the robot can trip on or knock over.</li>
      <li>The robot is standing upright.</li>
      <li>The camera is calibrated and the red, green and blue LAB colour profiles are saved (Mode 9).</li>
      <li>Red, green and blue sponge blocks are on the floor where the robot can see them.</li>
      <li>tag36h11 AprilTags ID 1, ID 2 and ID 3 are printed clearly, placed flat and safely, and well lit.</li>
      <li>Someone supervises the robot the whole time and can reach <strong>■ Stop Task</strong>.</li>
    </ul></div>
    <div class="transport-block"><h4>Where each block goes</h4>${routeCards()}</div>
    <div class="transport-block"><h4>What the robot is meant to do</h4><ol class="transport-steps">
      <li>Look for the nearest red, green or blue block, scanning with its head.</li>
      <li>Walk, turn and side-step up to the block.</li>
      <li>Pick the block up.</li>
      <li>Find the matching tag (red → ID 1, green → ID 2, blue → ID 3) and walk to it.</li>
      <li>Put the block down.</li>
      <li>Repeat with the next block. After all colours it may start again.</li>
    </ol>
    <p class="transport-other">This is the intended order from the robot program. The page cannot show which step the robot is on. Steps 4–5 are the part affected by the limitation above.</p></div>
    <ul class="transport-limits">
      <li>The robot does not send results (colour, step, progress or "finished") to this page. Outlines on the camera picture, if any, come from the robot program.</li>
      <li>Mode 8 has no settings on this page: the robot offers no Transport setting through its API, so you cannot pick a colour, run one colour only, or change which tag each colour goes to.</li>
      <li>Selecting another mode, Stop Task, Reboot system or a disconnect ends Mode 8. Press Start again to run it.</li>
    </ul>
  </section>`;
}
