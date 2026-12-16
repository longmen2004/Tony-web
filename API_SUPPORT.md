# Frontend and robot API support

This mapping is based on the local gateway catalog and robot source snapshot. It describes implementation support, not a claim that every operation has been verified on live hardware. The gateway currently registers 89 methods.

| UI feature | Existing methods | Status / limitation |
| --- | --- | --- |
| Discovery and connection | `GET /api/robots`, `POST /api/discover`, `GetHardwareConfig` | Implemented; select a discovered identity explicitly |
| Movement buttons (one click) | `POST /manual-movement {action:"step"}` -> `GetJoystickMovementTiming`, `RunActionWithSpeed`, `GetPCMovementStatus` | One stored action at the Walking speed factor for that direction (saved duration ÷ original, 0.85–3.0); the Pi stands afterwards; the gateway waits for `active:false` and reports `error`; Stop = `StopPCMovement` |
| Held-key Manual PC walking | `POST /api/robots/:id/manual-movement` -> `StartPCMovement`, `RenewPCMovement`, `StopPCMovement`, `GetPCMovementStatus` | W/S forward/backward, A/D rotate, Shift+A/D shift. Fresh token per press, renew every 400 ms, Pi lease 1800 ms. The Pi plays gait transitions and `stand_slow`. Stop means requested; mode switches wait for `active:false`. **Physical stability not yet validated** |
| Keyboard speed (held W/A/S/D) | `POST /manual-movement {action:"start"}` -> `GetJoystickMovementTiming`, `GetMovementTiming`, (`SetMovementTiming` when the factor changes, after idle), `StartPCMovement(direction, "normal", token)` | No Slow / Normal / Fast choice: the shared Walking speed sets the factor per new key press. Shift during a hold keeps the press's factor; keyboard forward is at most 1.5 s (factor 3.0). Not physically validated |
| Speed profiles | `GetMovementTiming`, `POST /movement-timing` -> `SetMovementTiming` | Movement duration multipliers (larger = slower), 0.85–3.0, slow ≥ normal ≥ fast. The page no longer offers them; held keys overwrite all three with the Walking speed factor. The route remains |
| Action shortcuts | `RunActionFrom` | Implemented; custom library/name stored locally; file must exist on robot |
| Automatic standing finish | `POST /api/robots/:id/manual-movement` with `action: play` or held-session `stop` | Requests `stand_slow` after playback/group stop; waits only on the explicit busy-player rejection, up to two minutes |
| Individual joint target | `SetBusServoPulse` | Implemented; duration, ID, position and hardware limits validated by gateway |
| Save/replay pose | `GetBusServosPulse`, `SetBusServoPulse` | Implemented; browser-local records, up to 19 targets per saved pose for current USB report size |
| Position readback | `GetBusServosPulse` | Implemented; readings clear after a failed poll |
| Hold/release | `HoldBusServoIDs`, `UnloadBusServoIDs` | Commands implemented; there is no query confirming holding torque state |
| Software stop | `StopActionGroup`, `StopBusServo`, owned `StopFunc` | Implemented; acceptance is not motion-completion feedback |
| Camera preview | `StartCameraPreview`, `GetCameraStreamUrl`, `StopCameraPreview` | Implemented; uses robot's direct MJPEG URL, restricted to selected robot host |
| Camera settings | `SetCameraConfig`, `GetHardwareConfig` | Implemented; stop preview/behavior before editing |
| Vision behavior | `LoadFunc`, `StartFunc`, `StopFunc`, `Heartbeat` | Implemented; tab tracks only its own session; starting may move the robot |
| Vision point / threshold | `SetPoint`, `SetThreshold` | Control page offers modes 2 and 5 only; mode 4 (line following) setters can time out after applying, so success cannot be confirmed |
| 18 robot modes (Control page) | `POST /api/robots/:id/control` -> `LoadFunc`, `StartFunc`, `StopFunc`, `UnloadFunc`, `Heartbeat` | Select never starts; Start/Stop/Reset implemented; acceptance is not proof that the behavior works on hardware |
| Head pan/tilt (Manual PC) | `set_pwm_servo` (servo 1 tilt, servo 2 pan) for arrows; `CenterHead` for Center/Home | `GetHeadCalibration` / `SetHeadCalibration` are in the catalog; Arrows: gradual 20 µs steps while held, 500-2500 µs clamp, physical direction not yet verified. `GetHeadCalibration` / `SetHeadCalibration` are in the catalog; the calibration UI is not built yet, and the website never changes saved centers |
| Physical gamepad / Restart program | `GET /program-status`, SSH `systemctl` on `joystick.service` / `tonypi.service` | Requires SSH key and configured robot address; Restart program (Settings) restarts the program only |
| Reboot system (Control page) | `POST /control {action:"reboot"}` -> stop every task, then SSH `systemd-run --on-active=2 systemctl reboot` | Confirmation required; reboots the whole Pi (offline ~1 min); needs passwordless `sudo` for `systemd-run`. **Not yet verified on the robot** |
| LAB adjustment (mode 9) | `GetLABValue`, `SetLABValue`, `SaveLABValue` | Save stores all colour profiles (robot handler ignores the colour argument) |
| IMU readings | `GetIMUData` | Implemented for `mpu6050_i2c`; corrected robot-frame axes preferred |
| IMU calibration | `StartIMUCalibration`, `GetIMUCalibrationStatus`, `CaptureIMUCalibrationPose`, `SaveIMUCalibration`, `CancelIMUCalibration`, `GetIMUData` (`raw_sensor_accel_g`) | Guided six poses in mounting order (z_pos, x_pos, x_neg, y_pos, y_neg, z_neg); live check uses raw sensor axes and the Pi's ±0.20 g ranges; shows `last_error`; cancels on the Pi and waits for `cancelled` before starting over. Implemented as asynchronous job controls; refresh status before saving |
| Final six-pose diagnostics | `GetIMUCalibrationStatus` (`poses[pose].mean`, `last_error`), `GetIMUCalibrationSettings` (`six_pose_residual_limit_g`) | Failed fit shows "Needs correction" with each failing pose, error and limit (calculated from the robot's averages until the Pi sends `validation`; see README). Save only on `ready` + valid `result` |
| Automatic stand-up | `GetAutoStandUpStatus`, `SetAutoStandUp`, `StandUp` | Implemented; manual recovery / enabling automation can move robot |
| Mode 1 fall recovery + approval | `GetAutoStandUpStatus` (polled every 600 ms while Mode 1 runs), `ApproveRecovery(recovery_id)`, `DeclineRecovery(recovery_id)`; `GetRecoveryStatus` registered (same state) | Built to the Pi's contract in `pi_pc_movement/MODE1_RECOVERY_APPROVAL.md`; tested in demo and against a simulated Pi only, **not yet against the live robot**. Approval is offered only when the robot reports `controls_held` / `awaiting_approval`. Older Pi software (automatic `resuming`) gets stages and an input pause, without approval |
| Servo count (Status → Servo count) | `GetServoCount`, `SetServoCount` (1–253), `GetHardwareConfig` | Implemented; configured count only, not discovery; Settings shows it read-only |
| Measured positions (Status) | `POST /servo-status` -> `GetBusServosStatus` (route-only) | Batches of 16, skipped IDs re-read in 4s (≤2 rounds), per-ID states; non-overlapping; read-only. Joint mapping on the diagram **unverified** |
| Set servo ID (Status → Set ID) | `POST /servo-setup` -> `GetBoardCommunication`, `GetSingleBusServoStatus(true)`, `SetBusServoID(old,new,true)` (route-only) | USB or UART/GPIO + isolation confirmation checked in the gateway; sent once; uncertain outcomes never retried |
| Board connection | `GetBoardCommunication`, `SetBoardCommunication` | Active vs saved, `restart_required`; applies after Restart program |
| Gamepad durations | `GetJoystickMovementTiming`, `SetJoystickActionDuration` | Saved vs applied (runtime null = unknown); applies to the next held movement |
| Run one action | `POST /manual-movement {action:"duration"}` -> `ActionForDuration` (route-only), `GetPCMovementStatus` | Gateway only; the Run once panel was removed from the page |
| Manual PC held-key durations | none | **Pi endpoint missing**; proposed contract in README |
| AI keys | `SetLLMKey`, `SetVLLMKey` | Update-only UI; no credential readback |
| Servo deviation | Catalog methods exist | Not exposed in UI; current `bus_servo_controller` backend marks these unsupported |
| Servo temperature | `GetSingleBusServoStatus` (one isolated servo, USB) | Several servos: unsupported by the board; `GetBusServosTemperature` deliberately not registered |
| Servo current / torque / internal voltage | No registered query | Unavailable |
| Board supply voltage | No registered query | Unavailable in live mode; demo explicitly uses a sample value |
| Pose Designer V1 (Actions & dance → Pose Designer) | `GetActionDesignerConfig`, `PreviewPose(frame)`, `SaveUserAction(name, frames, overwrite)`, `ListUserActions`, `GetUserAction(name)`, `RenameUserAction(old, new)`, `DeleteUserAction(name)`, `PlayUserAction(name, 1)`, `StopUserAction`, `StopUserActionAndStand`; existing `UnloadBusServoIDs`, `GetBusServosPulse`, `HoldBusServoIDs` | Web side and gateway catalog/validation implemented (`domain/commands/actionDesigner.cjs`). **The Pi methods are not in the inspected RPCServer yet**: until they are, the tab shows "unsupported" (`ROBOT_METHOD_MISSING`). Names only, never paths; play once only (repeat = 1); up to 64 frames per request (16 KiB body limit); duration_ms 100–30000; not verified on hardware |
| Installed action listing (built-in ActionGroups) / upload | No registered endpoints | Shortcuts use known names; Pose Designer lists only its own user actions |
| Live action completion / global running mode | No reliable completion signal; `GetRunningFunc` is a placeholder in current source | UI says last requested / accepted; does not report physical completion |
| Multiple-robot synchronized dance | No scheduler/session protocol | Planned; current workspace operates one selected robot |

The Settings catalog lists all registered methods, including methods without a dedicated UI control. Compatibility is inferred from catalog metadata and the selected profile; the gateway performs final hardware validation.

## Request contract

```http
POST /api/robots/<discovered-id>/commands
Content-Type: application/json

{"method":"SetBusServoPulse","params":[1000,1,1,500]}
```

The response is `{ "robotId": "...", "method": "...", "result": ... }`. The gateway normalizes the robot vendor result before returning `result`. The frontend cannot override a robot's destination IP in command requests. Ambiguous write failures require checking the physical robot before deciding to retry.

For future telemetry, add real robot-side acquisition, gateway methods, validation and hardware support metadata before enabling temperature/current/voltage displays. Changing the visual placeholder alone cannot make an unsupported reading available.
