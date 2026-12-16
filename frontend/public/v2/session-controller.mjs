// API V2 browser session controller (Phase 3 step 3). Contract:
// contracts/phase3-browser-sessions.md "Settings login UI".
//
// Owns the Settings login/status/logout flow and is the only code that switches
// the page's V2 host into browser session mode. It never touches V1.
//
// Dark by default:
// - Creating the controller and calling start() sends nothing unless the user
//   has opened the API V2 session controls before (a non-secret boolean
//   preference). Without it the page is exactly the V1 page: no request to
//   /api/v2/auth/session and the host stays on V1.
// - enable() is the explicit user action that opens the controls. It stores the
//   preference and only then checks for an existing session (recovery).
// - disable() signs out (best effort), forgets the preference and returns the
//   host to V1.
// - start({ autoSession: true }) is the localhost exception: used only when
//   the same-origin gateway advertises V2_BROWSER_AUTO_LOCALHOST. It needs no
//   password and writes no preference (see autoStart below).
//
// Secrets:
// - The password is handed straight to the HTTP client for one POST and is
//   never stored, returned, emitted or put in a view, message or error.
// - The CSRF token and the session cookie are never visible here: the cookie is
//   HttpOnly and the token stays inside the HTTP client closure.
// - view() contains only the phase, a sanitized reason code, the two expiry
//   timestamps and the enabled flag.
//
// Host:
// - Signed in   -> host.configure({ flag: 'v2', auth: 'session' }).
// - Signed out  -> host.reset() (V1), but only if the host is in session mode;
//   a bearer host configured by a trusted shell is never changed.
// - When the bridge reports that the session was refused (401/403, stream close
//   1008) the controller shows 'ended'. The host is left configured so the
//   sidebar keeps saying V1 is in use; signing in again reconfigures it.
import { createV2Client } from './http-client.mjs';

export const SESSION_PHASES = Object.freeze(['disabled', 'checking', 'signed_out', 'signing_in', 'signed_in', 'signing_out', 'ended']);
const BUSY = ['checking', 'signing_in', 'signing_out'];
const safeCode = value => typeof value === 'string' && /^[a-z0-9_]{1,64}$/.test(value) ? value : 'error';
const safeTime = value => typeof value === 'string' && value.length <= 64 && /^[0-9T:.+\-Z]+$/.test(value) ? value : null;

// Maps a client failure to a reason code shown by the Settings panel.
function failureReason(error, during) {
  const status = error?.status;
  if (during === 'login') {
    if (status === 401) return 'login_failed';
    if (status === 429) return 'too_many_requests';
    if (status === 403) return 'origin_refused';
    if (status === 404) return 'sessions_unavailable';
  }
  if (during === 'check' && (status === 401 || status === 403)) return null; // simply not signed in
  if (during === 'check' && status === 404) return 'sessions_unavailable'; // gateway without V2 browser sessions
  if (status === 0 && error?.code === 'credential_unavailable') return null;
  return safeCode(error?.code);
}

// In-memory preference for tests and hosts without storage.
export function memoryPreference(initial = false) {
  let value = initial === true;
  return { get: () => value, set: next => { value = next === true; } };
}

export function createSessionController({
  host,
  preference = memoryPreference(),
  createClient = createV2Client,
  fetch,
  origin,
  onChange = () => {}
} = {}) {
  if (!host || typeof host.get !== 'function' || typeof host.configure !== 'function' || typeof host.reset !== 'function') {
    throw new TypeError('A V2 host is required');
  }
  if (!preference || typeof preference.get !== 'function' || typeof preference.set !== 'function') {
    throw new TypeError('preference must have get() and set()');
  }

  let client = null;
  let phase = 'disabled';
  let reason = null;
  let expiresAt = null;
  let idleExpiresAt = null;
  let seq = 0; // the latest operation; older results are ignored
  let pendingLogin = null; // the in-flight login request, if any

  function getClient() {
    if (!client) {
      client = createClient({ session: true, ...(fetch ? { fetch } : {}), ...(origin ? { origin } : {}) });
    }
    return client;
  }

  function view() {
    return Object.freeze({
      enabled: phase !== 'disabled',
      phase,
      busy: BUSY.includes(phase),
      reason,
      expiresAt,
      idleExpiresAt
    });
  }

  function emit() {
    try { onChange(view()); } catch (error) { queueMicrotask(() => { throw error; }); }
  }

  function set(nextPhase, nextReason = null, session = null) {
    phase = nextPhase;
    reason = nextReason;
    expiresAt = session ? safeTime(session.expiresAt) : null;
    idleExpiresAt = session ? safeTime(session.idleExpiresAt) : null;
    emit();
  }

  const sessionHost = () => host.get().auth === 'session';
  const bearerHost = () => host.get().auth === 'bearer';

  function useSession() {
    if (bearerHost()) return; // a trusted shell owns this host
    host.configure({ flag: 'v2', auth: 'session' });
  }
  function useV1() {
    if (sessionHost()) host.reset();
  }

  // The host changes first, so listeners of the new view already see V2.
  function signedIn(session) {
    useSession();
    set('signed_in', null, session);
  }
  function signedOut(nextReason, nextPhase = 'signed_out') {
    useV1();
    set(nextPhase, nextReason);
  }

  // Reads GET /auth/session. Used only after the user opened the controls.
  async function check() {
    if (phase === 'disabled') return view();
    const op = ++seq;
    set('checking', null);
    let session;
    try {
      session = await getClient().loadSession();
    } catch (error) {
      if (op === seq) signedOut(failureReason(error, 'check'));
      return view();
    }
    if (op === seq) signedIn(session);
    return view();
  }

  // Page start: recovery runs only when the user opened the controls earlier.
  // autoSession: true only when the same-origin gateway advertised the
  // localhost auto-session (GET /api/health v2BrowserAutoSession). Then the
  // controls open without a stored preference: an existing session is reused
  // (page reload), otherwise one POST /auth/auto-session is tried. Any failure
  // leaves the page on V1 with the manual sign-in form available.
  async function start({ autoSession = false } = {}) {
    if (phase !== 'disabled') return view();
    if (autoSession === true) return autoStart();
    let wanted = false;
    try { wanted = preference.get() === true; } catch { wanted = false; }
    if (!wanted) return view();
    phase = 'signed_out';
    return check();
  }

  async function autoStart() {
    phase = 'signed_out';
    const op = ++seq;
    set('checking', null);
    let session;
    try {
      session = await getClient().loadSession(); // reload: keep the current session
    } catch {
      try {
        session = await getClient().autoSession();
      } catch {
        if (op === seq) signedOut('auto_session_failed');
        return view();
      }
    }
    if (op === seq) signedIn(session);
    return view();
  }

  // Explicit user action: show the controls and look for an existing session.
  async function enable() {
    try { preference.set(true); } catch { /* storage unavailable: this page only */ }
    if (phase !== 'disabled') return view();
    phase = 'signed_out';
    return check();
  }

  async function login(password) {
    if (phase === 'disabled' || BUSY.includes(phase)) return view();
    const op = ++seq;
    set('signing_in', null);
    let session;
    const attempt = Promise.resolve().then(() => getClient().login(password));
    pendingLogin = attempt;
    try {
      session = await attempt;
    } catch (error) {
      if (op === seq) signedOut(failureReason(error, 'login'));
      return view();
    } finally {
      if (pendingLogin === attempt) pendingLogin = null;
    }
    if (op === seq) signedIn(session);
    return view();
  }

  // The page returns to V1 whatever the gateway answers. If the gateway could
  // not be reached the reason says so: the cookie may stay valid until expiry.
  // A login still in flight is awaited first, so its session is revoked too.
  async function logout() {
    if (phase === 'disabled' || phase === 'signing_out') return view();
    const op = ++seq;
    set('signing_out', null);
    let failure = null;
    if (pendingLogin) await pendingLogin.catch(() => {});
    try { await getClient().logout(); } catch (error) { failure = error; }
    if (op !== seq) return view();
    // 401 / nothing sent: there was no session to revoke. Anything else (403
    // CSRF/Origin refusal, 5xx, network) may have left the session alive.
    const unconfirmed = failure && !(failure.status === 401 || (failure.status === 0 && failure.code === 'credential_unavailable'));
    signedOut(unconfirmed ? 'logout_unconfirmed' : null);
    return view();
  }

  async function disable() {
    if (phase === 'disabled') return view();
    if (phase === 'signed_in' || phase === 'ended' || phase === 'checking' || phase === 'signing_in') await logout();
    try { preference.set(false); } catch { /* storage unavailable */ }
    ++seq;
    useV1();
    set('disabled', null);
    return view();
  }

  // Bridge status (bridge.mjs status()): the gateway refused the session.
  function noteBridgeStatus(status) {
    if (phase !== 'signed_in' || !sessionHost()) return;
    if (status?.auth === 'session' && status.mode === 'v1_fallback' && status.reason === 'unauthorized') {
      set('ended', 'session_ended');
    }
  }

  return Object.freeze({ view, start, enable, disable, check, login, logout, noteBridgeStatus });
}
