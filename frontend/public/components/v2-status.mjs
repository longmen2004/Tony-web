// Sidebar status line for the V2 bridge (status() of bridge.mjs in the V2 folder).
// Returns plain text only; app.js assigns it with textContent. The text is built
// from fixed phrases and sanitized codes, so it can never contain a credential.
const FALLBACK = {
  credential_unavailable: 'API V2 unavailable: this browser has no secure V2 credential.',
  unauthorized: 'API V2 refused the credential.',
  client_unavailable: 'API V2 client could not start in this browser.'
};
const STOP = {
  sending: 'V2 Stop (hold): sending...',
  accepted: 'V2 Stop (hold): accepted, waiting for the gateway...',
  running: 'V2 Stop (hold): running...',
  succeeded: 'V2 Stop (hold): succeeded.',
  failed: 'V2 Stop (hold): failed. Press Stop again.',
  rejected: 'V2 Stop (hold): rejected. Press Stop again.',
  cancelled: 'V2 Stop (hold): cancelled. Press Stop again.',
  outcome_unknown: 'V2 Stop (hold): outcome unknown. Check the robot; it was not sent again.'
};

export function apiStatusView(status) {
  if (!status?.visible) return { hidden: true, text: '', tone: '' };
  const parts = [];
  let tone = '';
  if (status.mode !== 'v2') {
    const text = status.auth === 'session' && status.reason === 'unauthorized'
      ? 'API V2 browser session is missing or has ended.'
      : FALLBACK[status.reason] || 'API V2 unavailable.';
    parts.push(text, 'Using V1 for the robot list and Stop.');
    tone = 'warning';
  } else {
    parts.push('API V2: robot list and Stop (hold).', status.realtime ? 'Live events over the browser session.' : 'No live events; status is polled.');
    if (status.reads?.fallback) { parts.push(`Last robot list read used V1 (${status.reads.fallback}).`); tone = 'warning'; }
    if (status.connection === 'error') { parts.push('V2 state poll failing.'); tone = 'warning'; }
  }
  if (status.stop && STOP[status.stop.phase]) {
    parts.push(STOP[status.stop.phase]);
    if (['failed', 'rejected', 'cancelled', 'outcome_unknown'].includes(status.stop.phase)) tone = 'error';
  }
  return { hidden: false, text: parts.join(' '), tone };
}
