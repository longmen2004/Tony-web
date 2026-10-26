# Learn the frontend one file at a time

This app uses ordinary HTML, CSS and JavaScript. There is no framework, build step or new package to install. Start with `npm start` from the project folder, then open http://127.0.0.1:3000. If that port is occupied, set `$env:PORT = '3001'` before starting and open port 3001 instead.

Choose **Explore demo** while learning so your experiments do not operate a real robot.

## 1. Follow the startup path

```text
public/index.html       Shared header, navigation, footer and empty page container
       |
public/app.js           Starts the app, keeps state, handles events and commands
       |
public/views.mjs        Selects the matching page function
       |
public/pages/*.mjs      Builds the selected page's HTML
       |
components/ + shared/   Reusable pieces of that HTML
```

The browser opens `index.html`, which loads `app.js` with `<script type="module">`. A JavaScript module is simply a file that can share functions with other files using `export` and `import`. The `.mjs` extension identifies JavaScript modules. Keep running through the backend; opening the HTML file directly will not provide module routes or the robot API.

## 2. Find the right file

All paths below are relative to `frontend/public/`.

| You want to edit... | Open... |
| --- | --- |
| Shared header or footer | `index.html` |
| Overview layout and hardware inventory | `pages/overview.mjs` |
| Control page layout (sidebar, camera, tabs, global bar) | `pages/control.mjs` |
| Names and descriptions of the 18 robot modes | `controls/modes.mjs` |
| Select / Start / Stop / Reset / Restart / AUTO stand up | `controls/mode-controller.mjs` |
| Held-key movement and Shift key mapping | `controls/held-movement.mjs` |
| Head arrows (gradual movement while held) | `controls/head-control.mjs` |
| Speed profile rules (0.85–3.0, slow ≥ normal ≥ fast; demo and the /movement-timing route) | `controls/movement-timing.mjs` |
| Keyboard speed from Walking speed (factor = duration ÷ original) | `backend/src/services/keyboardTiming.cjs` (gateway) and `keyboardTiming()` in `controls/action-timing.mjs` (display, demo) |
| Settings shown for modes 2, 5 and 9 | `components/mode-settings.mjs` |
| Camera panel shown in every mode | `components/control-camera.mjs` |
| Control page styling | `control.css` |
| Action library layout | `pages/actions.mjs` |
| Camera and vision layout | `pages/vision.mjs` |
| Settings tabs (General / IMU Calibration) | `pages/settings.mjs` |
| IMU readings and calibration (Settings → IMU Calibration) | `components/imu-calibration.mjs` |
| The six calibration poses: order, pictures, instructions, tolerance | `CALIBRATION_POSES` and `POSE_TOLERANCE_G` in `components/imu-calibration.mjs` |
| Final six-pose check: which poses to redo, when Save unlocks | `components/imu-validation.mjs` (`sixPoseCheck`, `canSaveCalibration`) |
| Calibration photos | `imag/` (`robot_front.jpg`, `robot_left.jpg`, `robot_right.jpg`, `robot_back.jpg`) |
| Stand-up recovery panel (Actions page) | `components/recovery-panel.mjs` |
| Mode 1 fall recovery: stages, input pause, Continue / Stay stopped rules | `controls/recovery-monitor.mjs` |
| Mode 1 fall recovery banner above the camera | `components/recovery-status.mjs` |
| "Robot recovered. Continue operations?" pop-up | `index.html` (`#recovery-dialog`) |
| Demo fall recovery (the simulated robot) | `demo-recovery.mjs` |
| "What we can hear" feedback panel (Settings → General) | `components/feedback-panel.mjs` |
| Page addresses, Settings tabs and old-link redirects | `ui-core.mjs` (`pages`, `settingsTabs`, `routeFromPath`) |
| Settings layout | `pages/settings.mjs` |
| Robot illustration panel | `components/robot-stage.mjs` |
| Recent activity list | `components/activity-list.mjs` |
| Offline/demo notice | `shared/connection-notice.mjs` |
| Common panel headings, status tags and disabled-button rules | `shared/view-helpers.mjs` |
| Navigation labels, API request helper and protocol utilities | `ui-core.mjs` |
| What happens when a button is clicked | `app.js`, inside `perform()` |
| Colors | `tokens.css` |
| Spacing, layout and responsive styles | `Style.css` |

## 3. Understand a page function

Each page exports a function that receives `state` and returns an HTML string:

```js
export function examplePage(state) {
  return `<section><h2>Hello robot</h2></section>`;
}
```

Backticks create a template string. `${value}` inserts a JavaScript value into it. `state` is the current browser-tab memory: selected robot, servo readings, demo mode and UI selections. It is defined in `app.js` and passed to the page by `render()`. Pages describe what to display; they do not send commands while rendering.

For text from a robot or input, use the existing `esc()` helper to make it safe for HTML:

```js
import { esc } from '../ui-core.mjs';

export function examplePage(state) {
  return `<h2>${esc(state.robot?.model || 'No robot selected')}</h2>`;
}
```

`../` means the parent folder. Here it goes from `pages/` up to `public/`. `?.` means “read this property only if the object exists.” `||` provides a fallback in this example.

## 4. Make your first edit

1. Open `public/pages/overview.mjs`.
2. Find `Make a move` and change that heading to `My robot controls`.
3. Save the file and refresh the browser.
4. Check Overview. Other pages should be unchanged.

Changing a layout or stylesheet only needs a browser refresh. Changing backend routes requires a server restart.

## 5. Understand buttons

A page can include a button such as:

```html
<button data-nav="settings">Open settings</button>
```

`app.js` listens for clicks and reads `data-nav` to switch pages. Existing robot buttons use `data-op`, which selects a case in `perform()`. A button's visible label and its operation name are different things: renaming its text does not change its behavior.

Shared display helpers keep repeated HTML consistent:

- `ready(state)`: whether a demo or configured online robot is available.
- `disabled(state, method)`: whether to add the HTML `disabled` attribute.
- `count(state)`: configured number of bus servos.
- `label(state)`: live, demo or offline telemetry label.
- `panelHead(...)`, `tag(...)`, `metric(...)`: common display pieces.

## 6. Add a page later

Create its module in `public/pages/`, import/register it in `views.mjs`, and add its navigation entry in `ui-core.mjs`. In `backend/src/http/routes.cjs`, register both the browser page URL and the new module file in the explicit frontend module list. This avoids module-loading 404 errors and keeps other folders private.

**Add a Settings tab instead** when the feature belongs in Settings, the way IMU Calibration does:

1. Build its HTML in its own file in `public/components/` (see `imu-calibration.mjs`).
2. Add `{ id, path, title, label }` to `settingsTabs` in `ui-core.mjs`. The path looks like `/settings/your-tab`.
3. Show it in `settings()` in `pages/settings.mjs` when `state.settingsTab` matches its id.
4. Register the path and the new module file in `backend/src/http/routes.cjs`.

The tab links use `data-nav="settings" data-settings-tab="..."`, so `navigate()` in `app.js` updates the address bar and the back button works.

**Old addresses** are listed in `legacyPaths` in `ui-core.mjs`. For example, `/sensors` opens Settings → IMU Calibration. The server also answers `/sensors` with a redirect.

Run `npm test` from the project root after a change. Tests use simulated robots.

## 7. Use the Control page

The sidebar lists the robot's 18 modes. Clicking one **only selects it**. If another mode is running, it is stopped first. Nothing runs until you press **Start**. The camera stays above the controls in every mode. While a mode runs, it shows that function's processed output.

Mode 1 (**Control**) has two tabs:

- **Manual PC.** After Start, hold W to walk forward, S backward, and A/D to rotate. Hold Shift+A/D to shift sideways. Release the key to stop; the robot finishes its step and stands by itself. The speed comes from **Walking speed · Action duration (seconds)** below the pad, the same setting as the gamepad (longer is slower; not a measured speed, and not yet validated for stability on the robot). Arrow keys move the head while held, Home centers it, and head keys work while you walk. Each click on a movement button runs one action. The ■ in the middle of the pad stops only the movement. The head pad's four arrows move the head gradually while held, and **Center** returns it to the calibrated center. Head buttons exist only on this tab.
- **Gamepad.** This means a physical controller plugged into the robot, not into your PC. Start hands control to the robot's gamepad service.

The bar above the sidebar works in every mode:

- **AUTO stand up** always asks before changing.
- **Stop** stops everything, even while another request is still running.
- **Reset robot** stops tasks and asks the robot to `stand_slow`, keeping AUTO stand up as it was.
- **Restart program** asks first, then restarts only the robot application. The Raspberry Pi stays on.

### How a click becomes a robot request

```text
pages/control.mjs              <button data-op="mode-start">Start</button>
        |  click
app.js  perform('mode-start')  -> forwards mode operations
        |
controls/mode-controller.mjs   start(): POST /api/robots/:id/control {action:'start', mode, method}
        |
backend/src/services/controlService.cjs   stops the old task, then LoadFunc + StartFunc
```

**Stop wins every race.** Each request started by `runWrite()` in `app.js` gets a number (`state.revision`). Stop, Reset and mode switches increase that number. An older Start then notices with `guard()` and ends quietly instead of marking the mode as running. The backend does the same with its own revision counter: a Start that is still loading a mode stops before `StartFunc`.

**Head control.** `controls/head-control.mjs` is shared by the on-screen arrows and the keyboard arrows. It sends one small `set_pwm_servo` step (20 µs) at a time. It waits for each reply before the next step, so steps never pile up. Raw `set_pwm_servo` is used instead of `SetPWMServo` because the latter adds an extra pan offset to calibrated values. Servo 1 is tilt and servo 2 is pan.

In demo mode, all of this runs in the browser and no request reaches a robot.

**Held walking.** `controls/held-movement.mjs` talks to the Pi's PC movement API through the gateway:

```text
key down  -> start(direction, NEW token)           e.g. start('forward', 'a1b2...')  (speed: Walking speed)
held      -> renew(token) every 400 ms
Shift change while held -> start(new direction, SAME token)
key up    -> stop(token), sent at once even if start has not answered yet
```

- **The Pi does the walking.** It plays the start transition, repeated steps and end transition, then `stand_slow`, so the website never sends actions or a stand for held keys.
- **The Pi stops by itself** if renewals stop for 1800 ms, so a crashed browser or gateway cannot leave it walking.
- **Auto-repeat is ignored.** Holding a key fires many `keydown` events; `app.js` ignores those with `event.repeat`.
- **Nothing is retried.** A failed or uncertain request is reported, and you press the key again.

The server side is `backend/src/services/manualMovementService.cjs`. If you press a key while the previous press is still standing, it waits until the Pi reports `active:false` and then starts. `stopAll()` is used by Stop, mode switches and Gamepad: it stops any session, waits for `active:false`, and reports the Pi's `error` if the session failed. Stop acknowledgement means *requested*, not finished. The robot stops cooperatively; this is not a hardware emergency stop.

**Keyboard speed.** The page sends no speed. For each new key press the gateway (`backend/src/services/keyboardTiming.cjs`) reads the saved Walking speed and works out the robot's timing factor:

```text
factor = saved duration ÷ original duration      forward: 1.0 s ÷ 0.5 s = ×2.00
```

If the robot has a different factor, the gateway waits until the robot is idle, saves the new factor (`SetMovementTiming`), and then starts the walk. Shift during a hold keeps the factor. The factor goes up to ×3.00, so keyboard forward is at most 1.5 s.

**Movement buttons** (one click = one action). `stepAction()` in `app.js` sends `{action:'step', direction}`. The gateway then does three things:

1. Reads the Walking speed for that direction and works out the same factor.
2. Calls `RunActionWithSpeed(action, factor)`.
3. Polls `GetPCMovementStatus` until `active:false`.

The Pi stands up by itself afterwards, so no `stand_slow` is sent. The ■ button sends Stop for that click.

**Speed profiles.** `controls/movement-timing.mjs` holds the rules for the robot's Slow / Normal / Fast multipliers: each value from 0.85 to 3.0, and slow ≥ normal ≥ fast. The page no longer offers a choice between them (the keyboard factor above overwrites all three); demo mode and the gateway's `/movement-timing` route still use the rules. A *movement duration multiplier* scales the time of every servo frame, so 2.0 is twice as slow and 1.0 is the original timing.

**Head Center** calls the robot's `CenterHead` command, which uses the center saved on the Pi.

Action-library playback (the Actions page) still runs one `RunActionFrom` action and then `stand_slow`.

`backend/src/services/actionSequence.cjs` sequences actions with the existing API. `RunActionFrom` acknowledges the start, so immediately sending `stand_slow` would usually be rejected. The helper waits/rechecks only the exact robot response `another action is still running`, for up to two minutes. It stops checking as soon as standing is accepted, or if cancelled. It never retries an uncertain network failure or other rejection. A new movement likewise waits for standing to finish. Standing acceptance is still not physical pose verification; long routines exceeding the two-minute wait report a timeout.

**Fall recovery in Mode 1.** With AUTO stand up on, the robot stands up by itself after a fall. `controls/recovery-monitor.mjs` reads `GetAutoStandUpStatus` every 600 ms while Mode 1 runs:

```text
phase pausing / preparing / standing_up / verifying / retrying
        -> page pauses its inputs, releases held keys (StopPCMovement), shows the stage
phase awaiting_approval and recovering:false
        -> pop-up "Robot recovered. Continue operations?"  (once per recovery_id)
Continue      -> ApproveRecovery(recovery_id)   sent once
Stay stopped  -> DeclineRecovery(recovery_id)   sent once
result        -> read from the robot's last_decision for that recovery_id
```

- **Closing the pop-up is not approval.** The question stays in the banner above the camera and the pop-up does not come back.
- **Controls come back only after the robot confirms** (`last_decision` approved and `controls_held:false`). Then press the keys again; old key presses are never replayed.
- **A lost reply is never re-sent.** The page keeps reading the status and shows "could not be confirmed" until the robot's record says what happened.
- **Stop, Reset, a mode change and AUTO stand up off** cancel a pending question.
- **Stop, the camera and the mode heartbeat** keep working the whole time.
- **Older robot software** stands up and resumes by itself. The page then shows the stages and pauses its own inputs, but has no question to ask.

In demo mode, start Mode 1 and use **Simulate a fall** in the banner.

AUTO stand up may initiate recovery movement while enabled, independently of held-key controls. Before operating hardware, verify the named action files and physical behavior on your robot. UI/demo tests do not confirm live camera or movement behavior.

IMU calibration readiness lives in `components/imu-calibration.mjs`. It uses three
fresh raw readings spanning at least one second, retained over a three-second
window. A gap longer than 1.5 seconds resets the window. This is browser guidance;
the Pi checks stability across all capture samples. Pose tolerance comes from the
active job, otherwise `GetIMUCalibrationSettings`; older APIs fall back to 0.20 g.
The installed Pi currently uses 0.25 g. Restart the local web backend after changing
its command catalog, then reload the browser. This does not require a Pi restart.
