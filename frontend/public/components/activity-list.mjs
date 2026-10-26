// Reusable list of recent commands.
// state contains the current robot readings and UI selections from app.js.
// These functions return HTML only. Button data-op values are handled in app.js.

import { esc } from '../ui-core.mjs';

export function activityList(state) { return state.logs.slice(0, 6).map(l => `<div class="activity-item">
        <span class="activity-dot ${l.error ? 'error' : ''}">
        </span>
        <div>
        <strong>${esc(l.label)}</strong>
        <small>${esc(l.time)} · ${esc(l.detail)}</small>
        </div>
        </div>`).join('') || '<div class="quiet-empty">Your next move will show up here.</div>'; }
