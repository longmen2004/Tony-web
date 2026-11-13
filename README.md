# RCSA Bot Studio

A local, responsive robot control website inspired by the supplied warm-white and orange robot-builder reference. It uses plain JavaScript, CSS and SVG, with the existing Node.js robot gateway. No npm packages or build step are required.

## Run

Requires Node.js 22.9 or newer. From this folder:

```powershell
npm start
```

Open **http://127.0.0.1:3000**. If another program is already using that port:

```powershell
$env:PORT = '3001'
npm start
```

To open straight into Hybrid/API V2 on this computer without typing a login
secret, set `V2_BROWSER_AUTO_LOCALHOST=true` together with the other localhost
settings shown in `backend/.env.example` (see "Start in API V2 without a manual
login" in `backend/README.md`). It is off by default and refused outside
localhost development; when it is off or fails, the page uses V1 as before.

Stop with Ctrl+C. The backend defaults to localhost. The browser and gateway should run on the PC that can reach the robot's LAN.

Select **Explore demo** to try the complete interface without sending commands to a physical robot. To use hardware, select **Connect robot**, discover devices, then explicitly choose one. The app does not automatically select a robot or start movement.

## Pages

| Page | Path | Features |
| --- | --- | --- |
| Overview | `/` | Hardware inventory, reference illustration, joint feedback, IMU/link summary |
| Robot control | `/control` | Sidebar of the robot's 18 modes, large camera with compact controls, Start/Stop, Manual PC and Gamepad tabs, AUTO stand up, Reboot system |
| Actions & dance | `/actions` | Presets, search/filter, repetitions, local poses and action shortcuts, automatic stand-up status and manual stand-up recovery, activity |
| Camera & vision | `/vision` | Explicit camera preview, behavior sessions, normalized target/threshold |
| Status | `/status`, `/status/set-id`, `/status/servo-count` | Measured servo positions on a robot diagram + exact ID list, isolated single-servo ID change, configured servo count |
| Settings → General | `/settings` | Connection, board connection (USB or UART/GPIO), hardware profile, camera config, key updates, workspace export, API catalog, available robot feedback |
| Settings → IMU Calibration | `/settings/imu-calibration` | IMU readings, gyro/six-orientation calibration, job progress |

The old Sensors page is now **Settings → IMU Calibration**. Old `/sensors` links and bookmarks redirect there. Its two non-IMU panels moved too: automatic stand-up recovery ("Back on your feet") is on **Actions & dance**, and "What we can hear" is on **Settings → General**.

### Six-position accelerometer calibration

The steps follow how the IMU is mounted in this robot. Left and right are the robot's own left and right, and side poses mean lying fully on its side, not leaning.

| Step | Pose ID | Position |
| --- | --- | --- |
| 1 | `z_pos` | Face down |
| 2 | `x_pos` | Standing upright |
| 3 | `x_neg` | Upside down |
| 4 | `y_pos` | Right side down |
| 5 | `y_neg` | Left side down |
| 6 | `z_neg` | Lying on its back |

The live check reads **only `raw_sensor_accel_g`**; corrected robot-frame values are ignored. It applies the Pi's own acceptance range, read from the robot. A running job uses its saved `orientation_tolerance_g`; otherwise the page uses `GetIMUCalibrationSettings` (currently 0.25 g). Within that tolerance, the pose axis must be near +1 g (`_pos`) or −1 g (`_neg`), and the other two axes near 0 g. The website never widens the tolerance by itself.

- **Rejected captures:** if the Pi rejects a capture, its `last_error` is shown above the instructions.
- **Cancelling and switching:** Cancel, Start over and switching calibration type first cancel the session on the Pi, then wait until the Pi reports `cancelled`.
- **After a page reload:** if the Pi still holds a session, starting a new calibration asks before discarding it.
- **Pictures:** the photos are in `frontend/public/imag/`: `robot_front.jpg`, `robot_left.jpg`, `robot_right.jpg` and `robot_back.jpg`, which is not used yet.

### When the final six-pose check fails

After the sixth position, the robot fits one bias to all six captures. If that fails, it keeps all six captures, stays in `awaiting_pose` with `result: null`, and sets `last_error`. The page then shows **"Needs correction — calibration is not valid yet."** It lists each position to redo with its name, sensor axis, error and the allowed value, for example "Redo Lying on its back (−Z). Error: 0.141 g. Allowed: 0.120 g.". It highlights those cards and gives each one a Redo button. The other captures are kept, and each redo makes the robot re-check.

**Save** unlocks only when the robot reports `state: "ready"` with a valid `result` (`accel_bias_g`, or `gyro_bias_dps` for the gyroscope). Six captured positions alone are not enough.

The page uses the best information available, in this order (`components/imu-validation.mjs`):

1. **The robot's own per-position diagnostics** in `job.validation` (fields below). The current Pi does not send these.
2. **Calculated by the page.** The page uses the averages the robot reports for each pose (`poses[pose].mean`), the robot's formula from `accel_result()`, and the robot's limit (`GetIMUCalibrationSettings.six_pose_residual_limit_g`). This is labelled on the page as calculated, next to the robot's own message.
3. **Fallback.** If the limit or the averages are missing, the page says the robot did not report which position caused the failure, shows its message, and lets any position be redone. No position is singled out without numbers.

#### Pi API fields for six-pose diagnostics (required Pi update)

The current Pi reports only a generic `last_error`. For example, *"Six-pose fit is inconsistent; repeat poses…"*, or *"Accelerometer bias is outside the accepted range"*. Its `accel_result()` also stops at the first failing pose, and its bias limit (0.2 g) is not reported anywhere. For the robot itself to say what failed, `GetIMUCalibrationStatus` should include a `validation` object whenever all six poses are captured, whether the fit passed or failed:

```json
"validation": {
  "valid": false,
  "residual_limit_g": 0.12,
  "residual_g": { "x_pos": 0.021, "x_neg": 0.018, "y_pos": 0.030, "y_neg": 0.025, "z_pos": 0.040, "z_neg": 0.141 },
  "failed_poses": ["z_neg"],
  "bias_limit_g": 0.2,
  "accel_bias_g": [0.004, -0.010, 0.070],
  "failed_bias_axes": []
}
```

| Field | Meaning |
| --- | --- |
| `valid` | `true` only if the fit passed (then `state` is `ready` and `result` is set) |
| `residual_limit_g` | the limit applied to each pose (now 0.12 g) |
| `residual_g` | error of **every** pose (not only the first failing one) |
| `failed_poses` | every pose whose error is over the limit |
| `bias_limit_g` | the bias limit (now 0.2 g, hard-coded in `accel_result()`) |
| `accel_bias_g` | fitted bias `[x, y, z]` in g |
| `failed_bias_axes` | axes (`"x"`, `"y"`, `"z"`) whose bias is out of range; the page asks to redo both poses of that axis |

The website already reads these fields. Once the Pi sends them, the page shows them as "Reported by the robot" instead of calculating.

The robot illustration is a visual reference; it does not animate or represent the live physical pose. Anatomical labels on the reference are illustrative; verify your robot's servo ID mapping before individual joint operation.

## API support

The gateway registers 89 methods (including the 10 Pose Designer methods, which still need the matching Pi update). The interface uses the existing API and checks the catalog and selected hardware profile. Registration does not prove a method works on every physical configuration.

See [API_SUPPORT.md](API_SUPPORT.md) for the exact mapping and gaps. Servo temperature and voltage are available only from the isolated single-servo diagnostic (Status → Set ID); several servos at once are not supported. Current, torque and torque-state readback are unavailable. Supply voltage also has no gateway method, so it appears as unavailable in live mode. Demo values are labeled as simulated.

USB or UART/GPIO is chosen in Settings → Board connection (`GetBoardCommunication` / `SetBoardCommunication`); saving applies after Restart program. See [the section below](#status-page-servo-setup-board-connection-and-action-durations).

## Saved data and operation

Poses and action shortcuts are stored only in this browser's local storage. Export downloads JSON containing those records. Shortcuts reference `.d6a` files already installed on the robot; this interface does not upload or generate action files. Presets are not an inventory of installed files; the robot validates a filename when it is requested.

The app polls read-only position/IMU/recovery data only after a robot has been selected. It sends motion, configuration and calibration commands in response to user actions. Opening Control attempts to start its camera once per connection; Start camera retries failures. Held keyboard movement works only in mode 1 (Control), Manual PC tab, after Start. It uses the Pi's PC movement API (`StartPCMovement`, `RenewPCMovement`, `StopPCMovement`, `GetPCMovementStatus`). Each key press gets a fresh token, and the browser renews it every 400 ms. The Pi stops by itself 1800 ms after the last renewal, even if the gateway or network fails. Release, window blur, a hidden page, navigation, a mode change and disconnect stop renewing and request Stop. Stop means *requested*: the Pi finishes the current gait segment and end transition, then runs `stand_slow` itself, so the website sends no extra stand for held movement. Movement-button clicks and action-library playback still run one `RunActionFrom` action and finish with `stand_slow`. There is no step-count selector. Saved poses and individual joint edits retain their positions. A behavior started by this tab receives a heartbeat while the tab is visible. Software stop requests do not provide a hardware emergency stop or confirmation that all motion has finished. Uncertain failed writes are never automatically retried; action sequencing waits/rechecks only an explicit busy-player rejection, for up to two minutes.

## Robot control page

- **Sidebar:** the robot's 18 modes. Selecting a mode only selects it. If a task is running, it is stopped first. Nothing runs until you press **Start**. Leaving the Control page also stops the running mode.
- **Camera:** stays visible in every mode, above the compact controls. While a mode runs, the camera shows that function's processed output, when the robot supplies frames.
- **Mode 1, Control:** has two tabs.
  - **Manual PC:** while started, these keyboard shortcuts work:

    | Key | Action |
    | --- | --- |
    | W / S | Walk forward / backward |
    | A / D | Rotate left / right |
    | Shift+A / Shift+D | Shift sideways |
    | Arrow keys | Move the head gradually while held |
    | Home | Center the head |

    Shortcuts are ignored while typing in a field or while a dialog is open. Head and body keys work at the same time.
  - **Speed:** there is no Slow / Normal / Fast selector. Held keys and the movement buttons use the shared **Walking speed · Action duration (seconds)** panel, the same values as the gamepad (longer is slower; not a measured speed; **not yet validated for physical stability**). See [Keyboard speed from Walking speed](#keyboard-speed-from-walking-speed). Pressing or releasing Shift while a key is held keeps the same token, so the Pi changes gait without standing in between.
  - **Movement buttons:** each click plays one action with `RunActionWithSpeed`, at the same timing factor a held key in that direction would use. The Pi stands up by itself afterwards, and the website waits until `GetPCMovementStatus` reports `active:false`, showing the Pi's `error` if it reports one. The ■ in the movement pad stops the movement (`StopPCMovement`) while the mode keeps running.
  - **Head pad:** four arrows, gradual while held, plus **Center**. It appears only on this tab. The arrows send raw `set_pwm_servo` steps (servo 1 is tilt, servo 2 is pan). **Center** and the Home key call the robot's `CenterHead`, which moves to the center saved on the Pi. The website does not change the saved centers; head calibration will be added later.
  - **Gamepad:** a physical controller connected to the robot. Start hands control to the robot's `joystick.service`; Stop pauses that service again.
  - **Fall recovery:** with AUTO stand up on, a banner above the camera shows the recovery and the robot waits for **Continue** or **Stay stopped**. See [Mode 1 fall recovery and approval](#mode-1-fall-recovery-and-approval).
- **Mode settings:** only settings with reliable API acknowledgements are shown. These are the tracking point and threshold for modes 2 and 5, and LAB colour profiles for mode 9. Line following (mode 4) has an ordered workflow: **Start Mode 4** (the normal Start; it only opens camera processing and the robot does not walk yet), **Select line** (then click once on the line in the camera; the point is mapped through the letterboxed picture and shown with a marker and X/Y), and **Apply line and start following**, which sends `SetThreshold(4,threshold)` once and then `SetPoint(4,[x,y])` once (threshold 0–1, default 0.30), so no new line target is active while the threshold write is uncertain; if the threshold is certainly refused, the point is not sent. These Mode 4 setters return no result on the current Pi and report a failure/timeout even when applied, so they are never retried; success is shown only when a read-only `GetRGBValue(4)` check reports the picked line colour, otherwise the page says the line was not confirmed and asks you to choose again. **Clear / choose again** and **■ Stop** sit next to Apply. Stop, mode change, Reset, Restart, Reboot and disconnect forget the line; fall-recovery Continue keeps the colour the Pi preserved but drops any draft marker. Mode 4 fall recovery (banner, popup, Continue / Stay stopped) appears only when `GetAutoStandUpStatus.supported_modes` includes 4; the current Pi software does not report it yet.
- **Global bar:**
  - **AUTO stand up** asks for confirmation before changing.
  - **Stop** stops every task and works even while another request is pending.
  - **Reboot system** (one button; replaces the former Reset robot and Restart program buttons on this page) asks for confirmation and warns to hold or support the robot. The gateway then stops every mode and movement and reboots the whole Raspberry Pi over SSH (`systemd-run --on-active=2 systemctl reboot`, so SSH can answer first). The robot is offline for about a minute; a hung program does not prevent the reboot. Not yet verified on the robot; it needs passwordless `sudo` for `systemd-run` on the Pi.
  - Stop, mode switches, Gamepad and Reset first stop PC movement and **wait until the Pi reports `active:false`**. An error reported by the Pi is shown, and the switch does not continue.
  - **Restart program** (Settings → Board connection only) asks for confirmation. It then restarts only the robot application (`tonypi.service`), not the Raspberry Pi.

Gamepad control, Restart program and Reboot system use fixed SSH commands from the gateway to `pi@192.168.0.205`, with the key `~/.ssh/codex_hiwonder_ed25519`. You can change these with `ROBOT_SSH_ADDRESS` and `ROBOT_SSH_KEY`. Without SSH, the other modes still start and stop through the robot API. Gamepad, Restart and Reboot then report that program control is unavailable.

AI keys are entered in password fields and are not saved to browser storage, displayed from the robot, included in exports, or logged by the UI. The gateway has no user authentication; retain its localhost default for local operation.

## Mode 1 fall recovery and approval

With **AUTO stand up** on and Mode 1 (Control) started, the robot stands up by itself after a front or back fall. After standing up it **stays paused until you approve**. The Pi side of this is described in `pi_pc_movement/MODE1_RECOVERY_APPROVAL.md`; the website follows that contract.

**Status of this feature:** tested with unit tests, in demo mode, and through the real gateway against a *simulated* Pi. It has **not been verified against the live robot**, and no fall or stand-up was performed. The Pi notes that its stand-up preparation has not been physically validated either.

What the page does (Manual PC and Gamepad tabs):

- **Stages:** a banner above the camera shows Fall detected → Preparing → Standing up → Verifying upright, plus Retrying with the attempt count, Awaiting approval and Recovery failed. It also shows the robot's `last_error`.
- **During recovery and approval:** body and head inputs and new action commands are blocked. Held keys and pointer input are released (`StopPCMovement`) and renewals stop. **Stop, the camera, the status and the mode Heartbeat keep working.**
- **The question:** "Robot recovered. Continue operations?" appears only when the robot reports `phase:"awaiting_approval"`, a `recovery_id` and `recovering:false`, at most once per `recovery_id`. The pop-up has **Stop mode**, **Stay stopped** and **Continue**. The same question stays in the banner.
  - **Continue** sends `ApproveRecovery(recovery_id)` once. Controls return only when the robot's `last_decision` for that ID says `approved` and `controls_held` is `false`. Then a fresh key press or neutral gamepad input is needed.
  - **Stay stopped** sends `DeclineRecovery(recovery_id)` once. The robot marks Control stopped; the page does the same, and Start begins a new session.
  - **Closing the pop-up (×, Esc) never approves.** It is not reopened by later polls.
- **Uncertain results:** after a timeout or a lost reply, the request is **never sent again**. The page reads the status, and keeps reading it, until `last_decision` for that ID shows what happened. "Check status" re-reads it on demand. A clear refusal from the robot (for example "Robot is no longer upright") is shown as such.
- **Invalidation:** Stop, Reset, a mode or tab change, Start, Restart program and AUTO stand up off cancel a pending question. A new robot, a reconnect or demo on/off forgets everything.
- **Older Pi software** (phase `resuming`, no `controls_held`) resumes by itself. The page shows the stages, pauses its own inputs and says approval is not available. Approval is offered only when the status contains `controls_held` and `awaiting_approval` **and** the gateway registers both requests.

### Pi contract used

Requests (JSON-RPC on port 9030; success `[true, payload, method]`, rejection `[false, {"error": "..."}, method]`):

| Method | Params | Gateway | Website use |
| --- | --- | --- | --- |
| `GetAutoStandUpStatus` | `[]` | read-only | Polled every 600 ms while Mode 1 runs (also works on older Pi software) |
| `GetRecoveryStatus` | `[]` | read-only | Registered; same state as above |
| `SetAutoStandUp` | `[true]` / `[false]` | write | Off also cancels a pending question |
| `ApproveRecovery` | `[recovery_id]` | write; ID must be 32 lowercase hex characters | Continue |
| `DeclineRecovery` | `[recovery_id]` | write; same ID check | Stay stopped |

Status fields read by the page:

| Field | Used for |
| --- | --- |
| `phase` | `pausing` (shown as Fall detected), `preparing`, `standing_up`, `verifying`, `retrying`, `awaiting_approval`, `failed`, `cancelled`; also `monitoring` / `disabled`, and `resuming` from older software |
| `recovery_id` | Which recovery the question belongs to; null after a decision |
| `attempt`, `max_attempts` | "Attempt N of 3". During `retrying` the Pi still reports the failed attempt, so the page shows the next one |
| `recovering` | The question waits until this is `false` |
| `awaiting_approval`, `controls_held` | Approval support is detected from these; inputs stay paused while `controls_held` is `true` |
| `requires_fresh_input` | Always true; the page never replays key presses |
| `last_error` | Shown as "Robot message" |
| `last_decision` | `{recovery_id, decision, time}` with `approved` / `declined` / `cancelled`; the only source of truth for what happened |

Gateway answers: `ROBOT_REJECTED` (the robot said no; nothing changed) and `ROBOT_BUSY` (the gateway sent nothing) are certain. Any other error is treated as uncertain.

### Remaining work on the robot

1. Confirm that the installed Pi software matches `MODE1_RECOVERY_APPROVAL.md`: read `GetAutoStandUpStatus` once and check for `controls_held`, `awaiting_approval` and `last_decision`.
2. Supervised physical test of front and back falls: preparation, retries, the pause before approval, Continue, Stay stopped, Stop during each stage, and a gamepad returning to neutral.
3. Verify that the Pi rejects a duplicate or stale `ApproveRecovery` after a gateway timeout, as documented.

## Status page, servo setup, board connection and action durations

Added for the Pi contracts in `pi_pc_movement/` (`SERVO_STATUS_API.md`, `BOARD_COMMUNICATION_API.md`, `ACTION_FOR_DURATION_API.md`, `JOYSTICK_MOVEMENT_TIMING_API.md`). Tested with unit tests, a simulated gateway and the browser demo only — **not against the live robot**.

### Status → Positions (`/status`)

- Robot photo (`imag/robot_front.jpg`) with 16 orange position cards and dotted lines to the joints, drawn as one SVG (the page's Content-Security-Policy blocks inline styles). No language buttons.
- Values are **measured positions** from `GetBusServosStatus`, not commanded targets, for IDs 1 … configured servo count. Read-only: nothing moves.
- The gateway route `POST /api/robots/:id/servo-status {ids}` reads batches of 16, re-reads IDs the Pi skipped for its 3-second budget in batches of 4 (at most twice), and keeps one result per ID. One missing servo shows "No response" on its own card; the robot is not marked offline. Requests never overlap (same request joins; others get `ROBOT_BUSY`).
- The page polls one request at a time (1.5 s after each answer, 5 s while the robot refuses), only while Status → Positions is open, the tab is visible, a robot is connected and no write is running. Unsupported (`ROBOT_METHOD_MISSING` / not in the catalog) and disconnected stop live readback. States shown distinctly: Loading, No response, Skipped, Robot refused, Disconnected, Unsupported.
- The Pi refuses diagnostics while a mode or movement runs; the page shows its reason.
- Temperature for several servos is **not supported** by this board and is not requested. The unaddressed single-servo diagnostic is used only in Set ID.

**ID-to-joint mapping is NOT verified.** No verified mapping exists in this project or the Pi sources. Card placement reuses the website's existing illustrative order (`ui-core.mjs` `servoNames`: 1–3 right arm, 4–6 left arm, 7–11 right leg, 12–16 left leg) and the page labels the diagram "Diagram mapping unverified". The ID list below the diagram is labelled by bus ID only and is exact. To confirm: on the robot, read each joint's position while moving that one joint by hand (torque off, supported), record which ID changes, then update `JOINTS` / `LEFT_IDS` / `RIGHT_IDS` in `components/servo-diagram.mjs` and set `MAPPING_VERIFIED = true`.

### Status → Set ID (`/status/set-id`)

Locked until **Get Status** passes three visible checks, in order: (1) the **active** board connection is USB (`GetBoardCommunication`), (2) the user confirms in a dialog that exactly one bus servo is physically connected (the board cannot count servos; a reply is not proof), (3) `GetSingleBusServoStatus(true)` returns a valid reply (a device node alone is not proof). Then ID, temperature, voltage, position, offset and limits are shown, and Current ID (prefilled) / New ID unlock. **Set ID** sends `SetBusServoID(old, new, true)` once:

- verified → the setup stays valid with the new ID (no repeated prompts for the next edit);
- refused by the Pi (e.g. different ID connected) → locked, press Get Status;
- uncertain (`id_change_not_verified`, timeout, lost reply) → "Outcome uncertain — the ID may already have changed", locked, **never retried**.

Robot change, disconnect, demo on/off, saving a board channel, Restart program and failed reads lock it again. The gateway route `POST /api/robots/:id/servo-setup` repeats the confirmation (`confirmSingleServo === true`) and active-USB checks itself; the Pi re-reads the current ID and preserves settings. IDs 0–253; 254 (broadcast) is refused at every layer. The demo does **not** simulate this diagnostic (it reports that a physical robot is needed).

### Status → Servo count (`/status/servo-count`)

`GetServoCount` / `SetServoCount`, 1–253 (the Pi's `save_servo_count` bounds). This is the configured count, not discovery or ID assignment. After saving, the Status ID list is re-read. Settings → General now shows the count read-only with a link here, so there is only one editable control.

### Settings → Board connection

Shows **active** (in use now) and **saved** (used after restart) connection, device node presence, `restart_required`, and the protocol facts: USB HID has no UART baud rate; UART/GPIO is `/dev/ttyAMA0` at 9600 baud. Saving (`SetBoardCommunication`, with a confirmation) does not switch the open connection. When `restart_required`, the panel offers the existing confirmed **Restart program**: it restarts TonyPi and stops `joystick.service`, which starts again with the saved connection the next time Gamepad is started. The Raspberry Pi is never restarted. The Pi refuses saving while moving or while a mode is loaded.

### Control → Walking speed: one Action duration (seconds) input for keyboard and gamepad

The same **Walking speed** panel (`walkingSpeedPanel()` in `components/action-timing.mjs`, one shared state) appears on both the Manual PC and Gamepad tabs. Saving an action's duration sends `SetJoystickActionDuration`. The gamepad and the keyboard both read that saved value; the panel's **Keyboard** column shows what a key press will use (seconds per action and the timing factor).


`GetJoystickMovementTiming` / `SetJoystickActionDuration` per action (go_forward, back_fast, turn_left, turn_right, left_move, right_move). Longer = slower; no m/s. Limits come from the getter for **each** action (go_forward 0.5–3.0 s inclusive). The table shows saved values and, separately, the applied values from the joystick process: Applied / Saved-pending (revisions differ: applies after release, standing and a new movement) / Not loaded yet / **Applied value unknown** when `runtime` is `null`. It refreshes every 2 s while the tab is open. Opening the tab or saving never starts the robot; Start remains the only way.

### Run one action (removed from the page)

The Run once panel was taken out of the Control page. The gateway still supports `POST /manual-movement {action:"duration"}` → `ActionForDuration` (sent once, never resent) and its tests remain, so it can be brought back without backend work.

### Keyboard speed from Walking speed

Held W/A/S/D and the movement buttons walk at the shared Walking speed, like the gamepad. The Pi has **no** per-action duration setting for keyboard walking: `pc_movement.py` `start(direction, speed, token)` takes one timing factor (`SetMovementTiming`, 0.85–3.0) that scales the gait start, every repeated step and the gait end, while `stand_slow` keeps its own timing. That is exactly how the joystick applies its durations, so the gateway (`backend/src/services/keyboardTiming.cjs`) uses:

```text
factor = saved action duration ÷ the action's original duration   (from GetJoystickMovementTiming)
forward 1.0 s ÷ 0.5 s = ×2.00 (twice as slow)
```

For each **new** key press the gateway reads the saved duration and the robot's current factor (both read-only). Only if the factor differs does it wait until the robot is idle (the previous press may still be standing) and send `SetMovementTiming` with slow = normal = fast = factor. Then it sends `StartPCMovement(direction, "normal", token)` and returns the timing it used, which the page shows next to the movement. A movement-button click sends `RunActionWithSpeed(action, factor)` directly and writes nothing.

Limits, shown on the page:

- **One factor per key press.** Pressing or releasing Shift while a key is held changes direction with the same token, and the robot keeps the factor the press started with (it accepts a new factor only while idle).
- **Keyboard range ×0.85–×3.00.** For every action except forward this covers the Pi's whole duration range (0.85–3 × original). Forward's original is 0.5 s, so the keyboard reaches at most **1.5 s**, while the gamepad allows 3.0 s. A longer saved forward value walks at 1.5 s, and the Keyboard column says "keyboard maximum".
- **Nothing starts without a Walking speed.** If the durations cannot be read, or the factor cannot be written, the key press fails with a message and nothing is retried.
- The Slow / Normal / Fast values on the robot are overwritten by these factors. The website no longer uses them as a choice; the `POST /movement-timing` route remains.

It does not reuse the joystick setter, and never loops `ActionForDuration` for held keys.

### Native Pi support (optional future work)

A Pi endpoint for keyboard durations would remove the two limits above: forward up to 3.0 s, and each action keeping its own duration after Shift is pressed during a hold. Proposed names, mirroring the joystick API:

| Method | Params | Result |
| --- | --- | --- |
| `GetPCMovementTiming` | `[]` | `{revision, persisted, applies:"next_movement", actions:{go_forward:{duration_seconds, minimum_seconds, maximum_seconds, original_seconds}, back_fast, turn_left, turn_right, left_move, right_move}}` |
| `SetPCActionDuration` | `[action, seconds]` | same payload; same validation as `SetJoystickActionDuration` (aliases accepted, go_forward 0.5–3.0, others 0.85–3 × original) |

`StartPCMovement` should snapshot the saved durations when a new token starts (start/end transitions scaled by the same factor, `stand_slow` at its own timing), keep them for the whole held movement, and report `applied_revision` / `applied_actions` in `GetPCMovementStatus`. Decide and document whether `speed` is then ignored or kept as a multiplier.

Website integration point if that is added: register both names in `backend/src/domain/commands/actionTiming.cjs` (+ validation in `validateCommand.cjs`), save to it in `saveActionDuration` (`app.js`), and replace the factor step in `start()` of `backend/src/services/manualMovementService.cjs`. The page and the held-key logic need no other change.

## Held walking: continuity (web vs. physical joystick)

Investigation of "web-held walking pauses; the physical joystick (website bypassed) walks continuously". Findings from code (nothing was measured on the robot):

1. While a key was held, the page kept polling `GetBusServosPulse` every 2.5 s. On the Pi that is 16 sequential servo reads, and each read holds the same bus lock the gait player needs to write its next frame (`hardware_plugin.py` `transaction()`/`query()`), so reads can delay gait frames. The physical joystick test had no such traffic.
2. Renewals could stall: a renewal could wait up to 10 s in the browser, only one is in flight, and the browser sends only a few requests per host at once. The page was also running telemetry (3 reads), the recovery poll, Heartbeat and the 2 s Walking speed refresh. One slow renewal is enough to exceed the Pi's 1.8 s lease, after which the Pi ends the walk (`renewal_timeout`) and the next renewal is refused.

Fixes (website only; Pi lease and Heartbeat unchanged):

- **Quiet while moving** (`controls/motion-quiet.mjs`): while a key is held or a movement-button action runs, and for 4 s after release, the page skips joint/IMU telemetry, the Walking speed refresh and Status position polling. Renewals, Heartbeat and the fall-recovery poll keep running.
- **Gateway guard**: `GetBusServosPulse` (and `/servo-status`) answer `409 MOTION_ACTIVE` without contacting the robot while a key press is walking (until 3 s after its last renewal), so another tab cannot add bus reads either.
- **Renewals** (`controls/held-movement.mjs`): a renewal times out after 1 s in the browser, so a stuck request no longer blocks the next one. A renewal with no answer is a missed keepalive and the next 400 ms tick sends a fresh one; a renewal cannot start movement and the Pi refuses it once the lease has expired. If nothing is confirmed for 1.8 s, or the robot refuses, the press is stopped once and reported (`RENEWAL_LAPSED` / the robot's reason). Start and stop are still never retried.
- **Evidence on the page**: after release the movement line shows `last hold: N renewals, longest gap X ms`. Gaps near 1800 ms mean the lease lapsed. The Pi journal line `PC movement renewal timeout renewals=… gap_ms=…` confirms it on the robot side.

Unchanged and verified by tests: one press = one token = one `StartPCMovement`, `RenewPCMovement` every 400 ms, no stop/stand/`ActionForDuration`/`RunActionFrom`/timing write while holding (Walking speed is read once per press), exactly one stop on release, blur, hidden page, disconnect or fall recovery.

Not verified on hardware: whether the bus reads were the cause of the visible pause. Please repeat the physical test through the website and note the `last hold` line and the Pi journal.

## Development and verification

```powershell
npm test
```

Tests use simulated robots and SSH. They check backend contracts, discovery/validation, all page routes and module assets, frontend payload compatibility, URL sanitization, stored-record validation and local demo isolation. They also cover the Control page rules: selecting never starts a mode, Stop cancels a pending Start, a second Stop joins the first, Reboot asks first and stops every task before rebooting the Pi, Restart program never reboots it, and head control moves gradually and stops on release. Mode 1 recovery tests cover the stages, the input pause, the single Continue / Stay stopped request, timeouts, stale IDs, invalidation and older Pi software. Browser QA exercises demo operation without sending physical robot commands. Live camera output per mode, head direction and limits, gamepad hand-over, Reset and Restart still require verification on the connected robot.

Frontend files live in `frontend/public`. Edit `tokens.css` for the theme, `pages/*.mjs` for page layouts, and `app.js` for interactions. `views.mjs` is the page registry. See [frontend/BEGINNER_GUIDE.md](frontend/BEGINNER_GUIDE.md) for a guided introduction. Backend route changes require a server restart; frontend changes need a browser refresh. See [backend/README.md](backend/README.md) for LAN discovery and gateway configuration.
