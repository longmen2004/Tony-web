# Phase 4 closure

Closed on 2026-11-13. Phase 4 migrated every V0.1 compatibility surface that
the current Pi can expose and reconcile truthfully. V2 remains opt-in; V1 is
the rollback path.

## Completed

- Selected-robot presence and capabilities.
- Status-page batched servo position reads.
- Board communication GET/conditional PUT.
- Isolated-servo ID write with command reconciliation.
- Camera configuration GET/conditional PUT; preview remains V1.
- UserActions list and save; playback/preview remain V1.
- Recovery status and Continue/Stay stopped decisions; AUTO stand-up setting
  writes remain V1.
- Browser session authentication, CSRF protection, command persistence and
  safe read/write fallback rules established in Phases 1-3 remain intact.

## Verification

- Full automated regression: 907 tests passed, 0 failed.
- Live read-only recovery validation discovered robot
  `9E6E823A000000000000000000000000` at `192.168.0.205` and returned the
  expected V2 recovery representation: disabled, supported, no active recovery
  or pending approval, and supported modes 1-4.
- Earlier Phase 4 hardware checks cover servo positions, board communication,
  the Set-ID USB interlock, camera configuration safety and UserActions reads.
- No recovery decision was sent during closure because the robot had no real
  `awaiting_approval` recovery ID.

## Explicitly deferred

- The V2 mode-session adapter and mode events. The Pi lifecycle prerequisite
  (`GetModeSession`) was installed and live-tested after Phase 4 closed.
- Motion leases/arbiter for Manual PC and Gamepad.
- Action playback and pose-preview completion state.
- Full IMU calibration job lifecycle.
- Camera preview/status events, servo-count configuration and mode-specific
  target/settings resources.
- Restart/reboot resources, AUTO stand-up setting PUT and remaining V2 events.

These stay on V1. They are not partial V2 implementations: each needs a Pi
capability or a V0.1 contract extension before migration can preserve truthful
state and no-duplicate-write guarantees.

## Exit decision

Phase 4 is complete. Do not switch the product default to V2 or retire V1 yet.
The next phase begins with Pi prerequisites for authoritative mode and motion
ownership, followed by hardware integration tests and an explicit rollout gate.
