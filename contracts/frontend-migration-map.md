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

## Per-page exit criteria

1. Existing page tests remain green.
2. The migrated page no longer sends generic `/commands` requests.
3. Stop remains available while another request is pending.
4. Unknown motion outcomes are not retried.
5. Reconnect obtains a state snapshot before applying events.
6. V1 rollback is tested before the page flag defaults to V2.

