# Pi runtime inventory — Phase 0

Status: baseline evidence, not an API design approval.  Captured 2026-11-11 from
`pi@192.168.0.205:/home/pi/TonyPi` without changing the robot.

## Source of truth

The live files were copied read-only to
`../output/api_v2_phase0/pi_runtime_20261111/` in the parent robot workspace.

| Live file | Local comparison | Result |
|---|---|---|
| `RPCServer.py` | `pi_pc_movement/RPCServer.py` | SHA-256 identical |
| `Joystick.py` | `pi_pc_movement/Joystick.py` | SHA-256 identical |
| `Functions/Running.py` | no maintained copy in `pi_pc_movement` | live snapshot is authoritative |
| `config/robot.yaml` | runtime configuration | snapshot only; contains installation-specific values |

`tonypi.service` runs `/home/pi/TonyPi/TonyPi.py` as user `pi` and restarts on
failure. `joystick.service` runs `/home/pi/TonyPi/Joystick.py` as a separate
process and therefore owns a separate SDK/board instance while active.

## Actual mode registry

The live `Functions/Running.py` imports and registers IDs 1–18. Registration
means that a Python module is present and loadable; it does **not** mean that the
mode has a complete web UI or has passed supervised hardware testing.

| ID | Live module | Current evidence |
|---:|---|---|
| 1 | `RemoteControl` | dedicated web UI/tests; PC and gamepad paths |
| 2 | `KickBall` | dedicated web UI/tests; recovery support |
| 3 | `gesture_control` | dedicated web UI/tests; recovery support |
| 4 | `VisualPatrol` | dedicated web UI/tests; recovery support |
| 5 | `ColorTrack` | generic target/settings UI; not yet V2-verified |
| 6 | `FaceDetect` | dedicated web UI/tests; no recovery support |
| 7 | `ApriltagDetect` | dedicated web UI/tests; no recovery support |
| 8 | `Transport` | dedicated web UI/tests; no recovery support |
| 9 | `lab_adjust` | settings-oriented UI; not a normal autonomous task |
| 10 | `Hurdles` | live module only; no dedicated web workflow/tests |
| 11 | `Stairway` | live module only; no dedicated web workflow/tests |
| 12 | `ColorClassify` | live module only; no dedicated web workflow/tests |
| 13 | `AgentChat` | live module only; no dedicated web workflow/tests |
| 14 | `AgentAction` | live module only; no dedicated web workflow/tests |
| 15 | `AgentKickBall` | live module only; no dedicated web workflow/tests |
| 16 | `AgentTrack` | live module only; no dedicated web workflow/tests |
| 17 | `AgentScene` | live module only; no dedicated web workflow/tests |
| 18 | `AgentWeather` | live module only; no dedicated web workflow/tests |

The V2 capability model must publish separate facts such as `registered`,
`web_ui`, `contract_tested`, `hardware_verified`, `recovery_supported` and
`requires_camera`; it must not collapse those facts into one `supported` flag.

Fall recovery is currently configured with `supported_modes=(1, 2, 3, 4)`.

## Confirmed runtime defects/debt

1. Resolved 2026-11-13: `GetRunningFunc()` now reports
   `Running.RunningFunc`, and `GetModeSession()` reports the observed lifecycle
   (`idle/loading/ready/starting/active/stopping/failed`). A supervised,
   non-motion Mode 1 test passed `idle -> ready -> active -> ready -> idle`.
2. Mode lifecycle calls are sent through `runbymainth`, which can return a
   timeout while the main-thread operation may still complete later.
3. Safety/admission rules are distributed across `_pc_movement_idle`,
   `_designer_body_idle`, `_imu_calibration_idle`, `_servo_status_idle`,
   `_guard_pc_body` and `_mode1_recovery_guard`.
4. Dispatcher functions are wrapped after registration. Adding a new body-write
   RPC without updating the wrapper lists can bypass an interlock.
5. `joystick.service` coordinates with the RPC process through systemd state and
   recovery gate files rather than one authoritative arbiter.
6. Importing the current server creates hardware objects and may perform startup
   behavior, preventing safe host-side import tests without adapters.
7. The JSON-RPC server listens on the LAN and V1 has no application authentication.

The Mode Session installation backup is
`/home/pi/TonyPi/backups/mode-session-20261113-105714`. The final live state was
idle (`loaded_mode_id=null`, `running=false`) and `joystick.service` was active.

## V1 functional groups

The live server exposes the following groups. Exact schemas remain defined by
the Node command catalog until the golden contract is captured.

- Body/head/servo writes and reads
- Action group playback and stop
- Mode load/start/stop/unload/heartbeat
- Manual PC movement lease and timing
- User action/Pose Designer storage and playback
- Automatic stand-up and recovery decisions
- IMU data and calibration jobs
- Camera configuration, preview and stream URL
- Board transport, hardware and servo-count configuration
- Servo diagnostic, temperature and ID operations
- LAB/vision target operations
- API-key configuration and network test

## Compatibility requirement

During migration, V1 continues to return the existing vendor tuple
`[ok, payload, method]`. The V1 adapter must call the same application services
as V2; it must not contain a second implementation of motion or safety rules.

