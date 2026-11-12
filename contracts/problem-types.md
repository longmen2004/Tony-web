# V2 problem types

V2 errors use RFC 9457 `application/problem+json`. `type` uses stable URNs until
a durable public documentation origin exists.

Required extensions:

- `code`: stable machine-readable code
- `outcome`: `not_executed`, `rejected`, `partial`, `unknown` or `executed`
- `retryable`: boolean; never implies automatic retry of motion
- `robot_id`, `command_id`: included when known

| Code | HTTP | Default outcome | Meaning |
|---|---:|---|---|
| `authentication_required` | 401 | not_executed | Missing or invalid V2 credential |
| `permission_denied` | 403 | not_executed | Authenticated client lacks permission |
| `invalid_request` | 400 | not_executed | Schema or parameter validation failed |
| `too_many_requests` | 429 | not_executed | Login rate limit reached; `Retry-After` gives seconds (`retryable: true`) |
| `idempotency_conflict` | 409 | not_executed | Key was already used with a different method, resource or body |
| `precondition_failed` | 412 | not_executed | `If-Match` does not match the current ETag |
| `robot_not_found` | 404 | not_executed | Unknown robot identity |
| `presence_stale` | 503 | not_executed | Discovery evidence is stale |
| `identity_conflict` | 409 | not_executed | Duplicate/ambiguous robot identity |
| `capability_unavailable` | 501 | not_executed | Robot/hardware does not implement the feature |
| `motion_owner_conflict` | 409 | not_executed | Another owner holds body control |
| `lease_expired` | 409 | not_executed | Motion lease is no longer valid |
| `recovery_owns_robot` | 409 | not_executed | Recovery currently owns body motion |
| `recovery_approval_required` | 409 | not_executed | Current recovery needs a decision |
| `stale_recovery_id` | 409 | not_executed | Decision does not match current recovery |
| `mode_not_idle` | 409 | not_executed | Operation requires mode zero/idle |
| `camera_in_use` | 409 | not_executed | Camera config change needs the camera and preview closed |
| `calibration_active` | 409 | not_executed | IMU calibration conflicts with operation |
| `joystick_active` | 409 | not_executed | Gamepad owns the servo bus |
| `diagnostic_motion_conflict` | 409 | not_executed | Servo diagnostic conflicts with body motion |
| `head_motion_blocked` | 409 | not_executed | Current owner or recovery policy blocks head motion |
| `usb_transport_required` | 409 | not_executed | Operation is unsupported on UART |
| `robot_rejected` | 422 | rejected | Pi definitely refused before execution |
| `partial_write` | 502 | partial | Some hardware writes may have completed |
| `outcome_unknown` | 504 | unknown | Transport lost confirmation after dispatch |
| `robot_unreachable` | 503 | not_executed | Request could not be delivered |
| `stop_unconfirmed` | 503 | unknown | Stop was attempted but final state is unknown |

Browser sessions (Phase 3) reuse these codes: a failed login, a missing,
expired or revoked session cookie, and ambiguous credentials (Bearer and
session cookie together) are `authentication_required`; a wrong or missing
`Origin` or `X-CSRF-Token` on a cookie write is `permission_denied`. Titles are
fixed strings and never contain a password, token, cookie or URL.

Motion requests with `partial` or `unknown` outcomes are never automatically
retried. Clients reconcile using command/state queries or require a user check.

## Idempotency contract

Keys are scoped to the authenticated principal, HTTP method, canonical robot
resource and request body. The server retains a completed-key record for at
least 24 hours. Reusing the same key with the same request returns the original
command; reusing it with a different method, resource or body returns
`idempotency_conflict`. Stop accepts a missing key so a safety stop is never
blocked by client bookkeeping.

