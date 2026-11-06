# Mode 2 ball selection: Manual and Automatic

Date: 2026-11-06 · Task: `pi_pc_movement/CLAUDE_MODE2_SELECTION_TASK.md`

**Status:** implemented and applied to the main checkout (`website_ui_control_robot`, branch `control-layout`, not committed). Full suite: **379/379 pass** in main. Real-browser QA ran in the demo workspace only. **Not tested on the robot yet.** There were no Pi calls, SSH, motor commands or backend restart.

## 1. What the operator sees (Mode 2 only)

There is a new **How to pick the ball** block in the Kick ball rail, with two radio options: **Manual** ("You click the ball") and **Automatic** ("Find a ball by color"). The large camera, the sidebar, Start, the top **■ Stop**, AUTO stand up and Reboot all stay where they were.

- **Choose the method and color before Start.** While Mode 2 runs (or a request is busy), the radios are disabled and show: "Stop Mode 2 to change the method or color." Changing them cannot stop a target that is already running on the Pi, so the page does not let them change mid-run.
- **Manual:** **Select ball** arms selection. The camera gets a crosshair cursor and a "Click the ball" label. One click on the picture stores a draft point and shows a marker. Status reads "Selected point: X … · Y …. Nothing is sent until Apply." **Cancel selecting** and **Clear** are available. X/Y fields stay visible and editable; typing both valid values also counts as a selection. Clicks while not armed do nothing in Mode 2. Clicks on the letterbox bars are ignored. There is no 0.5/0.5 default any more: the fields are empty until a real selection.
- **Automatic:** you choose a color swatch (Red, Green or Blue), then press **Find ball** ("Finding…"). The result is one of:
  - "Candidate found: X · Y". A green bounding box and sample-point marker are drawn on the camera, and X/Y fill in read-only.
  - "No matching ball found…".
  - "No single ball found: N similar red round shapes… Remove the extras or use Manual."
  - "…no solid red area to sample (glare or a hole)…".
  - "Find ball failed: <gateway reason>".

  A candidate is valid for **15 s**, then shows "expired, press Find ball again". Short limitation copy says this is color matching, not object recognition.
- **Apply ball target** is enabled only when all of these hold: Mode 2 is started, a current valid selection exists for the chosen method, no Find is in flight, and no other request is busy. Otherwise the reason is shown under the button ("Available after Start.", "Select the ball first.", "Press Find ball first.", "The candidate is too old…"). After a successful Apply, the point counts as used: "Target applied at X · Y. Select/Find again to change it."
- **Warning next to Apply:** the existing "may move right away… approach, turning, side-stepping and kick" text, plus: "Select ball and Find ball only read the camera, but Mode 2 keeps running on the robot until you press Stop." It does not claim a global motor pause.
- **Preserved:** all prior Mode 2 preparation items (floor, space, lighting, solid-color ball, 40–60 cm, 640 × 480), the threshold help and default 0.3, own action timing, AUTO stand up (Mode 1 only), the software-stop limitation and "What to check". Steps 2 and 3 of "How to run it" now describe choosing the method before Start and Select/Find after Start.

### When the selection is cleared

The draft point or candidate is cleared, and any late Find reply is dropped, on:

- Stop, Start, Reset/Restart/Reboot, a mode change, or a heartbeat-loss stop (all go through `pause()` in the mode controller)
- a robot change, demo on/off, or a disconnect
- Start camera / Reconnect / Stop preview, Settings → Close preview, or a stream error
- a method or color change, Clear, or a newer Find

Late replies are rejected by checking a session number, a request token, the connection epoch, the method/color, and that the mode is still running.

## 2. API contract

`POST /api/robots/:id/ball-candidate` with body `{"color":"red"|"green"|"blue"}`. No other keys are accepted (`INVALID_PARAMS`). The request needs `Content-Type: application/json`, and GET is answered with 405.

- **What it reads:** the robot is resolved with `repository.requireRobot` (unknown → 404, conflict → 409, stale → 503). The gateway then fetches **one** JPEG from the fixed address `http://<discovered robot IP>:<CAMERA_STREAM_PORT, default 8080>/?action=snapshot`. The client cannot supply a URL, host, IP or port.
- **What it does not do:** it sends no RPC, takes no movement or write lock, and does no polling. The frame never leaves the PC.
- **Limits:**
  - timeout `SNAPSHOT_TIMEOUT_MS` (default 4000 ms; range 500–30000)
  - redirects are not followed
  - body at most 4 MB (checked on Content-Length and while streaming)
  - JPEG magic bytes are required
  - decode at most 2.1 MP (1920 × 1080) and 64 MB, checked from the header before decoding
  - one Find in flight per robot (`FIND_IN_PROGRESS`, 409)
- **200 with a match:** `{ robotId, color, capturedAt, found: true, frame:{width,height}, candidate:{ x, y, center:{x,y}, bounds:{left,top,right,bottom}, areaPx, radiusPx, sampleHalfPx } }`. All coordinates are normalized 0–1 against the real snapshot size. `x,y` is the point to send.
- **200 without a match:** `{ …, found: false, reason: "none"|"ambiguous"|"no-solid-interior", count? }`.
- **Errors:** `SNAPSHOT_UNAVAILABLE` (502: network or non-200), `SNAPSHOT_TIMEOUT` (504), `SNAPSHOT_TOO_LARGE` (502), `SNAPSHOT_INVALID` (502: not a JPEG, corrupt, or bad size), `INVALID_COLOR` (400). Any error clears the candidate and keeps Apply disabled.
- **Apply (unchanged Pi contract):** `SetPoint(2,[x,y])` → `SetThreshold(2,threshold)` → `GetRGBValue(2)`. `x,y` comes from the Manual draft or the Automatic candidate's verified sample point. The threshold comes from the field (default 0.3). Mode 5's Apply still reads its own fields exactly as before.
- **Demo workspace:** Find returns a simulated candidate, labelled "demo: simulated, no real picture" and "Demo candidate" on the overlay. Live mode always uses the fetched image.

## 3. Detector (`backend/src/vision/ballDetector.cjs`)

It is plain color matching, not AI and not general object recognition.

1. **HSV mask per named color:**
   - red: hue < 15° or ≥ 340°, s ≥ 0.45, v ≥ 0.25
   - green: hue 75–165°, s ≥ 0.35, v ≥ 0.20
   - blue: hue 195–255°, s ≥ 0.40, v ≥ 0.20

   The yellow Mode 2 overlay circle and crosshair fall outside all three ranges.
2. **Regions:** 4-connected regions are labelled with an iterative stack. Labelling stops after 4096 regions, and only the 32 largest regions get the shape tests.
3. **Shape filter:**
   - area ≥ max(40 px, 0.03 % of the frame) and ≤ 25 % of the frame (rejects specks and large background patches)
   - bounding-box aspect ≥ 0.6 (rejects bars)
   - hole-filled area ÷ box area between 0.62 and 0.90 (a disk is 0.785; rejects squares at 1.0 and diamonds or triangles at about 0.5)
   - solidity (matching pixels ÷ filled area) ≥ 0.6 (rejects thin rings and big hollow shapes)
   - at least 95 % of pixels within 1.2 × the equivalent radius of the centroid (rejects L-shapes and crosses)
4. **Ambiguity:** if a second round region is at least half the size of the largest, there is no answer (`ambiguous`). A clearly dominant region wins, and non-round same-color shapes do not count.
5. **Sample point:** this is the nearest pixel to the centroid, within 0.6 × the radius, whose square window (half-size 25 % of the radius, clamped to 1–10 px) is at least 97 % the chosen color. If none qualifies, the result is `no-solid-interior`. This keeps the point off a white highlight or hole, which matters because the Pi's ColorPicker samples around SetPoint.

**Limitations:** these appear in the UI copy, shortened.

- A same-colored cup, shirt, poster or the processed overlay can be mistaken for a ball.
- Strong glare, colored light or white balance can push the ball out of the hue range.
- A partly hidden ball or one at the frame edge may fail the roundness tests.
- Two similar balls give no answer; there is no candidate picker.
- The candidate is a proposal from one frame. It expires after 15 s, and the operator must check the box before Apply.

## 4. Tests

- **`backend/test/ballCandidate.test.cjs` (13 tests, new).** These use synthetic JPEGs encoded with jpeg-js:
  - an off-center red disk gives the correct center, bounds and radius
  - four positions give four different answers (not a constant center)
  - green and blue disks are found
  - a wrong color is not reported
  - noise, a thin ring, a square, a bar, a large background patch and a tiny disk are all rejected
  - two similar disks are ambiguous; a dominant disk wins; a disk next to a square is found
  - a white highlight in the center: the centroid pixel is white, but the returned sample is a red pixel outside the highlight
  - a ring-shaped "ball" with a big hole is rejected
  - the service uses the fixed URL with `redirect:'manual'` and rejects a bad color, extra `url`/`ip` keys and unknown robots without fetching
  - network failure, timeout, 503, 302, oversize (by header and by stream), non-JPEG, a truncated JPEG and a forged 4000 × 4000 header are all errors
  - only one Find runs per robot at a time
  - the HTTP endpoint against a local mock camera server: exactly one `/?action=snapshot` request, **zero robot RPC calls**, plus 405/400/404/415 validation, and 502 on a camera error
- **`frontend/test/mode2-ball-selection.test.mjs` (14 tests, new):**
  - Manual: arm, pick and clear send nothing; the point persists across renders; typed coordinates work
  - Select and Find are blocked before Start or without a frame
  - Automatic: the request posts only the color and uses the returned point and box; no-match, ambiguous, error and malformed replies keep Apply disabled; a candidate expires after 15 s
  - late replies are ignored after Stop, a color change, a robot or epoch change, a newer Find, or Clear
  - Stop, Start and a mode change clear the selection
  - Apply sends `SetPoint(2,[.7,.3])` and `SetThreshold(2,.3)` and uses the point up; a stale candidate sends nothing
  - the radios are locked while running; the demo candidate is labelled
  - letterbox-aware click mapping
  - Mode 5's Apply is unchanged, and Mode 1, 3, 9 and 13 show no ball UI
- **`frontend/test/mode2-kick-ball.test.mjs`:** five assertions from the earlier task were updated on purpose, because they encoded the old behavior this task replaces:
  - step 2/3 wording
  - fields now empty without a selection instead of 0.5
  - Apply disabled while running with nothing selected
  - the escape test now injects through the threshold
  - the Apply test now provides a selection

  All other prior Mode 2 assertions (preparation items, warning placement, copy limits, camera and Stop layout, Mode 5 exact HTML, other modes) are unchanged and pass.
- **`backend/test/http.test.cjs`:** the module-graph test now also requires `/controls/ball-selection.mjs`.
- **Browser QA:** headless Chrome with a throwaway gateway on a random port (discovery off), demo workspace only. Results:
  - Manual and Automatic flows end to end
  - Apply locked without a selection
  - radios locked while running
  - Stop clears the selection
  - the overlay is sized to the picture
  - Mode 5 unchanged
  - no console errors, exceptions or failed requests

  This ran against both the worktree and main.

## 5. Changed files (main checkout)

| File | Change |
|---|---|
| **New:** `backend/src/vision/ballDetector.cjs` | color detector (pure) |
| **New:** `backend/src/services/ballCandidateService.cjs` | bounded snapshot fetch, decode and detect |
| **New:** `backend/test/ballCandidate.test.cjs` | backend tests |
| **New:** `backend/package-lock.json` | lockfile |
| **New:** `frontend/public/controls/ball-selection.mjs` | selection state, Find, mapping |
| **New:** `frontend/test/mode2-ball-selection.test.mjs` | frontend tests |
| **New:** `MODE2_BALL_SELECTION_REPORT.md` | this report |
| `backend/package.json` | adds the dependency `jpeg-js` 0.4.4 (exact; BSD-3-Clause, pure JS, no dependencies) |
| `backend/src/config.cjs` | `CAMERA_STREAM_PORT` (8080), `SNAPSHOT_TIMEOUT_MS` (4000) |
| `backend/src/app.cjs` | creates the service (injectable for tests) |
| `backend/src/http/routes.cjs` | `ball-candidate` route; serves `controls/ball-selection.mjs` (camera-settings entries kept) |
| `backend/test/http.test.cjs` | module-graph check |
| `frontend/public/components/mode-settings.mjs` | Mode 2 rail with method, Manual and Automatic panels; `ballOverlay()`. Mode 5, 9, 4 and other output byte-identical |
| `frontend/public/components/control-camera.mjs` | overlay layer and `selecting` class (Mode 2 only) |
| `frontend/public/controls/mode-controller.mjs` | `pause()` clears the selection; Mode 2 Apply reads the selection; Mode 5 path untouched |
| `frontend/public/app.js` | wiring: ops `ball-select`/`ball-find`/`ball-clear`; radio change; typed X/Y; Mode 2 click only when armed; overlay placement; invalidation on camera, robot or disconnect changes. Camera-settings code kept |
| `frontend/public/control.css` | scoped `.kick-ball .ball-*` and `.ball-overlay` styles; `.control-camera-view` gets `position:relative` |
| `frontend/test/mode2-kick-ball.test.mjs` | the five updated assertions above |

These earlier uncommitted changes were left exactly as they were: `demo.mjs`, `pages/settings.mjs`, `components/camera-settings.mjs`, `controls/camera-settings.mjs`, `camera-settings.test.mjs`, the deleted `LIVE_MOVEMENT_DEBUG_REPORT.md` and `backend/movement-trace.jsonl`. Before copying, all 18 seeded files were hash-checked against main to confirm they had not changed, and main's previous versions were backed up to the job's tmp folder.

## 6. Activation (supervisor)

1. `backend/node_modules/jpeg-js` is already installed in main (`npm ci`). On any other copy, run `npm.cmd ci` in `backend/`.
2. Restart the local backend when it is idle. This is needed for the new route, `jpeg-js` and the new module path. Frontend files are served `no-store`.
3. **Read-only checks to do first on the real robot:** confirm `http://<robot IP>:8080/?action=snapshot` returns a single JPEG while Mode 2 runs. This is the standard path for the MJPEG server that serves `/?action=stream`, but it has **not been verified live** from here. If the Pi's server uses a different path or port, set `CAMERA_STREAM_PORT`, or change `SNAPSHOT_PATH` in `ballCandidateService.cjs`. Until this works, Find shows "Find ball failed: …" and Apply stays disabled; it never fakes a candidate.
4. On the robot, check that the Pi's `GetRGBValue` after Apply matches the chosen color. Also tune the HSV ranges against the real ball and lighting if needed (`COLORS` in `ballDetector.cjs`).

Nothing was committed. The isolated worktree `.claude/worktrees/mode2-selection` (branch `mode2-ball-selection`, uncommitted) holds the same files and can be removed with `git worktree remove --force .claude/worktrees/mode2-selection && git branch -D mode2-ball-selection`.
