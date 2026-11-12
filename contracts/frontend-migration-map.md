# Frontend V1 to V2 migration map

Each page is migrated independently. `V2_ENABLED=false`, `ROBOT_UPSTREAM=v1`
and a development-only `?api=v1` switch provide rollback until V1 retirement.

| Page/feature | Current V1 calls | Proposed V2 resource/event |
|---|---|---|
| Robot selector/overview | discovery, hardware, health, telemetry RPC | `GET /robots`, `GET /robots/{id}/state`, state snapshot events |
| Status positions | `GetBusServosStatus` | `POST /servos/status-reads`, `servo.status` |
| Set servo ID | board communication, single status, `SetBusServoID` | `POST /servos/status-reads`, `POST /servos/id-changes` |
| Servo count | `Get/SetServoCount` | **Deferred:** `/hardware/servo-configuration` is not in V0.1 |
| Board transport | `Get/SetBoardCommunication` | `GET/PUT /hardware/board-channel` |
| Camera settings | camera config/status/preview RPC | `GET/PUT /camera/config`, camera events; **preview deferred** |
| IMU calibration | IMU calibration RPC family | `POST /imu/calibration-jobs` and progress events; job query/capture/save **deferred** |
| Action library | `RunAction*`, stop methods | `POST /actions/{actionName}/playbacks`, command events |
| Pose Designer | user-action and preview RPC family | `/actions`, `/pose-previews`, command events |
| Manual keyboard | PC movement start/renew/stop/status | `/motion/leases`, `/motion/walk`, motion events |
| Gamepad | control start/stop plus program status | `/motion/leases` owner `gamepad`; program capability |
| Modes | `LoadFunc`, `StartFunc`, `StopFunc`, `UnloadFunc` | `GET/PUT/DELETE /mode-session`; authoritative mode events |
| Mode targets | `SetPoint`, `SetThreshold`, LAB/RGB methods | **Deferred:** mode-specific target/settings resources are not in V0.1 |
| Recovery | auto-stand/recovery status and decisions | `/recovery`, `/recovery/{id}/decisions`, recovery events |
| Restart/reboot | gateway control/SSH | **Deferred:** resources are not in V0.1; advertise separate capability flags only |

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
- Overview telemetry (servo positions, IMU, auto stand-up/recovery status),
  servo status/setup, IMU calibration, recovery decisions, discovery
  (`POST /api/discover`, manual address) and every robot command. Selecting a
  robot is still decided by the V1 rules (an online row; then V1
  `GetHardwareConfig`).
- Rollback: `resetV2Host()` (or a 401/403) makes `selectedRobot()` `null` at
  once; `state.v2Capabilities` is cleared, the last known robot is kept and the
  next registry read uses V1.

Tests: `frontend/test/v2-selected-robot.test.mjs` (snapshot before events,
V1 default and rollback, offline presence, no mode/hardware overwrite).

## Per-page exit criteria

1. Existing page tests remain green.
2. The migrated page no longer sends generic `/commands` requests.
3. Stop remains available while another request is pending.
4. Unknown motion outcomes are not retried.
5. Reconnect obtains a state snapshot before applying events.
6. V1 rollback is tested before the page flag defaults to V2.

