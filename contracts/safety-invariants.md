# Robot safety invariants

Status: mandatory Phase 0 contract. These rules remain authoritative on the Pi
regardless of whether a request arrives through JSON-RPC V1, REST V2, a local
gamepad bridge, a future ROS 2 bridge or another client.

## Ownership and admission

1. At most one owner may command body servos at a time.
2. All body-write paths must pass through one `MotionArbiter`; an adapter may not
   call the hardware SDK directly.
3. Valid owner kinds are explicit, at minimum: `manual_pc`, `gamepad`,
   `pose_designer`, `action_player`, `mode`, `recovery` and future `ros_bridge`.
4. Head motion may be admitted independently only where the policy matrix
   explicitly permits it. Recovery may override that permission.
5. Mode admission, IMU calibration, servo diagnostics, board-channel changes and
   action playback must be evaluated on the Pi immediately before execution.

## Stop and leases

6. Stop requests bypass ordinary write queues and must remain callable while a
   command is starting, executing or waiting for a response.
7. Software stop is cooperative and is not a hardware emergency stop. The UI and
   API documentation must not describe it as an E-stop.
8. Manual motion uses a bounded lease. Loss of renewals must finish safely and
   transition to the configured standing behavior without relying on the web.
9. A stopped or expired lease cannot be revived by a delayed renewal.
10. Network loss, browser closure or gateway restart must not leave indefinite
    body motion.

## Command outcome

11. A motor write with an unknown outcome is never retried automatically.
12. Every V2 body command has a stable command ID and one terminal outcome:
    `succeeded`, `failed`, `cancelled`, `rejected` or `outcome_unknown`.
13. `accepted` means admitted, not physically completed.
14. Partial multi-servo writes must be represented as `partial` or
    `outcome_unknown`; they must not be reported as a clean rejection.

## Recovery

15. Recovery is the highest-level body owner while active.
16. A recovery decision must contain the current `recovery_id`; stale and
    duplicate decisions are rejected.
17. Approval is allowed only after the Pi verifies the required IMU posture.
18. Previous held keyboard/gamepad input is never replayed after recovery.
19. Existing mode-specific behavior remains unchanged during structural work:
    Mode 2 requires a fresh target; Modes 3 and 4 resume only according to their
    current explicit approval contracts.
20. Existing retry count, cooldown, cancellation and supported-mode rules remain
    unchanged until a separately approved behavior change.

## Hardware and configuration

21. Servo IDs, position limits, durations and configured servo count are checked
    on the Pi even if the gateway already validated them.
22. Servo ID change requires the supported USB transport and explicit confirmation
    that exactly one servo is connected, followed by read-back verification.
23. Servo-bus diagnostics and telemetry cannot overlap body motion where the
    controller cannot safely multiplex reads and writes.
24. USB/UART transport changes require idle hardware and take effect only through
    the documented restart procedure.
25. Action names and paths are constrained to their approved library roots;
    action database integrity, frame duration and every pulse are validated
    before playback.

## Deployment

26. Runtime files are backed up before installation and rollback is available.
27. Service restart during deployment uses `TONYPI_SKIP_STARTUP_MOTION=1`.
28. Deployment preserves robot configuration, calibration and the AUTO stand-up
    setting unless an independently approved migration explicitly changes them.
29. Structural refactors must not change gait databases, servo mapping, speed
    profiles, calibration or recovery behavior in the same release.
30. Supervised hardware tests progress from read-only to head, isolated servo,
    supported walking and recovery; no level is skipped.

