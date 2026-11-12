// V2 host configuration (Phase 2, step 4; Phase 3 step 2). The ONLY way to
// turn V2 on.
//
// Feature flag: 'v1' (default) or 'v2'. With 'v1' the page is exactly the V1
// page: no V2 request is sent and nothing V2-related is shown.
//
// Authentication: exactly one of two mutually exclusive modes.
// - auth: 'session' (the browser mode, Phase 3). The gateway's HttpOnly
//   session cookie authenticates same-origin requests; the page never sees a
//   bearer credential or the session ID. HTTP writes carry the session's CSRF
//   token, and the live event stream may use a same-origin WebSocket.
//   configureV2Host({ flag: 'v2', auth: 'session' })
// - auth: 'bearer' via credentialProvider (Phase 2). For tests and trusted
//   non-browser hosts (for example a kiosk shell that already holds the secret
//   in memory). The provider is a function returning the credential string (or
//   a promise of it) on every request; it is called only by the V2 HTTP client
//   and only for the Authorization header. It never opens a WebSocket.
//   configureV2Host({ flag: 'v2', credentialProvider })
// Passing a provider together with auth: 'session' is refused, so a request can
// never carry both a Bearer header and the session cookie.
//
// Deliberately NOT supported (contracts/phase2-frontend.md "Credential"):
// - no token input field, no query string, no hash, no runtime config file;
// - nothing is read from or written to localStorage, sessionStorage, cookies or
//   IndexedDB, and nothing is attached to window/globalThis;
// - the configuration object handed out never contains the credential itself,
//   only the provider function, and serializes without it.
export const V2_FLAGS = Object.freeze(['v1', 'v2']);
export const V2_FLAG_DEFAULT = 'v1';
export const V2_AUTH_MODES = Object.freeze(['bearer', 'session']);

export function createV2Host() {
  const listeners = new Set();
  let current = freeze(V2_FLAG_DEFAULT, null, null);

  function freeze(flag, auth, credentialProvider) {
    return Object.freeze({
      flag,
      auth,
      credentialProvider,
      get hasCredentialProvider() { return typeof credentialProvider === 'function'; },
      toJSON() { return { flag, auth, hasCredentialProvider: typeof credentialProvider === 'function' }; }
    });
  }
  function notify() {
    for (const listener of [...listeners]) {
      try { listener(current); } catch (error) { queueMicrotask(() => { throw error; }); }
    }
  }
  return Object.freeze({
    get: () => current,
    // Unknown flags fall back to V1, never to V2.
    configure({ flag = V2_FLAG_DEFAULT, credentialProvider = null, auth } = {}) {
      if (credentialProvider !== null && typeof credentialProvider !== 'function') {
        throw new TypeError('credentialProvider must be a function or null');
      }
      if (auth !== undefined && !V2_AUTH_MODES.includes(auth)) throw new TypeError("auth must be 'bearer' or 'session'");
      if (auth === 'session' && credentialProvider !== null) {
        throw new TypeError('Use either the browser session or a bearer credential provider, not both');
      }
      if (auth === 'bearer' && credentialProvider === null) throw new TypeError("auth 'bearer' needs a credentialProvider");
      const mode = auth || (credentialProvider ? 'bearer' : null);
      current = freeze(V2_FLAGS.includes(flag) ? flag : V2_FLAG_DEFAULT, mode, credentialProvider);
      notify();
    },
    // Instant fallback: back to plain V1 and forget the provider.
    reset() { current = freeze(V2_FLAG_DEFAULT, null, null); notify(); },
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); }
  });
}

// The page's single host instance (module scope, not a global variable).
export const v2Host = createV2Host();
export const configureV2Host = options => v2Host.configure(options);
export const resetV2Host = () => v2Host.reset();
