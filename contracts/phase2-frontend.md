# Phase 2: frontend V2 migration

Status: steps 1–6 implemented. **V2 is off by default.** With the default flag
the page is the unchanged V1 page and sends no V2 request.

| Step | Module | What it does |
|---|---|---|
| 1 | `frontend/public/v2/http-client.mjs` | V2 HTTP client: header-only credential, no retries, sanitized RFC 9457 errors |
| 2 | `frontend/public/v2/event-transport.mjs` | Transport abstraction; browser WebSocket reported unavailable, GET `/state` polling |
| 3 | `frontend/public/v2/robot-store.mjs` | Immutable per-robot store (snapshot-before-events, monotonic commands, mode unknown) |
| 4 | `frontend/public/v2/host.mjs`, `frontend/public/v2/bridge.mjs` | Feature flag + host credential provider; safe reads with V1 fallback |
| 5 | `frontend/public/controls/global-stop.mjs`, bridge `stop()` | Global safety Stop as V2 `hold`, reconciled by GET command polling |
| 6 | `frontend/public/components/v2-status.mjs`, `app.js`, `index.html` | Status line, wiring, instant fallback |

Tests: `frontend/test/v2-http-client`, `v2-event-transport`, `v2-robot-store`
(steps 1–3) and `frontend/test/v2-bridge.test.mjs` (steps 4–6).

## Feature flag

- `frontend/public/v2/host.mjs` exports `v2Host`, `configureV2Host` and
  `resetV2Host`. The flag is `'v1'` (default) or `'v2'`; any other value is
  treated as `'v1'`.
- There is no URL, storage, cookie or config-file switch. Only a trusted host
  module that imports `host.mjs` can turn V2 on:

  ```js
  import { configureV2Host } from '/v2/host.mjs';
  configureV2Host({ flag: 'v2', credentialProvider: () => secretHeldInMemory });
  ```

- Instant fallback: `resetV2Host()` (or `configureV2Host({ flag: 'v1' })`).
  Polling and Stop reconciliation stop at once, the V2 status line disappears,
  and the next robot-list read and the next Stop use V1.

## Credential

- The browser has no secure way to obtain the V2 credential yet (no login flow,
  and the gateway refuses credentials in URLs). V2 therefore stays unavailable
  unless a host supplies an **in-memory credential provider** through the module
  API above. No token input field or runtime config was added.
- The provider is called by the HTTP client for each request and its value goes
  only into the `Authorization` header to the same origin under `/api/v2`.
- The credential is not put in a URL, localStorage, sessionStorage, cookies,
  logs, the DOM, a committed file or a global variable. `v2Host.get()` holds only
  the provider function and serializes as `{ flag, hasCredentialProvider }`.
- Gateway and Pi authentication are unchanged.

## Routing (bridge `status().mode`)

| Situation | Mode | Robot list | Global Stop |
|---|---|---|---|
| flag `v1` (default) | `v1` (dark, nothing shown) | V1 | V1 |
| flag `v2`, no provider | `v1_fallback` / `credential_unavailable` | V1 | V1 |
| flag `v2`, client cannot start | `v1_fallback` / `client_unavailable` | V1 | V1 |
| flag `v2`, any 401/403 | `v1_fallback` / `unauthorized` until the host reconfigures | V1 | V1 |
| flag `v2`, provider present | `v2` (polled, `realtime: false`) | V2, V1 fallback per read | V2 `hold` when eligible |

When the flag is on, the sidebar line `#api-status` states the mode in plain
text, for example *"API V2 unavailable: this browser has no secure V2
credential. Using V1 for the robot list and Stop."*

## Step 4: safe reads

- **Robot list and presence:** `registry()` and startup call
  `bridge.listRobots()`. With V2 it reads `GET /api/v2/robots` and maps each
  entry to the V1 shape the page already renders (V2 `offline` is shown as the
  V1 `stale`). Unknown fields are dropped.
- **Fallback:** a failed V2 read (network, timeout, 5xx, invalid response) is
  answered by the V1 `GET /api/robots` for that read; the status line names the
  reason. The next read tries V2 again. A 401/403 switches the page to V1.
- **State and capabilities:** while a live robot is selected, `GET /state` is
  polled every 10 s through the step 2 transport into the step 3 store, and
  `GET /capabilities` is read once. In Phase 2 they fed only the status line
  (poll health, `api_version`); since Phase 4 step 1 the selected robot's
  presence also updates the robot selector and Overview, and capabilities are
  kept read-only in `state.v2Capabilities`. **Mode state is never taken from V2 and never written into the
  page's own mode/ownership fields;** the compatibility gateway reports it as
  `unknown`.
- **Command status:** `GET /commands/{id}` is used for the Stop below.

## Step 5: global safety Stop as V2 `hold`

Applies to the header STOP button and Space **outside the Control page**.

- One user action sends exactly one Stop: either V2 or the unchanged V1
  requests. It is decided before anything is sent.
- V2 is used only when the mode is `v2` and the press is eligible:
  not demo, a robot is selected, its ID matches the V2 pattern, and no Pose
  Designer preview is running (V2 `hold` does not include `StopUserAction`).
- The Control page keeps its V1 Stop Task (`reset` → `stand_slow`). Reset and
  `stand_slow` are not migrated.
- `POST /api/v2/robots/{id}/stop` with `{"finish_behavior":"hold"}` and a fresh
  `Idempotency-Key` per press. Keys are never shared between presses.
- After `202` the command is reconciled by polling `GET /commands/{id}` (1 s,
  backoff after read errors, 150 s budget) because the browser event stream is
  safely unavailable. The status line shows *sending*, *accepted*, *running*,
  *succeeded*, *failed*/*rejected*/*cancelled* or *outcome unknown*.
- **Never retried automatically.** A lost or unreadable answer, a 5xx, a
  vanished command (404), a refused credential during reconciliation or an
  exhausted budget is shown as `outcome_unknown` ("Check the robot; it was not
  sent again"). A certain refusal (4xx with `not_executed`) is shown as failed
  ("Press Stop again").
- **No V1 second Stop.** Once the V2 POST may have left the browser, no V1 Stop
  is sent for that press, whatever the outcome. The only V1 Stop that follows a
  V2 attempt is when the client failed *before building the request* (no
  credential at that moment). Nothing reached the gateway, so the V1 Stop is the
  first and only Stop.
- As with V1, local inputs are released first (held key, head control,
  heartbeat). Releasing a held key still sends that keyboard session's own V1
  `manual-movement` stop. That is keyboard behavior, which stays on V1, not
  part of the global Stop.

### Coverage difference to review before enabling V2 Stop

The gateway's V2 `hold` runs its stop-everything (gamepad service, `StopFunc`,
`StopActionGroup`, manual movement sessions, `UnloadFunc`). The V1 global Stop
also sends `StopBusServo` (and `StopUserAction` while a preview runs). The
preview case keeps V1. A single `SetBusServoPulse` (Overview joint target or a
saved pose) is **not** interrupted by V2 `hold`. It still finishes its own short
move. This is accepted only because V2 is opt-in. Close the gap in the gateway
before V2 becomes the default.

## Step 6: what stays on V1

Everything else is unchanged and has no access to V2: Reset/`stand_slow`,
walking, keyboard and gamepad, modes and mode settings, actions and sequences,
Pose Designer, camera, IMU, servo status/setup/count, board settings, discovery
(`POST /api/discover`), recovery decisions, heartbeat, restart and reboot. A test
checks that only `app.js` imports the V2 modules and that it uses the bridge only
for `listRobots`, `selectRobot`, `selectedRobot`, `status` and `dispose` (Stop
goes through `controls/global-stop.mjs`). `selectedRobot` was added in Phase 4
step 1 (read-only presence and capabilities for the robot selector/Overview;
see `frontend-migration-map.md`).

## Exit criteria status

1. Existing page tests remain green: run `npm test` at the root.
2. No migrated path sends generic `/commands`: the V2 Stop path sends only `POST /stop`.
3. Stop stays available while another request is pending (`runWrite` `stop: true`).
4. Unknown outcomes are not retried (tested).
5. Snapshot-before-events (step 3 store; polling delivers snapshots only).
6. V1 rollback is tested (flag off, fallback, reset mid-reconciliation). The
   default stays V1.
