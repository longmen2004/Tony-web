# Frontend V1 to V2 migration map

Each page is migrated independently. `V2_ENABLED=false`, `ROBOT_UPSTREAM=v1`
and a development-only `?api=v1` switch provide rollback until V1 retirement.

| Page/feature | Current V1 calls | Proposed V2 resource/event |
|---|---|---|
| Robot selector/overview | discovery, hardware, health, telemetry RPC | `GET /robots`, `GET /robots/{id}/state`, state snapshot events |
| Status positions | `GetBusServosStatus` | `POST /servos/status-reads` (Phase 4 step 2, read behind the flag), `servo.status` event not used |
| Set servo ID | board communication, single status, `SetBusServoID` | `POST /servos/id-changes` for the write only (Phase 4 step 4, behind the flag); board check and isolated-servo diagnostic stay V1 (no V0.1 equivalent; `status-reads` is not one) |
| Servo count | `Get/SetServoCount` | **Deferred:** `/hardware/servo-configuration` is not in V0.1 |
| Board transport | `Get/SetBoardCommunication` | `GET/PUT /hardware/board-channel` (Phase 4 step 3, behind the flag; PUT with `If-Match`) |
| Camera settings | camera config/status/preview RPC | `GET/PUT /camera/config` for the saved config (Phase 4 step 5, behind the flag; PUT with `If-Match`); live status, camera events and **preview stay V1 (deferred)** |
| IMU calibration | IMU calibration RPC family | `POST /imu/calibration-jobs` and progress events; job query/capture/save **deferred** |
| Action library | `RunAction*`, stop methods | `POST /actions/{actionName}/playbacks`, command events |
| Pose Designer | user-action and preview RPC family | `GET/POST /actions` for the saved actions list and Save / Save as only (Phase 4 step 6, behind the flag); open, rename, delete, play, preview, release/hold/capture and both stops **stay V1** (the Pi reports acceptance only, no completion status, so `/pose-previews` and playbacks are deferred) |
| Manual keyboard | PC movement start/renew/stop/status | `/motion/leases`, `/motion/walk`, motion events |
| Gamepad | control start/stop plus program status | `/motion/leases` owner `gamepad`; program capability |
| Modes | `LoadFunc`, `StartFunc`, `StopFunc`, `UnloadFunc` | Start (`PUT /mode-session`) and the stop before a mode switch (`DELETE /mode-session`) are behind the V2 flag (Phase 5 step 3); the Control page syncs with `GET /mode-session` and uses it as the single readback for an uncertain Start/stop (Phase 5 step 4); Stop Task / Reset (`stand_slow`), Restart, Reboot and the heartbeat **stay V1** |
| Mode targets | `SetPoint`, `SetThreshold`, LAB/RGB methods | **Deferred:** mode-specific target/settings resources are not in V0.1 |
| Recovery | auto-stand/recovery status and decisions | `GET /recovery` and `POST /recovery/{id}/decisions` are behind the V2 flag; AUTO stand-up setting writes stay V1; recovery events are deferred |
| Restart/reboot | gateway control/SSH | **Deferred:** resources are not in V0.1; advertise separate capability flags only |

## Phase 4 recovery status and decisions

- Recovery polling uses `GET /recovery` in V2 mode and maps `source_phase` back to the existing detailed Pi phases used by the UI. A failed read may fall back once to the read-only V1 status call.
- Continue / Stay stopped sends one `POST /recovery/{id}/decisions` and reconciles its command result. Once that POST may have left the browser, it is never repeated and no V1 decision is sent; later status polling and `last_decision` remain authoritative.
- `SetAutoStandUp` remains V1 because the V0.1 contract has no recovery-setting PUT. Recovery events are not used yet.

## Phase 5 mode-session backend

The Pi now exposes authoritative `GetModeSession`, and the compatibility gateway
implements `GET/PUT/DELETE /mode-session`. PUT uses the existing control service
(including mode switching, gamepad checks, cancellation and cleanup), requires an
idempotency key, then confirms `active` from the Pi. DELETE uses the existing Stop
interlocks and confirms `idle`. The frontend migration is Phase 5 step 3, below.

## Phase 5 step 3 status: Control -> mode Start / mode-switch stop

Still behind the same flag; **the default stays V1**, and demo mode always uses
V1. In mode `v1`, in any pre-send fallback, in demo mode, or for a robot ID V2
cannot address, the page sends the unchanged V1 `POST /control` and no V2
request.

Migrated (only `controls/mode-controller.mjs` `start()` and the stop inside
`select()`, through two injected hooks `startSession` / `stopSession` wired in
`app.js`; the controller imports nothing V2):

- Mapping (`bridge.mjs` `modeSessionTarget`): Mode 1 + Manual PC ->
  `{ mode_id: 1, input_method: 'manual_pc' }`; Mode 1 + Gamepad ->
  `gamepad`; Modes 2-18 -> `automatic` (the method tab only matters for
  Mode 1). Anything else is refused before sending.
- Client: `getModeSession(robotId)` (sanitized `{ loaded_mode_id, running,
  phase, last_error }`, used by the page since step 4), `startModeSession(robotId,
  { modeId, inputMethod, idempotencyKey })` (PUT, key required) and
  `stopModeSession(robotId)` (DELETE, the contract has no key here). Session
  mode sends `X-CSRF-Token` on both. Mutations, never retried; only a `202`
  with a command ID (and, if present, the exact `Location`) is accepted.
- Bridge `startModeSession` / `stopModeSession`, one write per user action:
  - One V1 request only when the route is not `v2`, the robot ID is not
    addressable, or no V2 request could be built (no credential / session
    CSRF token, status 0).
  - Otherwise one PUT (fresh `Idempotency-Key`) or DELETE, then
    `GET /commands/{id}` polled until terminal (budget 150 s, like the V1
    `/control` timeout; polling is a read and may be repeated).
    **After the request may have left the browser no V1 request follows and
    nothing is resent.**
  - Success only for `succeeded` + `executed` and a result that shows the
    requested mode `active` and `running` (PUT) or `idle` with no loaded mode
    (DELETE).
  - `V2_MODE_REFUSED` (certain): a 4xx refusal (401/403 also switch later
    requests to V1), or a terminal command with `robot_busy`,
    `invalid_params`, `invalid_request` or `gamepad_disconnected`.
  - `V2_MODE_OUTCOME_UNKNOWN`: network error, timeout, 5xx, unreadable 202,
    vanished command, poll budget, `outcome_unknown`, any other failure code
    (including a start cancelled half-way or `invalid_robot_response`), or a
    success whose result does not match. The message says the mode may be
    running and asks the user to press Stop and check the robot.
- Page: Start shows the mode running (and starts the heartbeat) only after
  confirmation; an uncertain start is not shown as running. Selecting another
  mode while one runs still stops it first; the new selection is applied only
  after `idle` is confirmed, otherwise the old selection is kept.

Not migrated (still V1), deliberately:

- **Stop Task** (the Control-page Stop, also used by the global Stop on the
  Control page, by leaving the page and by a lost heartbeat) sends V1
  `reset`: stop **plus `stand_slow`**. `DELETE /mode-session` runs a plain
  stop without the posture move, so moving it would change robot behaviour.
  It stays V1 until V2 has an equivalent (for example `POST /stop` with
  `stand_slow`, which the gateway does not implement yet).
- Reset, Restart program, Reboot system, AUTO stand-up, the mode heartbeat
  (`Heartbeat`), program/gamepad status, camera, movement, recovery and every
  mode-specific setting (`SetPoint`, `SetThreshold`, LAB/RGB).
- (Superseded by step 4 below: the page now reads `GET /mode-session` to sync
  and to check an uncertain outcome once.)

Tests: `frontend/test/v2-mode-session.test.mjs` (mapping, sanitized GET, V1
default, pre-send V1 fallback for no CSRF / no credential / unaddressable ID,
invalid target sends nothing, exact PUT body and fresh keys, Mode 1 PC and
Gamepad mapping, session DELETE with CSRF, no resend and no V1 after a send
for network error / 5xx / unreadable 202 / 4xx, 401 switch, poll retries
without a write retry, uncertain terminal outcomes and mismatched results,
certain refusals, the real controller wired to the bridge for Start, uncertain
Start, mode switch and uncertain switch, Stop Task / Reset still V1, demo, and
`app.js` wiring). `v2-bridge` wiring assertions now allow `startModeSession`
and `stopModeSession`.

## Phase 5 step 4 status: Control -> mode-session sync and readback

Still behind the same flag; **the default stays V1**, demo never reads it. No
new write: only `GET /mode-session`, at most once per trigger, no polling.

- Bridge `readModeSession({ robotId })` -> `{ session, source }`. `session`
  is the sanitized `{ loaded_mode_id, running, phase, last_error }` or `null`.
  Not in mode `v2` / unaddressable ID: `source: 'v1'`, nothing sent. A failed
  or unreadable read (401/403 also switch later requests to V1): `null`,
  never retried, **no V1 fallback** (V1 has no authoritative lifecycle read;
  "not known" keeps the page's own state, so a failure never asserts running
  or idle). Exact-state helpers `modeSessionIsActive(session, mode)` and
  `modeSessionIsIdle(session)` are shared with the write confirmation.
- Controller `sync()` (injected hook `readSession`, wired once in `app.js`;
  the controller still imports nothing V2). Called when a robot is selected
  (after its hardware read, e.g. after a page reload), when the Control page
  is opened, and by "Refresh controller status". Skipped in demo, while a
  request is busy or a mode switch waits; the answer is ignored if a write,
  switch or robot change happened meanwhile.
  - `active` + `running` + a mode: the page shows that mode selected and
    running. It does **not** take heartbeat ownership (`modeOwned` stays false,
    no heartbeat is started). For Mode 1 the GET has no input method, so the
    page keeps its method only for the Mode 1 run it started itself; otherwise
    `state.modeInputUnknown` is set: Manual PC keyboard/body/head controls are
    off, neither tab is shown as selected, the camera says "Input method
    unknown", gamepad-style bus quiet applies, and a notice asks the user to
    press Stop before choosing Manual PC or Gamepad (choosing a tab stops the
    running mode first, as any selection change does).
  - `idle` + not running + no mode: a stale local "running"/ownership is
    cleared (heartbeat timer stopped, Mode 2/4 drafts and pending recovery
    approval forgotten). **No Stop is sent.**
  - Any other phase (`loading`, `ready`, `starting`, `stopping`, `failed`),
    an inexact combination, or no session: nothing changes.
  - Because a mode found running is shown as running, the existing page rules
    for a running mode apply to it (leaving Control sends the V1 Stop Task;
    selecting another mode stops it first).
- Uncertain Start/stop reconciliation (`runModeCommand`): every
  `V2_MODE_OUTCOME_UNKNOWN` after the PUT/DELETE may have been sent (lost
  reply, 5xx, unreadable 202, vanished command, poll budget, terminal
  `outcome_unknown` or unknown failure, success with a mismatching result) is
  followed by **one** `GET /mode-session`:
  - PUT: success (`reconciled: true`) only if it shows the requested mode
    `active` and `running`.
  - DELETE: success only if it shows `idle`, not running, no loaded mode.
  - Otherwise it stays `V2_MODE_OUTCOME_UNKNOWN` with `details.readback`
    `'mismatch'` or `'unavailable'` (read failed, or V2 no longer in use, e.g.
    the session was refused while polling).
  - The PUT/DELETE is never resent and no V1 request follows. Certain
    refusals and confirmed successes do not read back.
- Unchanged: Stop Task / Reset (`stand_slow`), Restart, Reboot, the heartbeat,
  camera, movement, recovery, AUTO stand-up and mode settings.

Tests: `frontend/test/v2-mode-session-sync.test.mjs` (bridge read: V1 sends
nothing, sanitized V2 read, failed read is null with one GET and no V1;
exact-state helpers; initial active and idle sync; active Mode 1 with unknown
input method including the rendered notice and stop-first tab choice; a
page-started Mode 1 keeps its method; another active mode replaces the local
one; stale running cleared by idle with no Stop; transitional / failed /
unreadable reads change nothing; late answers and busy are ignored;
uncertain PUT resolved by a matching GET; uncertain DELETE resolved by idle;
mismatched or failed readback stays unknown with one write, one read and no
V1; certain refusals do not read back; a refused session while polling
reads nothing back; V1 and demo unchanged; `app.js` wiring). `v2-bridge`
wiring assertions now allow `readModeSession`. Not yet validated on
hardware.

## Phase 2 status

Implemented behind the frontend flag (default V1; see `phase2-frontend.md`):
robot selector list/presence (`GET /robots`, V1 fallback per read), `GET /state`
polling and `GET /capabilities` for the status line, and the global safety Stop
outside the Control page as `POST /stop` `hold`, reconciled with
`GET /commands/{id}`. Every other row above is still V1.

## Phase 4 step 1 status: Robot selector / Overview (read-only)

Still behind the same flag; **the default stays V1**, and with V1 or any
fallback the page behaves exactly as before and sends no V2 request.

Migrated (V2 when the page is in mode `v2`, reads only):

- Robot list and presence: `GET /robots` (Phase 2, unchanged, V1 fallback per read).
- Selected-robot presence: bridge `selectedRobot()` returns a small frozen read
  model `{ robotId, source, presence, capabilities }` built from the existing
  V2 store. `presence` (`status`/`online`/`ip`/`ips`/`model`/`version`/`lastSeen`,
  V2 `offline` shown as V1 `stale`) comes from a `GET /state` snapshot or the
  session WebSocket (`robot.state.snapshot`, then `robot.presence.changed`). It
  is `null` before the first snapshot and whenever the store is not synced
  (after a disconnect, until the next snapshot); events before a snapshot or with
  a duplicate sequence never change it.
- `app.js` applies it at once (one coalesced microtask per burst of bridge
  changes) to `state.robot` and that robot's row in `state.robots`, so the
  header, robot list and Overview follow presence without waiting for the 10 s
  registry read. It re-renders only when presence actually changed. A robot
  that goes from online to not online gets the same disconnect clean-up as a V1
  registry read (inputs released, live readings cleared).
- Capabilities: sanitized and frozen into the separate read-only field
  `state.v2Capabilities`. Nothing on the page uses them for decisions yet.

Not migrated (still V1, or deliberately not taken from V2):

- `state.hardware` stays the V1 `GetHardwareConfig` result; V2 capabilities
  (for example `servo_count`) never overwrite or merge into it. Servo count,
  head centers and hardware inventory on Overview remain V1.
- Mode and ownership: the read model has no mode field. V2 `mode` (reported as
  `unknown` by the compatibility gateway) is never copied into `robotMode`,
  `modeOwned`, `controlMethod`, `controlRunning` or `programStatus`.
- Overview telemetry (servo positions and IMU), AUTO stand-up setting writes,
  servo setup (Status -> Positions moved in step 2, below), IMU calibration and discovery
  (`POST /api/discover`, manual address) and every robot command. Selecting a
  robot is still decided by the V1 rules (an online row; then V1
  `GetHardwareConfig`).
- Rollback: `resetV2Host()` (or a 401/403) makes `selectedRobot()` `null` at
  once; `state.v2Capabilities` is cleared, the last known robot is kept and the
  next registry read uses V1.

Tests: `frontend/test/v2-selected-robot.test.mjs` (snapshot before events,
V1 default and rollback, offline presence, no mode/hardware overwrite).

## Phase 4 step 2 status: Status -> Positions (read-only)

Still behind the same flag; **the default stays V1**. In mode `v1`, in any
fallback, in demo mode, or for a robot ID V2 cannot address, the page sends the
unchanged V1 `POST /api/robots/{id}/servo-status` and no V2 request.

Migrated (only the Status -> Positions poller, `app.js` `servoPoller.read`):

- Client: `readServoStatus(robotId, ids)` sends
  `POST /robots/{robotId}/servos/status-reads` with `{ "ids": [...] }`
  (1-253 unique integers 1..253, checked before sending; the poller asks for
  1..configured servo count). Bearer mode: the `Authorization` header only.
  Session mode: the cookie plus `X-CSRF-Token`, taken from the client's
  closure-private token (one `GET /auth/session` first when it has none). If
  no token can be obtained nothing is POSTed. Not a mutation, never retried,
  30 s timeout like V1. The reply must be `{ data: [...] }` with only requested
  IDs, no duplicates, boolean `responding` and `position_ticks` 0..1000 when
  responding; otherwise it is `invalid_response`.
- Bridge: `readServoStatus({ robotId, ids, v1Read, canFallback })` maps the
  envelope to the existing poller reply: responding -> `ok` with `position`,
  not responding -> `no_response` with the gateway's error text, an ID missing
  from the reply -> `not_read`; `retried: 0`.
- One call sends at most one V2 read and at most one V1 read, and V1 only after
  V2 failed:
  - 401/403: V2 is blocked (`v1_fallback`/`unauthorized`, as for the other
    reads) and one V1 read answers; later reads go straight to V1 until the
    host configuration changes.
  - No CSRF token/session, network error, unreadable reply, missing route
    (`not_found`) or another gateway error: one V1 read answers.
  - No fallback when the robot or the bus interlock answered (`robot_busy`,
    `robot_rejected`, `robot_timeout`, `robot_unreachable`, `robot_http_error`,
    `robot_method_missing`, `unsupported_hardware`, `presence_stale`,
    `robot_not_found`, `identity_conflict`, `robot_address_changed`,
    `not_connected`, `motion_active`), or when the V2 request timed out (the
    gateway may still be reading the bus). These become the V1 error codes
    the poller already classifies (busy, rejected, no response, unsupported,
    disconnected).
  - No fallback when the page no longer wants a read (`canFallback` is the
    poller's own `wanted()`: Status -> Positions open, page visible, not busy,
    bus not quiet for walking, actions or Gamepad). That is shown as busy and
    retried by the poller later.
- Unchanged: the poller (one request at a time, `wanted()`, live/refresh,
  polling intervals, reset on robot/count change), the V1 catalog check for
  `GetBusServosStatus`, the demo client and the page layout.

Not migrated (still V1): Set ID (board communication, single-servo status,
`SetBusServoID`), servo count (`Get/SetServoCount`), servo setup/diagnose,
Overview servo telemetry and every write.

Tests: `frontend/test/v2-servo-status.test.mjs` (V1 default, V2 success and
partial timeout, session CSRF, fallback, unauthorized, invalid response, robot
answers without fallback, no duplicate or extra requests, poller wiring).

Hardware validation (2026-11-12): a temporary gateway discovered the real
`RCSABOTPRO` at `192.168.0.205`; one V2 read of IDs 1-16 returned 16/16
responding servos with measured position ticks and no timeout. The check was
read-only: it did not move a servo, change an ID or alter torque.

## Phase 4 step 3 status: Settings -> Board connection (frontend half)

Still behind the same flag; **the default stays V1**. In mode `v1`, in any
fallback, in demo mode, or for a robot ID V2 cannot address, the page sends the
unchanged V1 `GetBoardCommunication` / `SetBoardCommunication` and no V2
request. The backend half (`GET/PUT /robots/{robotId}/hardware/board-channel`,
ETag over `{ saved, active, restart_required }`, 412 on a stale `If-Match`) is
the existing V2 route; the Pi is unchanged.

Migrated (only `app.js` `loadBoard` / `saveBoard`):

- Client: `getBoardChannel(robotId)` returns a frozen
  `{ data: { saved, active, restart_required }, etag }`; both channels must be
  `usb|uart`, `restart_required` boolean and the `ETag` header a quoted entity
  tag, otherwise `invalid_response`. `setBoardChannel(robotId, channel, { ifMatch })`
  sends `PUT` with `{ "channel": "usb"|"uart" }` and `If-Match`; a bad channel
  or ETag is refused before sending (status 0). Bearer mode: `Authorization`
  only. Session mode: cookie plus `X-CSRF-Token` (one `GET /auth/session` first
  when the client has no token; without one nothing is sent). The PUT is a
  mutation: no automatic retry, a lost reply is outcome `unknown`.
- Bridge: V2 `uart` is the Pi/panel `gpio`; `v2BoardChannelFromV1` /
  `v1BoardChannelFromV2` map both directions and `v1BoardFromV2` builds the
  existing panel data (`active` / `configured` / `restart_required`). V2 does
  not report port, baud rate, device node or board check, so these are `null`
  and the panel shows "Device node not reported" (layout unchanged; V1 data
  renders exactly as before).
- Page state: `state.board` keeps `source` (`v1`|`v2`), `etag` and `robotId`
  of the read beside the displayed `data`; they are cleared with it (robot
  change, program restart, a failed read, a stale or unconfirmed save).
- Read (`readBoard`): one V2 GET; any failure (network, 5xx, missing route,
  robot answer, unreadable body or missing ETag) is answered by exactly one V1
  read, shown with `source: 'v1'` and no ETag. 401/403 also block V2 for later
  requests, as for the other reads.
- Save (`saveBoard`), still only after the existing confirmation popup, one
  write per confirmation:
  - V1 `SetBoardCommunication` only when the route is not `v2`, the shown data
    came from V1, the robot ID is not addressable, or no V2 request could be
    built (no CSRF token/session).
  - Data from V2 but no ETag: nothing is sent; the user is asked to Refresh.
  - Otherwise one V2 PUT with `If-Match` = the ETag of the shown read. After
    it may have left the browser no V1 write follows, ever:
    - 412 `precondition_failed`: certainly not saved; the panel drops the stale
      data and asks the user to press Refresh.
    - Timeout, network error, any 5xx, an unreadable 200, or outcome
      `unknown`/`partial`: outcome unknown; the panel drops the data and tells
      the user it may have been saved and was not sent again.
    - Any other refusal (for example `motion_active`, 401/403): reported as not
      saved with the gateway's reason.
  - Success: the panel shows the mapped reply (restart notice and Restart
    program button as before) and keeps the new ETag for the next save.
- Set ID is unchanged: it still reads the board through V1
  `GetBoardCommunication`, and is invalidated only after a confirmed save (V1
  or V2), exactly as before.

Not migrated (still V1): Set ID, servo count, servo setup, program restart and
every other write.

Tests: `frontend/test/v2-board-channel.test.mjs` (channel mapping both ways,
panel rendering, V1 default, bearer vs. session CSRF, ETag/If-Match, stale
412, uncertain writes including timeout, certain refusals, 401/403, safe read
fallback, no duplicate or V1 writes after a PUT, page wiring and Set ID).

Hardware validation (2026-11-12): a temporary V2 gateway discovered the real
`RCSABOTPRO` at `192.168.0.205`. `GET /hardware/board-channel` reported
`saved=uart`, `active=uart`, and `restart_required=false` with a quoted ETag.
A conditional PUT wrote the same `uart` value back and returned 200 with the
same state, so the robot's configured transport was not changed. A second PUT
with a deliberately stale ETag returned 412 and did not write. No movement,
program restart, or Pi reboot was requested.

## Phase 4 step 4 status: Status -> Set ID write (frontend half)

Still behind the same flag; **the default stays V1**. Only the ID **write** is
migrated. **Get Status stays entirely V1**: the board check
(`GetBoardCommunication`), the exactly-one-servo confirmation dialog and the
isolated-servo diagnostic (V1 `servo-setup` action `diagnose`). V0.1 has no
equivalent of that diagnostic: it discovers an unknown ID and returns
temperature, voltage, limits and other data, while `POST /servos/status-reads`
only reads positions of IDs already known. The two are not treated as
equivalent and status-reads is not used on this page.

Backend half: `POST /robots/{robotId}/servos/id-changes` with body exactly
`{ current_id, new_id, isolated_single_servo_confirmed: true }`, `202` command
envelope plus `Location`, `Idempotency-Key` supported. The gateway repeats the
USB and confirmation checks and the Pi re-reads the ID before writing.

Migrated (only `app.js` Set ID `writeId`, used by `controls/servo-setup.mjs`):

- Client: `changeServoId(robotId, { currentId, newId, idempotencyKey })`.
  Different IDs 0-253 (never 254) and a 16-128 character key are checked
  before sending (status 0, nothing sent), as is the session CSRF token. The
  POST is a mutation, never retried. Only a `202` with a valid command ID (and,
  if present, the exact `Location` of that command) is accepted; anything else
  is outcome `unknown`. The key is not returned to callers.
- Bridge: `changeServoId({ robotId, currentId, newId, v1Write })`, one write
  per call, one in flight at a time (`V2_ID_BUSY`, nothing sent):
  - One V1 `set-id` (unchanged request) when the route is not `v2`, the robot
    ID is not addressable, or no V2 request could be built (no credential, no
    session / CSRF token).
  - Otherwise one POST with a fresh `Idempotency-Key` per user action, then
    `GET /commands/{id}` (the `Location`) polled with the Stop backoff until the
    command is terminal (budget 60 s). Polling is a read and may be repeated;
    the write never is. **After the POST may have left the browser no V1 write
    follows, ever.**
  - `V2_ID_NOT_APPLIED` (certain): a 4xx refusal of the POST (including 401/403,
    which also switch later requests to V1), or a terminal `failed`/`rejected`
    command whose problem code is a known pre-write refusal (`usb_required`,
    `robot_busy`, `confirmation_required`, `robot_rejected`, `motion_active`,
    ...).
  - `V2_ID_OUTCOME_UNKNOWN` (the ID may have changed): network error, timeout,
    any 5xx, an unreadable 202, a foreign `Location`, outcome `unknown`/
    `partial`, the command vanishing (404), a refused session or V2 switched off
    while polling, the poll budget running out, terminal `outcome_unknown`, a
    success without `verified: true` and the requested `observed_id`, and any
    other failure code (for example `robot_timeout`). This is deliberately
    conservative and matches V1, where a robot timeout is also uncertain.
  - Success only for `succeeded` + `executed` + `verified: true` +
    `observed_id === new_id`.
- Page: the write is still reachable only from `ready` after the V1 Get Status
  (USB active, confirmation, valid diagnostic, actual ID prefilled, current/new
  validated locally, one write per submit). A write that went through V2 locks
  the setup after **every** outcome (verified, not applied, uncertain): Get
  Status is required again before another change. A V1 write behaves exactly
  as before (a verified V1 write keeps the setup ready with the new ID), so the
  flag remains a full rollback. Demo mode always uses V1.
- No credential, CSRF token or idempotency key is put in page state, results,
  errors, the activity log or storage.

Not migrated (still V1): Get Status / the isolated-servo diagnostic, the Set ID
board check, servo count, program restart and every other write.

Tests: `frontend/test/v2-servo-id.test.mjs` (V1 default, no-send V1 fallback
for no provider / no CSRF / no credential / unaddressable ID, bearer and session
success with polling, exact body, fresh keys, idempotent replay, no duplicate
writes, retried polls but never a retried write, uncertain outcomes including
timeout and poll budget, certain refusals, 401/403, client pre-send validation,
unchanged V1 diagnostic, V1 controller behaviour, lock after every V2 outcome
and page wiring). Wiring assertions in `v2-bridge`, `v2-board-channel` and
`v2-servo-status` tests now allow exactly `v2.changeServoId` in the Set ID
wiring.

Hardware validation (2026-11-12): a temporary V2 gateway discovered the real
`RCSABOTPRO` at `192.168.0.205` while its active board channel was UART/GPIO.
A request to change ID 17 to 18 was admitted once, then reached terminal state
`failed` with outcome `not_executed` and problem code `usb_required`. This
confirms the server-side active-USB interlock runs before `SetBusServoID`; no
servo ID was written, no motor moved, and no restart or reboot was requested.

## Phase 4 step 5 status: Settings -> Camera config

Still behind the same flag; **the default stays V1**. Only the saved camera
config is migrated. **Preview start/stop and the live camera status
(`GetCameraStatus`: preview, open camera, running function) stay V1**: preview is
deferred in V0.1 and the status is needed for the page's own save blocker.

Backend: `GET /robots/{robotId}/camera/config` returns
`{ data: { saved, applied, restart_required: false } }` plus an ETag over that
data (`applied` is the open camera's config, or the saved one while the camera is
closed, because the saved config is used the next time it opens). `PUT` takes the
settings object (`backend`, `width`, `height`, `fps`, plus only `usb_device` for
USB or `csi_index` for CSI; same limits as V1 `SetCameraConfig`) and requires
`If-Match`. In order, nothing is sent to the Pi when an earlier step refuses:

1. invalid body or missing `If-Match` -> `400 invalid_request` (no robot call);
2. read config + status; stale ETag -> `412 precondition_failed`;
3. a running function -> `409 mode_not_idle`; preview or camera open ->
   `409 camera_in_use`. The gateway never stops a mode or closes a camera to
   make a save work; the Pi checks the same again;
4. one `SetCameraConfig`, then the saved config is read back. Only a matching
   readback is `200`. A certain Pi refusal is `422 robot_rejected`. A lost or
   timed-out answer (including the Pi's "camera request timed out") is decided by
   the readback alone: match -> `200`; otherwise `504 outcome_unknown`. A `200`
   from the Pi whose readback does not match is also `504`. Never resent.

Frontend (`app.js` `loadCamera` / `saveCameraSettings`):

- Client: `getCameraConfig(robotId)` (ETag required) and
  `setCameraConfig(robotId, settings, { ifMatch })` (status 0 before sending for
  bad settings / ETag / CSRF; mutation, 30 s timeout, never retried).
- Bridge `readCameraConfig({ robotId, v1Read })`: one V2 GET in mode `v2`, one
  V1 fallback read on any failure (source `v1`, no ETag).
- Bridge `saveCameraConfig({ robotId, settings, source, etag, v1Save })`, one
  write per call:
  - V1 (the unchanged V1 save + readback) when the route is not `v2`, the shown
    config came from V1, the robot ID is not addressable, or no credential /
    CSRF token was available before sending.
  - V2 config shown without an ETag, or settings the client refuses:
    `V2_CAMERA_REFRESH`, nothing sent.
  - `412` -> `V2_CAMERA_STALE`; `409`/`422`/other 4xx -> `V2_CAMERA_REFUSED`
    (certainly not saved).
  - network error, timeout, 5xx, unreadable `200` -> **one safe GET readback**:
    match -> saved (`recovered`); otherwise `V2_CAMERA_OUTCOME_UNKNOWN`. A `200`
    with non-matching saved config is also `V2_CAMERA_OUTCOME_UNKNOWN`.
  - **After the PUT may have left the browser no V1 save follows, ever.**
- Page: the existing blocker (mode running, preview open, camera open) still
  runs first. After a stale/uncertain/refresh outcome the ETag is dropped and the
  config is read again on the next render; the source stays `v2`, so a V1 save
  cannot follow. An ETag is used only for the robot it was read from. Demo mode
  always uses V1. No credential, CSRF token or ETag is logged or stored.

Not migrated (still V1): camera preview start/stop, `GetCameraStatus`, the
camera stream URL and every other write.

Tests: `backend/test/v2Compatibility.test.cjs` (read, save + readback, body and
If-Match validation with no robot call, 412 without write, `mode_not_idle` /
`camera_in_use` without write, certain refusal, recovered timeout, unconfirmed
timeout and mismatch, one `SetCameraConfig` in every case, 405) and
`frontend/test/v2-camera-config.test.mjs` (V1 default, V1 routing, no-ETag and
invalid settings send nothing, read fallback, exact PUT with If-Match, session
CSRF, 412, certain refusals, uncertain outcomes resolved by one readback and
never resent, mismatch, 401/403, `readCamera` with V2 config + V1 status, page
wiring). `v2-bridge` wiring assertions now allow `readCameraConfig` and
`saveCameraConfig`.

Hardware validation (2026-11-12): a temporary V2 gateway discovered the real
`RCSABOTPRO` at `192.168.0.205`. A read returned the saved USB configuration
(640 x 480 at 30 fps, automatic device), the applied configuration and a quoted
ETag. A conditional PUT of the same settings was refused with
`409 camera_in_use`, outcome `not_executed`, because the camera was already
owned/open. The gateway did not close it or write the configuration. This
validates the real read path and the safety interlock without interrupting the
camera owner; no mode, preview, movement, restart or reboot was requested.

## Phase 4 step 6 status: Actions -> Pose Designer list and save

Still behind the same flag; **the default stays V1**, and demo mode always uses
V1. Only two Pose Designer operations are migrated: the saved actions list and
Save to robot / Save as.

**Not migrated (still V1):** `GetUserAction` (open), `RenameUserAction`,
`DeleteUserAction`, `PlayUserAction`, `PreviewPose`, release / hold / capture
(`UnloadBusServoIDs`, `HoldBusServoIDs`, `GetBusServosPulse`),
`StopUserAction` and `StopUserActionAndStand`. Playback and preview cannot be
migrated honestly yet: the Pi reports only that it accepted the request, with
no completion status, so a V2 command resource could not report a real
terminal state. The Action library (`RunAction*`) is untouched as well.

Backend (separate step): `GET /robots/{robotId}/actions` returns
`{ data: [{ name, library: 'UserActions', frame_count, duration_ms }] }`;
`POST` takes exactly `{ name, frames, overwrite }` (the V1 `SaveUserAction`
validation, nothing sent to the Pi when it fails) and answers `201` with the
summary (plus the Pi `result`) and a `Location`.

Frontend (`app.js` passes two hooks to `controls/pose-designer.mjs`, which
itself imports nothing V2):

- Client: `listActions(robotId)` (every entry must have the summary shape,
  otherwise `invalid_response`) and `createUserAction(robotId, { name, frames,
  overwrite })` (status 0 before sending for an invalid name / frames /
  overwrite or no credential / CSRF token; mutation, 30 s timeout, no
  Idempotency-Key, never retried; only a readable `201` for the same name and
  frame count is success; the Pi `result` is not copied).
- Bridge `listUserActions({ robotId, v1List })`: one V2 GET in mode `v2`; on any
  failure one V1 `ListUserActions` read (never retried; 401/403 also switches
  the page to V1).
- Bridge `saveUserAction({ robotId, name, frames, overwrite, v1Save })`, exactly
  one write per press:
  - V1 (the unchanged V1 save, including its confirmed replace after
    `action_exists`) only when the route is not `v2`, the robot ID is not
    addressable, or the credential / session CSRF token was unavailable before
    the POST was built.
  - Invalid name / frames: `V2_ACTION_INVALID`, nothing sent, no V1 save.
  - Certain 4xx (400, 401, 403, 404, 409, 422 ...): `V2_ACTION_REFUSED`, not
    saved.
  - Network error, timeout, 5xx, outcome `unknown` / `partial`, or an
    unreadable `201`: `V2_ACTION_OUTCOME_UNKNOWN`. The message says the action
    may or may not be saved, that it was not sent again, and that the user must
    refresh the saved actions list or open the action before saving again.
    There is no automatic readback.
  - **After the POST may have left the browser no V1 save follows, ever, and
    nothing is retried.**
- Page: the existing flow is unchanged. A new name still checks the list first
  (now over V2 when selected) and asks before replacing; `overwrite` is `true`
  only for the name the project was loaded from / saved as, or after the user
  confirmed Replace. After a refused or uncertain save the project stays
  unsaved (`savedName` / `dirty` unchanged). No credential, CSRF token or
  response internals are put in state, errors or storage.

Tests: `frontend/test/v2-user-actions.test.mjs` (V1 default and unusable ID,
V2 list and its one-time V1 fallback, 401 switch, exact POST body, session
CSRF, no-send V1 fallback, invalid input sends nothing, certain 4xx refusals,
uncertain outcomes including timeout never resent / never V1, no secrets in
errors, the controller wired to the real bridge: new name, confirmed replace,
declined replace sends nothing, uncertain and refused saves, V1 default and
demo, open / delete / play / preview / stops still V1, and `app.js` wiring).
`v2-bridge` wiring assertions now allow `listUserActions` and `saveUserAction`.

Hardware validation (2026-11-13): a temporary V2 gateway discovered the real
`RCSABOTPRO` at `192.168.0.205`. One read-only `GET /actions` returned four
saved `UserActions` (`move_foward`, `move_left_leg`, `move_right_leg`, and
`stand_reset`) with their measured frame counts and summed frame durations.
No action was played, previewed, created, overwritten, renamed or deleted, and
no servo, mode, camera, restart or reboot command was sent.

## Per-page exit criteria

1. Existing page tests remain green.
2. The migrated page no longer sends generic `/commands` requests.
3. Stop remains available while another request is pending.
4. Unknown motion outcomes are not retried.
5. Reconnect obtains a state snapshot before applying events.
6. V1 rollback is tested before the page flag defaults to V2.

