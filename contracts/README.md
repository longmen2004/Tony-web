# RCSA Robot API contracts

This directory contains Phase 0 drafts for the standards-based V2 migration.
Nothing here changes robot runtime behavior.

## Authority decisions

1. The Pi is the authoritative source for command IDs, motion leases, active
   mode, recovery, safety decisions and hardware state. The gateway may expose
   temporary `gateway-observed` command records while it fronts V1, but it may
   not claim physical completion.
2. Mode state has separate `loaded_mode_id`, `running` and `phase` fields. V2
   does not inherit the current `GetRunningFunc` stub behavior.
3. Command outcomes distinguish `not_executed`, `rejected`, `partial`,
   `unknown` and `executed`.
4. The Pi grants and reports the actual lease duration. A requested duration is
   advisory and bounded by Pi policy. During compatibility, a V1 movement token
   maps to one internal lease ID.
5. Stop behavior is explicit (`hold` or `stand_slow`). A Control-page Stop Task
   requests `stand_slow`; switching modes uses the mode-session transition
   policy and must not accidentally add duplicate standing actions.
6. Multiple clients require an exclusive Pi lease/owner. Browser or gateway
   memory alone is insufficient.
7. Pose Designer is included because the confirmed live Pi runtime contains its
   methods. Availability still comes from capabilities.
8. Mode setters that historically time out after applying return a command ID;
   final state is reconciled by the Pi and published as state/event, never by
   automatically resending the write.
9. Recovery capabilities publish the Pi list as observed. Current runtime
   evidence is modes 1–4 only.
10. Mode capability facts are separate: `registered`, `web_ui`,
    `contract_tested`, `hardware_verified`, `recovery_supported` and
    `requires_camera`.
11. Program restart and system reboot are optional gateway capabilities and are
    absent/unavailable when SSH control is not configured for that robot.
12. Problem types use stable `urn:rcsa:problem:<code>` identifiers until a
    durable documentation origin is deployed.
13. Event sequences are per robot. Every reconnect receives a snapshot. A
    bounded replay buffer may satisfy `since`; otherwise the snapshot explicitly
    reports that replay is unavailable.
14. Every V2 HTTP and WebSocket connection is authenticated. Credentials are
    provisioned outside the browser bundle and authorization is enforced again
    on the Pi for safety-sensitive operations.
15. Idempotency keys are scoped to principal, method, resource and canonical
    body and retained for at least 24 hours. Stop does not require a key.

## Files

- `openapi-v0.1.yaml` — REST V2 draft
- `asyncapi-v0.1.yaml` — WebSocket event draft
- `problem-types.md` — RFC 9457 codes and outcome semantics
- `safety-invariants.md` — mandatory Pi safety contract
- `pi-runtime-inventory.md` — evidence from the live installation
- `web-inventory.md` — current gateway/frontend coupling
- `v1-method-map-pi.md` — legacy RPC to target services
- `frontend-migration-map.md` — page-by-page migration/rollback
- `phase0-baseline.md` — test and runtime baseline
- `phase1-compatibility.md` — implemented V2 gateway slice and deployment flag
- `phase2-frontend.md` — frontend V2 modules, feature flag (default V1),
  credential provider, safe reads and the V2 `hold` global Stop
- `phase3-browser-sessions.md` — Phase 3 step 1: opt-in browser login,
  HttpOnly session cookie and CSRF for the V2 HTTP API (WebSocket unchanged)

- `phase4-closure.md` — completed migrations, live verification and deferred dependencies
- `phase5-pi-foundations.md` — authoritative Pi mode lifecycle and later ownership prerequisites

## Validation status

Both YAML files have been manually reviewed and parsed successfully with the
existing PyYAML 6.0.1 installation on the Pi using copies under `/tmp`; required
OpenAPI/AsyncAPI root objects were checked. This is YAML and root-structure
validation, not yet full OpenAPI/AsyncAPI semantic linting. No dependency was
installed and no robot API or hardware was accessed during validation.

