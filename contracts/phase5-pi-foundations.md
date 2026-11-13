# Phase 5 Pi foundations

## Step 1: authoritative mode lifecycle

Installed and verified on 2026-11-13.

The Pi now exposes `GetModeSession()` with `loaded_mode_id`, `running`, `phase`,
`last_error`, `revision` and `updated_at`. Existing lifecycle RPCs update the
session, and reads reconcile an automatic heartbeat unload against
`Running.RunningFunc`. `GetRunningFunc()` now returns the observed loaded mode
instead of a constant zero.

Host tests: 51 mode/recovery tests passed before installation. Installer tests:
5 passed. Live Mode 1 verification used only Load, Start, Stop and Unload (no
walking command) and observed:

1. loaded: mode 1, `ready`, not running;
2. started: mode 1, `active`, running;
3. stopped: mode 1, `ready`, not running;
4. unloaded: no mode, `idle`, not running.

Backup: `/home/pi/TonyPi/backups/mode-session-20261113-105714`.

## Step 2: gateway mode-session adapter

Implemented and live-verified on 2026-11-13.

- `GET /mode-session` returns the sanitized Pi lifecycle.
- `PUT /mode-session` requires an idempotency key, runs the existing Control
  start workflow, and succeeds only after Pi state confirms the requested mode
  is `active`.
- `DELETE /mode-session` runs the existing Stop workflow and succeeds only
  after Pi state confirms `idle`.
- Invalid mode/input combinations are rejected before any control work.

Live Mode 1 validation produced terminal `succeeded/executed` commands for both
PUT and DELETE, with `active` after PUT and `idle` after DELETE. No walking
command was sent; joystick service was restored and the temporary gateway was
closed.

Mode-specific physical health/events remain separate; lifecycle state does not
claim that motion or vision output completed.

## Step 3: frontend Start / mode-switch stop

Implemented behind the V2 flag (default V1, demo always V1); details in
`frontend-migration-map.md` ("Phase 5 step 3 status"). Start uses
`PUT /mode-session` and the stop before selecting another mode uses
`DELETE /mode-session`; each reports success only after a terminal command
whose result matches `active` / `idle`, falls back to V1 only before anything
was sent, and is never resent. Stop Task (V1 `reset`, which adds `stand_slow`),
Reset, Restart, Reboot and the heartbeat stay V1. Not yet validated on
hardware.

## Step 4: frontend mode-session sync and readback

Implemented behind the V2 flag (default V1, demo never reads it); details in
`frontend-migration-map.md` ("Phase 5 step 4 status"). The Control page reads
`GET /mode-session` once when a robot is selected, when Control is opened and
on "Refresh controller status" (no polling, no new write). `active` shows that
mode running without taking heartbeat ownership; for Mode 1 the input method
is not reported, so manual controls stay off until the user stops the mode
(unless the page started that run itself). `idle` clears stale local running
state without sending Stop. Other phases and failed reads change nothing. An
uncertain PUT/DELETE gets one readback: only an exact `active`/`idle` match
confirms it; otherwise it stays outcome-unknown, is never resent and never
falls back to V1. Not yet validated on hardware.
