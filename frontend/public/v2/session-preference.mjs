// Non-secret preference for the API V2 session controls (Phase 3 step 3).
//
// Stores exactly one boolean: "the user opened the API V2 session controls in
// this browser". It lets the page look for an existing session on the next
// load without probing the gateway for every visitor. It is the only V2 value
// written to browser storage and it never holds a password, CSRF token,
// session ID, cookie or bearer secret. The stored value is the fixed string '1'.
export const SESSION_PREFERENCE_KEY = 'rcsa.apiSessionControls';

// storage: a Storage-like object; undefined means the page's localStorage, read
// lazily because some browsers throw when storage is blocked.
export function createSessionPreference(storage) {
  const store = () => storage !== undefined ? storage : globalThis.localStorage;
  return Object.freeze({
    get() {
      try { return store()?.getItem(SESSION_PREFERENCE_KEY) === '1'; } catch { return false; }
    },
    set(enabled) {
      try {
        if (enabled === true) store()?.setItem(SESSION_PREFERENCE_KEY, '1');
        else store()?.removeItem(SESSION_PREFERENCE_KEY);
      } catch { /* storage unavailable: the preference lasts for this page only */ }
    }
  });
}
