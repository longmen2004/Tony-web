// "Back on your feet": automatic stand-up status and manual stand-up recovery.
// Moved from the old Sensors page to the Actions page. The switch opens the same
// confirmation as the AUTO stand up switch on the Control page.
import { icon, esc } from '../ui-core.mjs';
import { disabled, panelHead } from '../shared/view-helpers.mjs';
import { recoveryModesText } from '../controls/recovery-monitor.mjs';

export function recoveryPanel(state) {
  return `<section class="panel recovery-panel">${panelHead('Back on your feet', 'Automatic stand-up recovery.', icon('shield'))}<div class="recovery-art">${icon('servo')}<span>↗</span>
        </div>
        <div class="toggle-row">
        <div>
        <strong>Auto stand-up</strong>
        <small>Recover when a fall is detected.</small>
        </div>
        <label class="switch">
        <input type="checkbox" id="auto-standup" ${state.recovery?.enabled ? 'checked' : ''} ${disabled(state, 'SetAutoStandUp')} aria-label="Enable automatic stand-up">
        <span>
        </span>
        </label>
        </div>
        <div class="health-row">
        <span>Monitor</span>
        <strong>${state.recovery ? state.recovery.enabled ? 'Enabled' : 'Off' : '—'}</strong>
        </div>
        <div class="health-row">
        <span>Covers</span>
        <strong>${state.recovery ? esc(recoveryModesText(state.recovery) || 'None') : '—'}</strong>
        </div>
        <div class="health-row">
        <span>Detected pose</span>
        <strong>${esc(state.recovery?.detected_pose || '—')}</strong>
        </div>
        <button class="button full" data-op="stand-up" ${disabled(state, 'StandUp')}>${icon('arrow')} Run stand-up recovery</button>
        </section>`;
}

// Compact Actions sidebar toggle: Auto stand-up switch only, placed above Sequence.
export function autoStandUpTogglePanel(state) {
  return `<section class="panel auto-standup-panel">
        <div class="toggle-row">
        <div>
        <strong>Auto stand-up</strong>
        <small>Recover when a fall is detected.</small>
        </div>
        <label class="switch">
        <input type="checkbox" id="auto-standup" ${state.recovery?.enabled ? 'checked' : ''} ${disabled(state, 'SetAutoStandUp')} aria-label="Enable automatic stand-up">
        <span>
        </span>
        </label>
        </div>
        </section>`;
}
