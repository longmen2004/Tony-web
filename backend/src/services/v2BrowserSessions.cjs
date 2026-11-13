// Phase 3 step 1: browser sessions for the V2 HTTP API.
//
// Server-side opaque sessions held only in this process's memory. The browser
// gets an HttpOnly cookie carrying a random session ID and a per-session CSRF
// token; it never sees V2_API_TOKEN or the login secret. Session IDs are stored
// only as SHA-256 hashes, so a heap dump or debug print of the map does not
// reveal a usable cookie. Everything is bounded: session count, rate-limiter
// entries, request bodies (in the route) and lifetimes.
const crypto = require('node:crypto');

const SESSION_ID_PATTERN = /^[A-Za-z0-9_-]{43}$/; // 32 random bytes, base64url

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest();
}

function randomToken() {
  return crypto.randomBytes(32).toString('base64url');
}

// Constant-time check of the login secret. Both sides are HMACed with a
// per-process random key first, so the comparison runs on equal-length digests
// and neither the secret's length nor a matching prefix leaks through timing.
function createSecretVerifier(secret) {
  const key = crypto.randomBytes(32);
  const digest = value => crypto.createHmac('sha256', key).update(value, 'utf8').digest();
  const expected = digest(secret);
  return function verify(supplied) {
    if (typeof supplied !== 'string') return false;
    return crypto.timingSafeEqual(digest(supplied), expected);
  };
}

// Constant-time equality for two arbitrary strings (CSRF token check).
function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  return crypto.timingSafeEqual(sha256(a), sha256(b));
}

function createV2SessionStore({ ttlMs, idleMs, maxSessions, now = Date.now, cleanupIntervalMs }) {
  // key: hex SHA-256 of the session ID. Map preserves insertion order, so the
  // first entry is always the oldest session (used for capacity eviction).
  // The key doubles as the session's `ref`: an opaque handle that long-lived
  // connections (the WebSocket stream) keep instead of the session ID itself.
  const sessions = new Map();
  // Told about every session that ends, whatever the reason, so holders of a
  // ref can react at once without scanning their own state.
  const endListeners = new Set();
  let closed = false;
  const timer = setInterval(sweep, cleanupIntervalMs || Math.min(idleMs, 60000));
  timer.unref();

  function expired(session, at) {
    return at >= session.expiresMs || at >= session.idleExpiresMs;
  }
  // reason: 'revoked' (logout, login rotation, capacity), 'expired' or 'shutdown'.
  function end(key, reason) {
    if (!sessions.delete(key)) return false;
    for (const listener of [...endListeners]) {
      try { listener(key, reason); } catch { /* a faulty listener must not stop the others */ }
    }
    return true;
  }
  function sweep() {
    const at = now();
    for (const [key, session] of [...sessions]) if (expired(session, at)) end(key, 'expired');
  }
  function view(session, ref) {
    return {
      ref,
      principal: session.principal,
      csrfToken: session.csrfToken,
      expiresMs: session.expiresMs,
      idleExpiresMs: session.idleExpiresMs
    };
  }
  function create() {
    if (closed) throw new Error('Session store is closed');
    sweep();
    // Bounded: at capacity the oldest session is revoked to admit the new login.
    while (sessions.size >= maxSessions) end(sessions.keys().next().value, 'revoked');
    const id = randomToken();
    const at = now();
    const session = {
      principal: 'browser-session:' + crypto.randomUUID(),
      csrfToken: randomToken(),
      createdMs: at,
      expiresMs: at + ttlMs,
      idleExpiresMs: Math.min(at + idleMs, at + ttlMs)
    };
    const ref = sha256(id).toString('hex');
    sessions.set(ref, session);
    return { id, ...view(session, ref) };
  }
  // Live session by ref, or null (an expired one is ended on the way). With
  // slide, the idle deadline moves forward but never past the absolute TTL.
  function lookup(ref, slide) {
    if (closed || typeof ref !== 'string') return null;
    const session = sessions.get(ref);
    if (!session) return null;
    const at = now();
    if (expired(session, at)) { end(ref, 'expired'); return null; }
    if (slide) session.idleExpiresMs = Math.min(at + idleMs, session.expiresMs);
    return view(session, ref);
  }
  // Returns the live session (sliding the idle deadline) or null. Malformed IDs
  // are refused before hashing so arbitrary cookie junk never reaches the map.
  function get(id) {
    if (closed || typeof id !== 'string' || !SESSION_ID_PATTERN.test(id)) return null;
    return lookup(sha256(id).toString('hex'), true);
  }
  function revoke(id) {
    if (typeof id !== 'string' || !SESSION_ID_PATTERN.test(id)) return false;
    return end(sha256(id).toString('hex'), 'revoked');
  }
  function close() {
    if (closed) return;
    closed = true;
    clearInterval(timer);
    for (const key of [...sessions.keys()]) end(key, 'shutdown');
    endListeners.clear();
  }
  return {
    create, get, revoke, close, sweep,
    peek: ref => lookup(ref, false),
    refresh: ref => lookup(ref, true),
    onEnd(listener) { endListeners.add(listener); return () => endListeners.delete(listener); },
    size: () => sessions.size,
    isClosed: () => closed
  };
}

// Fixed-window login limiter. An attempt is reserved *before* the body is read,
// so parallel requests cannot all slip past the check. A successful login
// refunds that client's window. Memory is bounded: at most `maxClients`
// per-client entries; when the table is full of live entries, a new client is
// limited only by the global window (which also caps clients that rotate
// addresses).
function createLoginRateLimiter({ maxAttempts, globalMaxAttempts, windowMs, maxClients, now = Date.now }) {
  const clients = new Map();
  let global = { count: 0, resetMs: 0 };

  function windowFor(entry, at) {
    if (at >= entry.resetMs) { entry.count = 0; entry.resetMs = at + windowMs; }
    return entry;
  }
  function retryAfter(entry, at) {
    return Math.max(1, Math.ceil((entry.resetMs - at) / 1000));
  }
  function prune(at) {
    for (const [key, entry] of clients) if (at >= entry.resetMs) clients.delete(key);
  }
  function admit(clientKey) {
    const at = now();
    windowFor(global, at);
    let entry = clients.get(clientKey);
    if (!entry) {
      if (clients.size >= maxClients) prune(at);
      if (clients.size < maxClients) {
        entry = { count: 0, resetMs: at + windowMs };
        clients.set(clientKey, entry);
      }
    } else windowFor(entry, at);
    if (entry && entry.count >= maxAttempts) return { allowed: false, retryAfterSeconds: retryAfter(entry, at) };
    if (global.count >= globalMaxAttempts) return { allowed: false, retryAfterSeconds: retryAfter(global, at) };
    global.count++;
    if (entry) entry.count++;
    return { allowed: true };
  }
  function succeeded(clientKey) {
    clients.delete(clientKey);
    if (global.count > 0) global.count--;
  }
  function clear() {
    clients.clear();
    global = { count: 0, resetMs: 0 };
  }
  return { admit, succeeded, clear, trackedClients: () => clients.size };
}

function createV2BrowserSessions({ config, now = Date.now }) {
  const secure = !config.v2SessionInsecureLocalhostDev;
  // __Host- requires Secure, Path=/ and no Domain: the cookie cannot be set or
  // shadowed by a subdomain. The insecure localhost name has no prefix because
  // browsers refuse __Host- cookies without Secure.
  const cookieName = secure ? '__Host-rcsa_v2_sid' : 'rcsa_v2_sid';
  const attributes = ['Path=/', 'HttpOnly', 'SameSite=Strict', ...(secure ? ['Secure'] : [])];
  const store = createV2SessionStore({
    ttlMs: config.v2SessionTtlMs,
    idleMs: config.v2SessionIdleMs,
    maxSessions: config.v2SessionMax,
    now
  });
  const limiter = createLoginRateLimiter({
    maxAttempts: config.v2LoginMaxAttempts,
    globalMaxAttempts: config.v2LoginGlobalMaxAttempts,
    windowMs: config.v2LoginWindowMs,
    maxClients: config.v2LoginTrackedClients,
    now
  });
  const verifySecret = createSecretVerifier(config.v2BrowserLoginSecret);
  const origins = new Set(config.v2BrowserOrigins);
  // Host header values (host:port) of the allowed origins. Used only by the
  // localhost auto-session, as a DNS-rebinding guard.
  const hosts = new Set(config.v2BrowserOrigins.map(origin => new URL(origin).host));

  // All values of our cookie name in the Cookie header (duplicates are an
  // ambiguity the caller rejects). Other cookies are ignored.
  function readCookies(request) {
    const values = [];
    const header = request.headers.cookie;
    if (!header) return values;
    for (const part of String(header).split(';')) {
      const index = part.indexOf('=');
      if (index < 0) continue;
      if (part.slice(0, index).trim() === cookieName) values.push(part.slice(index + 1).trim());
    }
    return values;
  }
  function setCookie(id) {
    return `${cookieName}=${id}; ${attributes.join('; ')}; Max-Age=${Math.floor(config.v2SessionTtlMs / 1000)}`;
  }
  function clearCookie() {
    return `${cookieName}=; ${attributes.join('; ')}; Max-Age=0`;
  }
  return {
    cookieName,
    readCookies,
    setCookie,
    clearCookie,
    originAllowed: origin => typeof origin === 'string' && origins.has(origin),
    hostAllowed: host => typeof host === 'string' && hosts.has(host.toLowerCase()),
    // POST /api/v2/auth/auto-session exists only when this is true (config.cjs
    // allows it only for a loopback, non-production, localhost-origin gateway).
    autoLocalhost: config.v2BrowserAutoLocalhost === true,
    verifySecret,
    csrfValid: (session, supplied) => safeEqual(supplied, session.csrfToken),
    sessions: store,
    limiter,
    now,
    close() {
      store.close();
      limiter.clear();
    }
  };
}

module.exports = {
  createV2BrowserSessions, createV2SessionStore, createLoginRateLimiter, createSecretVerifier, SESSION_ID_PATTERN
};
