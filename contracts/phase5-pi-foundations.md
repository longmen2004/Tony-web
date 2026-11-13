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

The next step is the gateway V2 `GET/PUT/DELETE /mode-session` adapter and its
command reconciliation. Mode-specific physical health/events remain separate;
the lifecycle does not claim that motion or vision output completed.
