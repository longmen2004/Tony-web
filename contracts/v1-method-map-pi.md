# JSON-RPC V1 to Robot Core map

Status: Phase 0 draft. Method parameters and legacy return text remain frozen by
the current Node command catalog and upcoming golden tests.

| V1 group | Representative methods | Target application service |
|---|---|---|
| Manual movement | `StartPCMovement`, `RenewPCMovement`, `StopPCMovement`, `GetPCMovementStatus` | `MotionService` and `MotionArbiter` |
| Finite motion | `RunAction`, `RunActionFrom`, `RunActionWithSpeed`, `ActionForDuration`, `StandUp`, `SingAndDance` | `ActionPlaybackService` through `MotionArbiter` |
| Stop | `StopActionGroup`, `StopBusServo`, `StopUserAction`, `StopUserActionAndStand` | priority `StopService` |
| Modes | `LoadFunc`, `StartFunc`, `StopFunc`, `FinishFunc`, `UnloadFunc`, `Heartbeat`, `GetRunningFunc` | `ModeService` and mode watchdog |
| Pose Designer | `GetActionDesignerConfig`, `PreviewPose`, `SaveUserAction`, `ListUserActions`, `GetUserAction`, `RenameUserAction`, `DeleteUserAction`, `PlayUserAction` | `ActionLibraryService`; previews/playback also use `MotionArbiter` |
| Body servos | `SetBusServoPulse`, `GetBusServosPulse`, torque/deviation methods | `ServoService` |
| Servo diagnostics | `GetSingleBusServoStatus`, `GetBusServoStatus`, `GetBusServosStatus`, `GetBusServosTemperature`, `SetBusServoID` | `ServoDiagnosticService` |
| Head | `SetPWMServo`, `set_pwm_servo`, `CenterHead`, head calibration methods | `HeadService` |
| Recovery | `SetAutoStandUp`, `GetAutoStandUpStatus`, `GetRecoveryStatus`, `ApproveRecovery`, `DeclineRecovery` | `RecoveryService` |
| IMU | IMU data, calibration settings and calibration-job methods | `ImuService` |
| Camera | camera config/status/preview/stream methods | `CameraService` |
| Vision settings | LAB, RGB, point and threshold methods | `ModeConfigurationService` |
| Hardware config | `GetHardwareConfig`, servo count and board communication methods | `HardwareConfigurationService` |
| Movement timing | movement and joystick timing methods | `MotionConfigurationService` |
| Secrets/network | API-key setters/getter and `NetWorkTest` | `SecretsService` / diagnostic service; V2 never returns raw secrets |
| Utility | `echo`, `add` | health/diagnostic endpoints only |

## V1 adapter rules

1. Preserve the legacy tuple shape and method aliases.
2. Preserve known error text while a web client still branches on that text.
3. Translate V2 domain errors to the legacy response only at the adapter boundary.
4. Do not duplicate validation or safety decisions in the adapter.
5. `GetRunningFunc` requires an explicit compatibility decision because the live
   implementation currently returns zero instead of the real loaded mode.

