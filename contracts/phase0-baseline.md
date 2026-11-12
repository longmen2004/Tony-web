# Phase 0 baseline

Captured: 2026-11-11 (Asia/Bangkok)

No robot motion, runtime mutation or service restart was performed while
capturing this baseline.

## Runtime evidence

- Live `RPCServer.py` SHA-256 matches `pi_pc_movement/RPCServer.py`.
- Live `Joystick.py` SHA-256 matches `pi_pc_movement/Joystick.py`.
- Live `Functions/Running.py` registers mode IDs 1–18. Registration is recorded
  separately from UI coverage and supervised verification.
- Live recovery support is explicitly limited to modes 1–4.
- `GetRunningFunc` currently returns zero unconditionally and is not a reliable
  source of active-mode state.

Read-only runtime snapshots are stored outside the website repository at:

```text
output/api_v2_phase0/pi_runtime_20261111/
```

## Web test baseline

Command:

```text
npm.cmd test
```

Result after closing the Phase 0 review blockers and expanding the V2 contract
smoke tests: **548 passed, 0 failed**.

The six contract tests verify that the contract set remains complete, that
the OpenAPI draft preserves Pi-authoritative command/lease/problem semantics,
that Stop remains callable, that safety-critical servo/head writes are covered,
that migration paths are either contracted or explicitly deferred, that auth,
precondition and idempotency semantics are stable, and that the event/safety
drafts retain reconnect sequencing and the core Pi interlocks.

## Pi host-side test baseline

Command, executed on Windows:

```text
python -m unittest discover -s . -p "test_*.py"
```

Result: **126 tests discovered/run, 19 errors**. The errors are pre-existing
host-environment incompatibilities rather than behavioral assertions:

- POSIX-only `fcntl` is unavailable on Windows.
- Pi-only `hiwonder` modules are not installed on the host.
- one source-read test uses the Windows default encoding instead of UTF-8.
- several SQLite action-player tests leave files open long enough for Windows
  temporary-directory cleanup to fail.

These failures define work required for the future Pi simulator/portable test
harness. They are not to be mixed into the first structural extraction change.

## Phase 0 decisions closed

- Loaded mode and running state are separate fields (`loaded_mode_id`,
  `running`, and `phase`).
- Authentication is required at the V2 boundary; provisioning remains a
  deployment concern and must not be hard-coded into the browser bundle.
- Mode capabilities use independent facts instead of assuming that registration
  means UI support or hardware verification.

## Follow-up toolchain work

- Run full OpenAPI/AsyncAPI semantic linting (YAML parsing and required root
  validation already pass).
- Capture machine-readable V1 response fixtures/golden traces without issuing
  live motion commands.

These items do not block freezing the Phase 0 architecture draft; they are
prerequisites for the first compatibility implementation and CI gate.

## Freeze status

**Phase 0 contract draft is frozen for compatibility implementation.** Changes
to authority, stop semantics, ownership, outcomes, authentication or safety
invariants now require an explicit contract change and matching tests.

