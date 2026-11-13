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

The next step is the rollback-safe frontend Start/Stop migration. Mode-specific
physical health/events remain separate; lifecycle state does not claim that
motion or vision output completed.
