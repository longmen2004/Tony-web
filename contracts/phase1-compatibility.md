# Phase 1 compatibility implementation

Status: read-only slice, the first safety mutation and the initial event
stream are implemented; all other mutation resources remain disabled.

## Available behind the feature flag

- `GET /api/v2/robots`
- `GET /api/v2/robots/{robotId}/state`
- `GET /api/v2/robots/{robotId}/capabilities`
- `POST /api/v2/robots/{robotId}/stop`
- `GET /api/v2/robots/{robotId}/commands/{commandId}`
- WebSocket `/api/v2/robots/{robotId}/events` (see *Event stream* below)

Enable with:

```text
V2_ENABLED=true
V2_API_TOKEN=<random secret of at least 32 characters>
```

The token is a deployment secret. It must not be placed in frontend source,
URLs, screenshots or committed environment files. The compatibility API is dark
and returns the ordinary not-found response while `V2_ENABLED` is false.

## Truth and safety rules

- V1 routes and behavior are unchanged.
- Robot listing and presence come from the existing deduplicating repository.
- Capabilities use the confirmed V1 hardware read and explicitly separate
  registration, web UI, contract tests, hardware verification and recovery.
- Active mode is reported as unknown. The compatibility layer never treats the
  current `GetRunningFunc` stub as authoritative.
- No V2 mutation, movement, servo write, service restart or Pi change is part of
  this slice.
- V2 errors use RFC 9457 `application/problem+json`.
- Stop accepts no idempotency key, or a 16–128 character key. An identical
  replay returns the original command and never executes Stop twice; reuse for
  a different request is rejected.
- Stop defaults to `hold`, meaning the compatibility gateway adds no new
  standing action. Existing Pi gait shutdown may still finish in its own safe
  standing phase.
- `stand_slow` is deliberately unavailable through V2 until the Pi can confirm
  fall/recovery ownership immediately before admitting that movement.
- Commands are reconciled by polling their `Location`. Confirmed failure and
  unknown outcome remain distinct and are never automatically retried.

## Command and idempotency storage

- Commands and idempotency keys are stored durably in SQLite using the
  built-in `node:sqlite` module (no downloaded package). The default file is
  `backend/data/v2-commands.sqlite`; override it with `V2_DB_PATH` and tune lock
  waits with `V2_DB_BUSY_TIMEOUT_MS` (default 5000). `backend/data/` is
  git-ignored.
- Admission runs inside one `IMMEDIATE` transaction, so identical concurrent
  idempotent requests admit and execute exactly once. Idempotency keys are
  stored only as SHA-256 hashes, scoped per principal.
- Single-gateway file ownership: a file database is opened in WAL mode with
  `locking_mode = EXCLUSIVE` and `synchronous = FULL`. Exactly one gateway
  process owns the file; a second process cannot open it. Multiple gateway
  instances sharing one store are not supported.
- Restart reconciliation: any command still `accepted` or `running` when the
  store opens belonged to a process that ended without recording an outcome.
  It is marked `outcome_unknown` and is never rerun, because it may or may not
  have reached the robot.
- Retention: commands and idempotency keys are kept for 24 hours, then removed
  by periodic batched cleanup. In-flight commands are never deleted.
- `V2_DB_PATH=:memory:` is for tests only; it is not durable and not
  restart-safe.

## Event stream

`GET /api/v2/robots/{robotId}/events` with a WebSocket upgrade, following
`asyncapi-v0.1.yaml`. Framing is handled by the `ws` package (exact pin
`8.18.3`; Node has no built-in WebSocket server). `ws` is loaded only when
`V2_ENABLED=true`. When V2 is disabled no upgrade listener is attached, so the
endpoint does not exist.

Handshake (checked in this order; every refusal is an RFC 9457 problem and the
socket is closed):

| Condition | Status |
|---|---|
| Path is not an events path | 404 `not_found` |
| Gateway shutting down | 503 |
| Credential in the URL (`access_token`, `token`, …), unknown query parameter, or `since` that is not one non-negative safe integer | 400 `invalid_request` |
| Missing/invalid `Authorization: Bearer <V2_API_TOKEN>` | 401 + `WWW-Authenticate` |
| Robot ID fails `^[A-Za-z0-9_-]{1,128}$` | 400 |
| Unknown / conflicting / stale robot (same repository check as REST) | 404 / 409 / 503 |
| `V2_EVENT_MAX_CLIENTS` reached | 503 |

A plain (non-upgrade) HTTP request to the path returns 426. The token is
accepted only in the `Authorization` header. Browsers cannot set that header on
a WebSocket, so this endpoint is for gateway-side or native clients until a
separate browser credential is designed. Nothing logs headers or URLs.

Envelope: CloudEvents-style `specversion: "1.0"`, `id` (UUID), `type`, `source`,
`time`, `robot_id`, `sequence`, `data`. Event types published now:

- `robot.state.snapshot`: always the first message.
  `data.state` = robot presence (`robot`), `mode` reported as **unknown**
  (GetRunningFunc is never called or trusted), and `commands.active`: the
  accepted/running commands from the SQLite store (at most 100).
- `command.status.changed`: `data.command` (the same view as
  `GET …/commands/{id}`) and `data.previous_state` (`null` for `accepted`).
- `robot.presence.changed`: confirmed discovery repository state
  (`online`/`offline`/`conflict`, IP, model, version); `previous_status` is
  `null` on the first observation after the gateway starts. `last_seen`
  updates alone are not transitions. It is polled every
  `V2_EVENT_PRESENCE_POLL_MS`.

Sequence and durability:

- One sequence per robot, stored in SQLite (`v2_event_streams`, schema 2), so
  it stays monotonic across gateway restarts.
- Each persisted command transition (admission, `running`, terminal, and
  restart reconciliation to `outcome_unknown`) appends exactly one event in the
  **same transaction** as the row change. An update that changes no row (for
  example a duplicate finish) writes no event. An idempotent replay creates
  no transition and so no event. Delivery happens only after commit, and
  delivering or replaying an event never runs robot work.
- The snapshot reserves its own sequence (> `latest_sequence`). It is not
  stored, so other clients see a harmless gap. Sequences increase strictly but
  are not gap-free. Live delivery never drops an event silently: a client
  that cannot keep up is disconnected instead.

Replay (`?since=N`, N = any sequence the client received, including a
snapshot's):

- The log keeps the newest `V2_EVENT_REPLAY_LIMIT` sequences per robot, for up
  to the 24-hour retention period. `replay_floor` records the highest pruned
  sequence.
- If `replay_floor ≤ N ≤ latest_sequence`, the snapshot carries
  `resume: {requested_after: N, replay_available: true, replay_from}` and the
  stored events `N+1 … latest_sequence` follow immediately, in order, with
  their original `id`/`sequence` and the extension attribute `replayed: true`.
  `replay_from` is `null` when nothing was missed.
- Otherwise (pruned, or N above the latest sequence, for example after a
  database reset), `replay_available: false`, `replay_from: null` and nothing
  is replayed. The snapshot is authoritative and the client discards older
  state.
- Without `since`, the snapshot has no `resume` block.

Flow control and lifecycle:

- Publishing never waits for a socket. Each client's live backlog (events
  handed to the socket but not yet flushed) has a sustained bound
  (`V2_EVENT_CLIENT_QUEUE_MESSAGES`, `V2_EVENT_CLIENT_QUEUE_BYTES`). A short
  burst may exceed it while a healthy socket drains. The client is closed with
  1013 `slow_consumer` when:
  - its backlog stays over the bound for `V2_EVENT_CLIENT_DRAIN_MS`
    (default 2000), or
  - it has unflushed sends and none completes for `V2_EVENT_CLIENT_DRAIN_MS`,
    even below the bound, or
  - its backlog reaches 4× the bound (hard memory ceiling; immediate).
  It is terminated if the close does not complete within 1 s. Events are never
  skipped or reordered; a closed client resumes with `?since=`. The initial
  snapshot and replay burst counts toward stall detection but not the bound;
  it is bounded separately by `V2_EVENT_REPLAY_LIMIT`.
- The stream is server-to-client only. Any client message closes the stream
  with 1003. The maximum inbound frame is 1 KiB.
- Ping every `V2_EVENT_PING_INTERVAL_MS`. A client that has not answered by the
  next ping is terminated.
- A robot going stale or conflicting while connected is published as
  `robot.presence.changed`. The stream stays open.
- Shutdown closes streams first (1001 `server_shutdown`, terminate after 1 s)
  and refuses new upgrades, then the HTTP server stops. The command store closes
  last, so terminal transitions of in-flight commands are still logged and
  can be replayed after restart.

Not yet published: motion, mode, recovery, servo, IMU and camera events. They
need Pi-authoritative sources and are not inferred by the gateway.

## Next slice

Implement motion leases without changing the Pi gait or recovery logic.
