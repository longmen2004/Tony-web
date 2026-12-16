# RCSABOT backend

A local Node.js backend for discovering TonyPi robots and forwarding all 89 registered
robot API methods. It uses Node built-ins and has no npm dependencies.

## Start

```powershell
cd D:\works\official_work\projects\robots\website_ui_control_robot\backend
npm start
```

Open **http://127.0.0.1:3000**. The discovery button displays each robot's identity,
IP address, and presence. The backend also scans automatically every ten seconds.
Stop the backend with Ctrl+C.

Node.js 22.9 or later is required; this project was verified with Node.js 24.16.0.
No `npm install` is needed. If Node prints `.env not found`, it uses the defaults.

## Configuration

Optionally copy `.env.example` to `.env`, edit it, and restart:

```powershell
Copy-Item -LiteralPath .env.example -Destination .env
```

| Setting | Default | Purpose |
| --- | --- | --- |
| HOST | 127.0.0.1 | Bind address; localhost limits access to this computer |
| PORT | 3000 | Backend HTTP port |
| ROBOT_API_PORT | 9030 | Robot JSON-RPC port |
| RPC_TIMEOUT_MS | 5000 | Minimum RPC timeout; slower methods use at least 15000 ms |
| DISCOVERY_PORT | 9027 | Robot UDP discovery port |
| DISCOVERY_TIMEOUT_MS | 3000 | Time to collect discovery replies |
| DISCOVERY_BROADCAST_ADDRESSES | blank | Comma-separated broadcast targets; blank calculates them from active IPv4 adapters |
| DISCOVERY_INTERFACE_ADDRESS | blank | Optional local IPv4 adapter address |
| IDENTITY_PROBE_TIMEOUT_MS | 2000 | Find by address: time limit for the `GetRobotIdentity` fallback call |
| SCAN_INTERVAL_MS | 10000 | Background discovery interval; 0 disables automatic scans |
| ROBOT_TTL_MS | 30000 | Time since the last discovery reply before a robot becomes stale |
| FRONTEND_ORIGIN | blank | Optional exact origin of a separate frontend, such as http://localhost:5173 |
| ROBOT_SSH_ADDRESS | 192.168.0.205 | Only this robot IP may receive program-control SSH commands |
| ROBOT_SSH_KEY | ~/.ssh/codex_hiwonder_ed25519 | Private key used for `ssh pi@<address>` (no password prompt) |

On the current LAN, an explicit broadcast target is `192.168.0.255`.
A selected interface and broadcast target must belong to the same subnet.
Discovery sends `LOBOT_NET_DISCOVER` three times and reads `MODEL_VERSION:ID` replies.
The sender's address supplies the robot IP. Nothing is installed on the Pi.

Find by address (`POST /api/discover` with `{"address": "<private IPv4>"}`) first
sends the same packet to that one address. If no UDP reply comes from that
address, the gateway makes one read-only JSON-RPC call to the robot,
`GetRobotIdentity([])`, and accepts only
`[true, {id, model, version, machine_type}, "GetRobotIdentity"]` with the same
ID, model and version rules as a UDP reply. A timeout, error or unexpected
answer counts as "no reply". Broadcast scans never make this call.

### Start in API V2 without a manual login (localhost only)

`V2_BROWSER_AUTO_LOCALHOST=true` lets `npm start` → open
`http://localhost:3000` use Hybrid/API V2 at once. See the commented example
in `.env.example` (fictional values). On page load `/api/health` reports
`v2BrowserAutoSession: true`; the page then reuses its existing session
(`GET /api/v2/auth/session`) or sends one `POST /api/v2/auth/auto-session`
with the header `X-RCSA-Auto-Session: 1` and no body. The gateway answers
only when the TCP peer is loopback, `Sec-Fetch-Site` (if sent) is
`same-origin`, `Origin` (if sent) and `Host` match `V2_BROWSER_ORIGINS`, and
no `Authorization` header is present. It issues the ordinary HttpOnly
SameSite=Strict browser session; `V2_API_TOKEN` and the login secret never
reach the browser. The startup refuses the flag unless V2, browser sessions,
a loopback `HOST`, `V2_SESSION_INSECURE_LOCALHOST_DEV=true`, a non-production
`NODE_ENV` and localhost-only origins are all set. If it is off or fails, the
page stays on V1 and Settings → API V2 session still offers manual sign-in.
It sends nothing to the robot.

This gateway has no user login and defaults to localhost. Keep it local unless
access control is provided by your deployment. API key methods return sensitive
information; the backend does not log request bodies or robot results.

## Layers

```text
backend/
  src/
    app.cjs                    Creates and connects the components; starts the app
    server.cjs                 Creates the HTTP server
    config.cjs                 Environment configuration
    discover.cjs               Compatibility import for older discovery examples
    http/routes.cjs            URLs, JSON parsing, status codes, and static files
    services/robotService.cjs   Discovery and scan coordination
    services/commandService.cjs Robot-ID lookup, hardware preflight, RPC workflows
    repositories/robotRepository.cjs  In-memory identity and presence registry
    clients/discovery.cjs      UDP network discovery
    clients/robotApi.cjs        JSON-RPC transport and deadlines
    domain/commands/           All fourteen command catalogs; index exports all 89
    domain/validateCommand.cjs  Parameter, range, and hardware validation
    domain/robotResult.cjs      Normalizes vendor arrays and raw results
    domain/errors.cjs           Shared application errors
  scripts/smoke-test.cjs        Manual read-only test against real LAN robots
  test/                        Automated tests using simulated robots
```

Flow: frontend -> HTTP route -> service -> repository / domain validation -> client -> robot.
Importing these modules does not contact the network. Running the app starts discovery.
Frontend assets are served from `../frontend/public`; the six browser routes and
frontend setup are documented in `../README.md`.

## HTTP API

| Method | Path | Result |
| --- | --- | --- |
| GET | /api/health | Backend health and command count |
| POST | /api/discover | Discover robots and update the registry |
| GET | /api/robots | All remembered robots and current scan state |
| GET | /api/robots/:id | One remembered robot |
| GET | /api/robots/:id/health | Check the robot using echo |
| GET | /api/commands | Definitions of all 89 robot commands |
| POST | /api/robots/:id/servo-status | `{ids}`: measured positions, batched, non-overlapping |
| POST | /api/robots/:id/servo-setup | `{action:"diagnose"\|"set-id", confirmSingleServo:true, oldId, newId}`: isolated servo over USB or UART/GPIO |
| POST | /api/robots/:id/commands | Validate and execute a registered command |
| POST | /api/robots/:id/manual-movement | Held keys: `{action:"start", token, direction}`, `{action:"renew", token}`, `{action:"stop", token}`, which map to the Pi's PC movement API. The speed is the shared Walking speed: a new press sets the robot's keyboard timing factor (saved duration ÷ original, `services/keyboardTiming.cjs`) when it changed, after the robot is idle, and the reply includes `timing`. Movement button: `{action:"step", token, direction}`, which runs `RunActionWithSpeed` at that factor and returns after `active:false`. Action library: `{action:"play", token, library, actionName, times}` |
| POST | /api/robots/:id/movement-timing | `{profiles:{slow,normal,fast}}`: validates the values, stops movement, waits for idle, then `SetMovementTiming` |
| POST | /api/robots/:id/control | `{action:"start", mode:1-18, method:"pc"/"gamepad"}`, `{action:"stop"}`, `{action:"reset"}` or `{action:"restart"}` |
| GET | /api/robots/:id/program-status | `tonypi.service` / `joystick.service` state and whether a gamepad is attached (SSH) |
| GET | /api/state | Compatibility alias for the robot registry |
| GET | /discover | Compatibility discovery response, including an array of IP strings |

The same server serves `/`, `/app.js`, and `/pageStyle.css`.
A separate frontend can use the JSON API with `FRONTEND_ORIGIN` configured.

`/control` rules, implemented in `src/services/controlService.cjs`:

- **Start** first stops the previous task. It then sends `LoadFunc` and `StartFunc`. For the gamepad, it also starts `joystick.service`.
- **Stop** attempts every step even if one fails, in this order:
  1. Pause the gamepad service, `StopFunc` and `StopActionGroup` together.
  2. Stop PC movement (`StopPCMovement`) and **wait until `GetPCMovementStatus` reports `active:false`**. The Pi itself finishes the gait and stands. A Pi `error` is reported. A one-click action is stopped and followed by `stand_slow`.
  3. `UnloadFunc`.

  Failures are reported together as `STOP_UNCONFIRMED`. A second Stop waits for the first.
- **Stop, Reset and Restart** each cancel a Start that has not finished.
- **Reset** stops tasks and requests `stand_slow`. It then restores AUTO stand up to its earlier value.
- **Restart** runs `systemctl restart tonypi.service` over SSH, even if the program could not confirm Stop. It never reboots the Raspberry Pi.

SSH commands are a fixed list in `src/services/robotProgramService.cjs`; request bodies cannot add shell text.

The gateway sends one robot *write* at a time and answers `ROBOT_BUSY` (without sending) to a second one. Stop methods, `Heartbeat`, `RenewPCMovement` and `StopPCMovement` skip that lock, so walking renewals never fail because a head step is in flight. A held-key `StartPCMovement` that gets the local `ROBOT_BUSY` is retried briefly, because nothing was sent. A head step that gets it is skipped. Robot timeouts and rejections are never retried automatically.

### Discover and send a command from PowerShell

Keep `npm start` running in another terminal:

```powershell
$scan = Invoke-RestMethod -Method Post -Uri http://127.0.0.1:3000/api/discover
$scan.robots | Format-Table id, model, ip, status
$robotId = ($scan.robots | Where-Object status -eq 'online' | Select-Object -First 1).id
if (-not $robotId) { throw 'No unambiguous robot found' }

$commandBody = @{ method = 'add'; params = @(10, 20) } | ConvertTo-Json
Invoke-RestMethod -Method Post `
  -Uri "http://127.0.0.1:3000/api/robots/$robotId/commands" `
  -ContentType application/json -Body $commandBody
```

### Live V2 mode-session smoke test without UDP discovery

When Windows permits TCP/RPC to the robot but blocks the UDP discovery reply,
the explicit smoke script can register one known robot in memory for the life of
the test process. It starts Mode 1 without sending a movement command, confirms
the Pi reports `active`, stops the mode, and confirms `idle` before exiting:

```powershell
$env:ROBOT_ADDRESS = '192.168.0.205'
$env:ROBOT_ID = '9E6E823A000000000000000000000000'
$env:MODE_INPUT_METHOD = 'manual_pc' # or gamepad
node backend\scripts\mode-session-live-smoke.cjs
```

The script uses an in-memory V2 command store and does not change `.env` or the
normal robot registry. If a failure occurs after Start may have been admitted,
it makes one best-effort Stop and never resends Start.

Command request:

```json
{ "method": "GetCameraStatus", "params": [] }
```

Successful response:

```json
{
  "robotId": "9E6E823A000000000000000000000000",
  "method": "add",
  "result": 30
}
```

Send an empty parameter array for methods with no arguments. Optional arguments
use the defaults documented in the command catalog. Parameter names are labels;
requests contain positional arrays, not named parameter objects.
The `params` property may be omitted for a command whose arguments are all optional.
The `method` property is always required. Robot addresses come from discovery;
a command request cannot override the destination IP or port.

### Results and errors

The service returns the payload from vendor arrays such as `[true, payload, method]`.
`echo`, `add`, and `GetHardwareConfig` return raw results. Some vendor replies have
only two elements, and some use a different third-element method name.
A successful network check can legitimately return `false` as its payload.

Errors have a consistent JSON shape:

```json
{ "error": { "code": "INVALID_PARAMS", "message": "Wrong number of parameters for add" } }
```

| HTTP status | Meaning |
| --- | --- |
| 400 | Unknown command, malformed JSON, invalid ID, parameters, or values |
| 403 | Browser origin is not allowed |
| 404 | Robot or route not found |
| 405 | Wrong HTTP method |
| 409 | Conflicting robot identity, busy request, changed address, or cancelled preflight |
| 413 | Request body exceeds 16 KiB |
| 415 | JSON content type is required |
| 422 | Robot reported failure |
| 501 | Registered API is unsupported by the robot hardware |
| 502 | Unreachable robot, HTTP/JSON-RPC failure, or malformed robot response |
| 503 | Discovery unavailable or robot presence is stale |
| 504 | Robot RPC request timed out |

After a write request was sent, an error includes `details.outcomeUnknown: true`.
A failed multi-servo command can have applied some writes. The gateway never retries
commands automatically. Check the robot before deciding whether to retry a motion.

## Identity, hardware, and control behavior

- The robot registry is held in memory and is rebuilt through discovery after restart.
- `online` means a recent UDP reply; the separate health endpoint verifies the RPC API.
- Multiple current IPs claiming one ID, or multiple IDs claiming one IP, cause a conflict.
  RPC calls are blocked until the identity is unambiguous. An address change can remain
  conflicted until evidence for the previous address ages out after 30 seconds.
- Stale robots remain visible but cannot receive RPC calls until rediscovered.
- Servo and IMU commands first read `GetHardwareConfig`. Servo IDs, configured position
  limits, hardware capabilities, and IMU backend compatibility are checked before the
  requested command is forwarded. Position limits are additional to protocol limits.
- Servo pairs use `[durationMs, count, id, pulse, ...]`. Duration is 0..30000 ms,
  bus positions are 0..1000, and PWM positions are 500..2500. Configured bus limits
  can be narrower. Duplicate IDs and mismatched pair counts are rejected.
- Vision points are normalized coordinates: `[mode, [0.5, 0.5]]`, with coordinates
  in 0..1. They are not pixel coordinates. Vision mode must be 2, 4, or 5.
- Camera dimensions are even integers from 16 to 8192; fps is greater than 0 and
  at most 120. USB and CSI selectors support `auto` on the inspected robot.
- The three servo-deviation APIs are unavailable on `bus_servo_controller`; they
  remain in the catalog for compatible hardware and return HTTP 501 on this robot.
- `GetRunningFunc` always reports zero in the installed robot implementation.
  The mode-4 vision point/threshold handlers can time out after applying changes.
- Simultaneous write requests to one robot return HTTP 409 instead of queuing stale
  intents. Stop/finish/unload and Heartbeat requests can pass this request lock.
  A stop during hardware preflight cancels the pending write before transmission.
- `RunAction` can acknowledge without executing when already busy. A successful
  action RPC does not prove physical completion. This gateway cannot fix that
  behavior without changes to the robot implementation.
- The gateway never sends automatic Heartbeats. When using an active robot mode,
  its controller should explicitly send `Heartbeat` about every two seconds while
  it owns control. The robot's watchdog deadline is seven seconds. Ownership between
  separate controllers is not enforced by the robot or this local gateway.
- Closing the browser, stopping this backend, or an HTTP timeout does not guarantee
  a running action has stopped. `StopActionGroup` and `StopBusServo` are cooperative
  stop requests, not hardware emergency stops. Torque-release tests require support.

## Tests

```powershell
npm test
```

Automated tests use simulated robot replies and temporary localhost HTTP servers.
They cover all 89 command routes, argument validation, discovery, duplicate identities,
stale presence, hardware restrictions, timeouts, error responses, and stop preflight.
They never operate a physical robot or read real API keys.

For an explicit read-only LAN check:

```powershell
npm run test:robot
```

This discovers robots and calls only `echo`, `GetHardwareConfig`, and `GetCameraStatus`.
It does not run motion, torque, calibration, API-key, camera-start, or Heartbeat methods.
Live verification on 21 October 2026 found RCSABOTPRO at 192.168.0.205, with 16 bus
servos and backend `bus_servo_controller`; echo and camera-status requests succeeded.
Camera preview was stopped. Physical movement and calibration were not retested.

## Cleanup

The original discovery page was retained under `backend/public` and connected to
this API. Empty frontend pages, the unused navigation prototype, outdated architecture
notes, and the old hardcoded manual tests were replaced with this documented backend.
Files elsewhere in the robots workspace, the API guide, and Pi software were preserved.
