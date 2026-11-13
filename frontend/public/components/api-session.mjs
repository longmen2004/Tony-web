// Settings → General → "API V2 session" panel (Phase 3 step 3).
// Renders the non-secret view of the session controller (session-controller.mjs
// in the V2 folder), passed in as state.apiSession. Buttons and the form are
// handled in app.js:
//   data-op="api-session-enable"   open the controls (then look for a session)
//   data-op="api-session-disable"  sign out and close the controls
//   data-op="api-session-check"    read the session status again
//   data-op="api-session-logout"   sign out
//   form#api-session-form          sign in with the login secret
// The password field is never pre-filled and its value never enters state.
// All text is fixed phrases plus escaped, sanitized timestamps.
import { esc } from '../ui-core.mjs';
import { panelHead } from '../shared/view-helpers.mjs';

const PHASE_TEXT = {
  checking: 'Checking for a browser session...',
  signed_out: 'Not signed in. The robot list and Stop use V1.',
  signing_in: 'Signing in...',
  signed_in: 'Signed in. The robot list and the global Stop (hold) use API V2.',
  signing_out: 'Signing out...',
  ended: 'The browser session has ended. Using V1. Sign in again to use API V2.'
};
const REASON_TEXT = {
  login_failed: 'Login failed.',
  too_many_requests: 'Too many login attempts. Wait a few minutes and try again.',
  origin_refused: 'The gateway refused this page origin.',
  sessions_unavailable: 'Browser sessions are not enabled on this gateway.',
  invalid_request: 'Enter the API V2 login secret.',
  network_error: 'The gateway could not be reached.',
  timeout: 'The gateway did not answer in time.',
  logout_unconfirmed: 'Sign-out could not be confirmed. The page uses V1; the gateway session ends when it expires.',
  session_ended: 'The gateway refused the session (logged out, expired or revoked).',
  auto_session_failed: 'Automatic localhost sign-in did not work. The page uses V1; you can sign in with the login secret.'
};

const time = value => {
  if (typeof value !== 'string') return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toLocaleString();
};

export function apiSessionText(view) {
  if (!view || !view.enabled) return { status: 'API V2 session controls are off. The page uses V1 only.', reason: null };
  const reason = view.reason ? REASON_TEXT[view.reason] || `The request did not complete (${view.reason}).` : null;
  return { status: PHASE_TEXT[view.phase] || 'Unknown session state.', reason };
}

export function apiSessionPanel(state) {
  const view = state.apiSession;
  const { status, reason } = apiSessionText(view);
  const head = panelHead('API V2 session', 'Optional. Off by default; V1 keeps working without it.');
  if (!view?.enabled) {
    return `<section class="panel" id="settings-api-session">${head}
        <p class="inline-note">${esc(status)} Opening the controls checks the gateway for an existing browser session.</p>
        <button class="button" data-op="api-session-enable">Open API V2 session controls</button>
        </section>`;
  }
  const busy = view.busy ? 'disabled' : '';
  const signedIn = view.phase === 'signed_in';
  const expiry = signedIn ? [
    time(view.idleExpiresAt) && `Idle timeout: ${time(view.idleExpiresAt)}`,
    time(view.expiresAt) && `Ends at: ${time(view.expiresAt)}`
  ].filter(Boolean) : [];
  const form = signedIn ? '' : `<form id="api-session-form" autocomplete="off">
        <label class="field">Login secret<input id="api-session-password" type="password" autocomplete="current-password" maxlength="1024" required ${busy}></label>
        <button class="button" type="submit" ${busy}>Sign in</button>
        <span class="form-note">The secret is sent once to this gateway and never saved in the browser.</span>
        </form>`;
  return `<section class="panel" id="settings-api-session">${head}
        <div class="health-row" role="status" aria-live="polite"><span>${esc(status)}</span></div>
        ${reason ? `<p class="inline-note" data-tone="warning">${esc(reason)}</p>` : ''}
        ${expiry.length ? `<p class="inline-note">${expiry.map(esc).join(' · ')}</p>` : ''}
        ${form}
        <div class="button-row">
        ${signedIn || view.phase === 'ended' ? `<button class="button" data-op="api-session-logout" ${busy}>Sign out</button>` : ''}
        <button class="button" data-op="api-session-check" ${busy}>Check session</button>
        <button class="button" data-op="api-session-disable" ${busy}>Close controls</button>
        </div>
        </section>`;
}
