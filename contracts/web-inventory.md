# Web architecture inventory — Phase 0

Status: evidence for migration planning. No runtime behavior is changed by this document.

## Current request path

```text
Browser modules
  -> frontend/public/app.js command(method, params)
  -> POST /api/robots/:id/commands
  -> backend/src/http/routes.cjs
  -> backend/src/services/commandService.cjs
  -> backend/src/clients/robotApi.cjs
  -> Pi JSON-RPC :9030
```

Specialized routes also exist for control lifecycle, manual movement, servo
status/setup, program status and vision ball candidates. They should become V2
resources rather than more generic command aliases.

## Existing backend boundaries

| Layer | Current files | Responsibility to preserve/change |
|---|---|---|
| HTTP | `backend/src/http/routes.cjs` | parsing and response only; split by V2 resource |
| Validation | `backend/src/domain/validateCommand.cjs`, `domain/commands/*.cjs` | retain for V1; generate/use V2 schemas |
| Robot calls | `backend/src/clients/robotApi.cjs` | become `RobotAdapterV1`; add V2 adapter later |
| Generic commands | `backend/src/services/commandService.cjs` | V1 compatibility only; safety moves to Pi |
| Manual movement | `backend/src/services/manualMovementService.cjs` | BFF/session mapping; Pi becomes lease authority |
| Modes | `backend/src/services/controlService.cjs` | orchestration migrates to Pi ModeService |
| Servo setup | `backend/src/services/servoStatusService.cjs` | keep UX workflow; Pi validates hardware facts |
| Discovery | `backend/src/clients/discovery.cjs`, repository | remains gateway responsibility |
| Program control | `backend/src/services/robotProgramService.cjs` | remains gateway SSH capability, explicitly optional |

## Coupling and risk hotspots

1. `frontend/public/app.js` sends Pi method names directly through `command()`.
2. `commandService.cjs` owns an in-memory per-robot write lock and marks most
   failed writes `outcomeUnknown`, including some definite robot refusals.
3. `manualMovementService.cjs` duplicates motion timing/lease knowledge that is
   also implemented on the Pi.
4. `controlService.cjs` orchestrates Stop/Unload/Stand sequences that cannot
   protect the robot from another client calling the Pi directly.
5. `robotProgramService.cjs` is restricted to the configured SSH address; restart
   and reboot must be conditional capabilities.
6. Frontend state is maintained by several independent timers: recovery,
   heartbeat, movement, IMU calibration, telemetry and robot registry.
7. The generic `/commands` route exposes transport vocabulary to the UI and
   prevents independent evolution of the Pi and browser.

## Frontend coverage

| Area | Current modules/tests | V2 migration order |
|---|---|---:|
| Status/servo setup | `controls/servo-status.mjs`, `servo-setup.mjs`, `status-page.test.mjs` | 1 |
| Settings/camera/IMU | camera and IMU controls/tests | 2 |
| Actions/Pose Designer | `controls/pose-designer.mjs`, action tests | 3 |
| Vision/mode targets | mode-specific controls/tests | 4 |
| Control/manual movement | held movement, timing and continuity tests | 5 |
| Recovery | recovery monitor/popup tests | follows authoritative Pi events |

The live Pi registers modes 1–18, but dedicated web workflows/tests currently
exist only for a subset. V2 capabilities must not equate registration with
hardware verification.

## Migration boundary

V1 routes remain unchanged. V2 is added under `/api/v2`. The frontend uses one
typed client and a per-page feature flag. The outbound gateway adapter is chosen
with `ROBOT_UPSTREAM=v1|v2`; both adapters expose the same application-facing
interface.

