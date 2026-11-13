# Phase 3 steps 1-3: browser sessions and Settings sign-in

Status: **software complete**, implemented in the gateway, frontend transport
and Settings UI, and **off by default**.
V2 HTTP and the event WebSocket accept browser sessions; existing Bearer
clients remain supported. Real-robot validation has not been performed for this
step. V1 routes are unchanged.

## Enabling

```text
V2_ENABLED=true
V2_API_TOKEN=<unchanged, for non-browser clients>
V2_BROWSER_SESSIONS_ENABLED=true
V2_BROWSER_LOGIN_SECRET=<separate strong secret, 24-1024 chars, != V2_API_TOKEN>
V2_BROWSER_ORIGINS=https://robot.example.lan
```

Put the login secret only in the untracked `backend/.env` (git-ignored) or the
service environment. The configuration is refused at startup when sessions are
enabled without V2, with a short or reused secret, with no origins, with a
non-exact origin, or with an `http` origin (the cookie is `Secure`).

Local development without TLS: `V2_SESSION_INSECURE_LOCALHOST_DEV=true` drops
`Secure` (and the `__Host-` prefix, which browsers require to be Secure). It is
refused unless `HOST` is loopback, every origin is `localhost`, `127.0.0.1` or
`[::1]`, and `NODE_ENV` is not `production`.

With `V2_BROWSER_SESSIONS_ENABLED=false` nothing is created: cookies are
ignored, `/api/v2/auth/*` are ordinary unknown V2 paths (401 without, 404 with
a Bearer token) and the secret is not read.

## Endpoints

| Endpoint | Auth | Checks | Result |
|---|---|---|---|
| `POST /api/v2/auth/login` `{"password": "…"}` | none | exact Origin, JSON, ≤ 2 KiB, rate limit | 200 + `Set-Cookie` + `{data:{authenticated, csrf_token, expires_at, idle_expires_at}}` |
| `GET /api/v2/auth/session` | cookie | foreign Origin refused | 200, same body (lets a reloaded page recover its CSRF token) |
| `POST /api/v2/auth/logout` | cookie | exact Origin + `X-CSRF-Token` | 204, session revoked, cookie cleared (`Max-Age=0`) |

The session endpoints refuse query strings and an `Authorization` header (400).

### Localhost auto-session (`V2_BROWSER_AUTO_LOCALHOST`, off by default)

| Endpoint | Auth | Checks | Result |
|---|---|---|---|
| `POST /api/v2/auth/auto-session` (no body) | none | loopback TCP peer, `X-RCSA-Auto-Session: 1`, `Sec-Fetch-Site` = `same-origin` when sent, exact allowed `Origin` when sent, `Host` of an allowed origin, no `Authorization` | 200 + `Set-Cookie` + the login body |

- Exists only when the flag is true; otherwise it is an unknown path (404).
- Startup refuses the flag unless `V2_ENABLED`, `V2_BROWSER_SESSIONS_ENABLED`,
  a loopback `HOST`, `V2_SESSION_INSECURE_LOCALHOST_DEV=true`, `NODE_ENV` not
  `production` and only `localhost` / `127.0.0.1` / `[::1]` origins.
- It issues exactly the login session (same cookie, CSRF token, TTL, capacity
  and rotation of a presented cookie). It is not a second credential type.
- The custom header means a cross-site simple request (form, image, plain
  fetch) cannot reach it; a cross-origin fetch with the header needs a CORS
  preflight that the gateway does not approve. The `Host` check stops DNS
  rebinding. All refusals are fixed 403 problems without `Set-Cookie`.
- Advertised to the same-origin page as `"v2BrowserAutoSession": true` in
  `GET /api/health` (absent when off). The page then tries
  `GET /auth/session` (reload recovery) and, if that fails, one auto-session
  POST. On failure it stays on V1 with the manual sign-in form. No password
  is stored or pre-filled and no preference is written.

## Design

- **Opaque server-side sessions.** ID = 32 random bytes (base64url) from
  `crypto.randomBytes`. Stored only in gateway memory, keyed by SHA-256 of the
  ID. A session holds a random principal (for idempotency scoping), its CSRF
  token and two deadlines. A gateway restart logs everyone out.
- **Cookie.** `__Host-rcsa_v2_sid=<id>; Path=/; HttpOnly; SameSite=Strict;
  Secure; Max-Age=<TTL>`. No `Domain`. The browser never receives
  `V2_API_TOKEN` or the login secret.
- **Login secret check.** Both values are HMAC-SHA256'd with a per-process
  random key and compared with `crypto.timingSafeEqual`. No length or prefix
  leaks. Every failure is a generic `401 Login failed` with no cookie.
- **Lifetimes.** Absolute `V2_SESSION_TTL_MS` (default 8 h) and sliding idle
  `V2_SESSION_IDLE_MS` (default 30 min, never past the TTL). An expired session
  is deleted on access. A periodic, `unref`'d sweep removes the rest.
- **Rotation / fixation.** Login never adopts a client-supplied ID. Any
  presented session cookie is revoked and a fresh ID and CSRF token are issued.
- **Capacity.** At most `V2_SESSION_MAX` (default 16) sessions. At capacity the
  oldest is revoked to admit the new login.
- **Reads.** Any V2 HTTP GET/HEAD authenticates with the cookie instead of
  Bearer. A cookie request that carries a non-allowed `Origin` is refused.
- **Writes (CSRF).** Every cookie-authenticated method other than GET/HEAD
  (including logout, unknown routes and wrong methods) needs an exact
  `V2_BROWSER_ORIGINS` Origin and the session's `X-CSRF-Token` (compared in
  constant time) before routing. Otherwise: 403 `permission_denied`, and nothing
  reaches the robot. Bearer clients keep their current behavior (no
  Origin/CSRF needed).
- **Ambiguity.** A request with an `Authorization` header (any scheme) and the
  session cookie, or with the cookie twice, gets 401. An invalid cookie gets
  401 plus a clearing `Set-Cookie`.
- **Rate limiting.** Fixed window `V2_LOGIN_WINDOW_MS` (15 min): at most
  `V2_LOGIN_MAX_ATTEMPTS` (5) per client address and `V2_LOGIN_GLOBAL_MAX_ATTEMPTS`
  (50) across all clients. An attempt is reserved before the body is read, so
  parallel requests cannot bypass it. A success refunds that client's window.
  Refusals get 429 `too_many_requests` with `Retry-After`. At most
  `V2_LOGIN_TRACKED_CLIENTS` (1024) addresses are tracked. Beyond that, new
  addresses are capped only by the global window. The client key is the socket
  address. `X-Forwarded-For` is not trusted, so behind a reverse proxy all
  users share one bucket.
- **Origins and V1.** The global V1 origin gate lets a configured V2 browser
  origin through for `/api/v2` paths only. V1 paths still accept only their own
  origin and `FRONTEND_ORIGIN`. Cookies are first-party only (`SameSite=Strict`,
  no credentialed CORS), so the browser page must be served from the gateway
  origin or a same-origin proxy.
- **No secret exposure.** Nothing logs requests. Problem titles are fixed
  strings. Credentials, session IDs and CSRF tokens never appear in URLs (query
  strings are refused on the session endpoints) or in problem documents.
  Responses are `Cache-Control: no-store`.
- **Shutdown.** `app.close()` revokes every session, clears the limiter and
  stops the sweep timer. Calling it twice is safe.
- **No new dependency.** Built on `node:crypto` only.

## WebSocket session authentication

- Browser event streams use one session cookie plus an exact allowed Origin.
  Bearer clients remain supported, but Bearer and cookie credentials cannot be
  combined.
- Duplicate session cookies, credentials in the URL, and
  `Sec-WebSocket-Protocol` are rejected. Session IDs and CSRF tokens never
  appear in the stream URL or a subprotocol.
- Logout, login rotation, eviction, expiry, or explicit revocation promptly
  closes only that session's sockets with close code `1008`. Gateway shutdown
  closes streams with `1001`.
- Heartbeats revalidate and refresh the sliding idle deadline without extending
  the absolute TTL. A deadline timer prevents a socket from surviving until a
  later heartbeat.
- The browser opens a same-origin WebSocket with the URL as its only constructor
  argument. It applies snapshot/replay sequencing, reconnects with
  `?since=<last_sequence>` using bounded backoff, and polls HTTP while
  disconnected or unsupported. Close code `1008` and HTTP `401/403` are
  terminal until the user authenticates again.

## Tests

`backend/test/v2BrowserSessions.test.cjs`: configuration refusal; dark when
disabled; V2-disabled 404; login success and cookie attributes; localhost dev
cookie; generic failures, no echo or secret exposure, Origin/content-type/body
bounds, credentials in URL; reads by cookie and session status; CSRF
missing/wrong/other-session; Origin missing/wrong/non-exact; Bearer regression
and separate idempotency principals; ambiguous credentials; idle and absolute
expiry; rotation and fixation; CSRF-protected logout; rate limit with
concurrency and `Retry-After`; bounded limiter memory and global ceiling;
session capacity; sweep; clean shutdown; V1 unchanged.

`backend/test/v2Events.test.cjs`, `backend/test/v2EventSessions.test.cjs` and
`frontend/test/v2-event-transport.test.mjs`: Bearer regression; exact-Origin
cookie handshake; ambiguous credentials; URL/subprotocol refusal; logout,
rotation, expiry and shutdown; socket isolation; snapshot sequencing; reconnect
with `since`; bounded backoff; terminal `1008`; and polling fallback.

`frontend/test/v2-session-controller.test.mjs`: dark V1 default; explicit
opt-in and reload recovery; login/logout and CSRF handling; session-ended
fallback; bearer-host isolation; fixed non-secret preference; Settings views;
and checks that credentials, cookies and CSRF tokens are never persisted or
rendered.

## Settings sign-in UI

- Settings -> General -> API V2 session is the only browser entry point.
- The controls are closed by default, so an ordinary page load makes no V2
  session request (exception: the localhost auto-session above, only when
  `/api/health` advertises it). Opening them is an explicit opt-in and checks once for an
  existing session.
- The preference stores only the fixed value `1`; it never contains a password,
  cookie, session ID, CSRF token or Bearer credential. If enabled, a later page
  load may recover the HttpOnly-cookie session with `GET /auth/session`.
- The password field is cleared immediately on submit. The password is sent
  once in the login JSON body and is never placed in page state, browser
  storage, logs, URLs or status messages.
- A successful login configures the existing V2 host for session authentication,
  enabling the current robot-list, Stop and event-stream bridge. Logout,
  disable, expiry or revocation returns the page to V1 without affecting other
  controls.
- A trusted shell-provided Bearer host is not replaced by the Settings session
  controller.

## Validation record (2026-11-12)

- Focused HTTP/module/session tests: 95 passed.
- Full repository suite: 737 passed, 0 failed.
- A separately started localhost gateway (in-memory V2 database, development
  cookie restricted to `127.0.0.1`) completed the real HTTP lifecycle: login
  200, session recovery 200, logout 204, the revoked session 401, and the V1
  health route remained 200.
- The served frontend module graph, including all three new session modules,
  loaded successfully through the gateway.
- Native browser automation was unavailable in the validation environment.
  The UI/controller rendering and security properties are covered by the
  focused frontend tests.
- The first LAN checks were blocked by the execution network sandbox (they had
  no source address or interface); they did not show that the robot was offline.
  Repeating the checks outside that sandbox confirmed SSH port 22 and robot API
  port 9030 from the Wi-Fi interface.
- Targeted discovery found the real `RCSABOTPRO` at `192.168.0.205`. The
  reusable `backend/scripts/phase3-session-smoke.cjs` then validated a browser
  session against the running gateway and robot: initial WebSocket snapshot,
  reconnect snapshot, one idempotent global Stop with `finish_behavior=hold`
  (`succeeded`), logout 204, socket close 1008, revoked-session 401, and V1
  health 200.

Phase 3 therefore meets both its software and limited real-hardware acceptance
checks. The temporary gateway used an in-memory database and localhost-only
development cookie; its test credentials were not written to repository files.
