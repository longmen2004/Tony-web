// Control page panels for "Action duration (seconds)" (HTML only; clicks in app.js).
//   walkingSpeedPanel    Manual PC AND Gamepad tabs: one shared per-action duration setting
import { esc, hasCommand } from '../ui-core.mjs';
import { ready } from '../shared/view-helpers.mjs';
import { APPLIED_LABELS, joystickRows, shownMin, shownMax, seconds, keyboardTiming, keyboardSupported } from '../controls/action-timing.mjs';

// Keyboard column: what held W/A/S/D (and the movement buttons) will use for this action.
// The keyboard uses the SAVED value (not a draft), from the next key press on.
function keyboardCell(state, row) {
  if (!keyboardSupported(state)) return '<span role="cell" class="applied-unknown">—<small>this gateway cannot set keyboard timing</small></span>';
  const key = keyboardTiming({ duration_seconds: row.saved, original_seconds: row.original });
  if (!key) return '<span role="cell" class="applied-unknown">—<small>no saved value</small></span>';
  return key.limited
    ? `<span role="cell" class="applied-pending keyboard-limit">${seconds(key.keyboardSeconds)} · ×${key.factor.toFixed(2)}<small>keyboard ${key.factor >= 3 ? 'maximum' : 'minimum'} (saved ${seconds(key.seconds)})</small></span>`
    : `<span role="cell" class="applied-applied">${seconds(key.keyboardSeconds)} · ×${key.factor.toFixed(2)}<small>from the next key press</small></span>`;
}

// "Walking speed": ONE set of per-action durations, shown on both the Manual PC and
// Gamepad tabs. Saving stores it for the gamepad (SetJoystickActionDuration) and, once
// the robot supports it, for the keyboard too (see saveActionDuration in app.js).
export function walkingSpeedPanel(state) {
  const supported = state.demo || (hasCommand(state.catalog, 'GetJoystickMovementTiming', state.hardware) && hasCommand(state.catalog, 'SetJoystickActionDuration', state.hardware));
  const keyboard = keyboardSupported(state);
  const view = state.joystickTiming || {};
  const timing = view.data;
  const rows = joystickRows(timing);
  const drafts = view.drafts || {};
  const off = !ready(state) || !supported || view.saving;
  const runtime = timing?.runtime;
  const summary = !timing ? '' : !runtime
    ? '<p class="timing-runtime unknown"><strong>No fresh report from the joystick program</strong> (<code>runtime: null</code> — the service may be stopped). Saved values are shown; applied gamepad values are unknown.</p>'
    : `<p class="timing-runtime">Joystick program reporting${runtime.connected ? ' · controller connected' : ' · no controller'}${runtime.active ? ` · moving (${esc(runtime.phase || '')})` : ' · idle'}. Saved revision <code>${esc(String(timing.revision).slice(0, 8))}</code>, applied revision <code>${esc(runtime.applied_revision ? String(runtime.applied_revision).slice(0, 8) : '—')}</code>${runtime.applied_revision && runtime.applied_revision !== timing.revision ? ' — <strong>different: new settings apply after release, standing and a new movement</strong>' : ''}.</p>`;
  // Redesign 2026-11: one row per action = name · slider + exact value + Save · gamepad · keyboard.
  // The slider (data-action-duration-range) only mirrors the number box; the box is what is saved.
  return `<section class="speed-panel" id="walking-speed-panel" aria-labelledby="walking-speed-title">
    <div class="speed-head">
      <div><h3 id="walking-speed-title">Walking speed <span class="tag neutral">${keyboard ? 'Keyboard + gamepad' : 'Gamepad'}</span></h3>
        <p>Action duration (seconds) for each movement. <strong>Longer is slower.</strong></p></div>
      <button class="button small" type="button" data-op="action-timing-load" ${!ready(state) || !supported ? 'disabled' : ''}>Refresh from robot</button>
    </div>
    ${!supported ? '<p class="mode-hint">This gateway does not provide the walking speed requests.</p>' : ''}
    ${view.error ? `<p class="mode-hint timing-error" role="alert">${esc(view.error)}</p>` : ''}
    ${supported && !timing && !view.error ? '<p class="mode-hint">Reading saved durations…</p>' : ''}
    ${summary}
    ${rows.length ? `<div class="speed-table" role="table" aria-label="Walking action durations">
      <div class="speed-row head" role="row"><span role="columnheader">Action</span><span role="columnheader">Action duration (seconds)</span><span role="columnheader">Gamepad applied</span><span role="columnheader">Keyboard</span></div>
      ${rows.map(row => {
        const draft = drafts[row.action];
        const value = draft !== undefined ? draft : row.saved;
        const min = shownMin(row.min), max = shownMax(row.max);
        const changed = draft !== undefined && Number.isFinite(draft) && draft !== row.saved;
        return `<div class="speed-row${changed ? ' changed' : ''}" role="row">
          <span role="cell" class="speed-name"><strong>${esc(row.label)}</strong><small>${esc(row.action)} · allowed ${min}–${max} s · original ${seconds(row.original)}</small></span>
          <span role="cell" class="speed-edit">
            <input class="speed-range" type="range" data-action-duration-range="${esc(row.action)}" min="${min}" max="${max}" step="0.05" value="${Number.isFinite(value) ? value : ''}" aria-label="${esc(row.label)} duration slider" ${off ? 'disabled' : ''}>
            <span class="speed-value"><input type="number" data-action-duration="${esc(row.action)}" aria-label="${esc(row.label)} action duration in seconds" min="${min}" max="${max}" step="0.05" inputmode="decimal" value="${Number.isFinite(value) ? value : ''}" ${off ? 'disabled' : ''}><span aria-hidden="true">s</span></span>
            <button class="button small${changed ? ' primary' : ''}" type="button" data-op="action-duration-save" data-action="${esc(row.action)}" ${off ? 'disabled' : ''}>Save</button>
            <small class="speed-saved">saved ${seconds(row.saved)}</small>
          </span>
          <span role="cell" class="applied-${esc(row.status)}">${row.applied === null ? '—' : seconds(row.applied)}<small>${esc(APPLIED_LABELS[row.status])}</small></span>
          ${keyboardCell(state, row)}
        </div>`;
      }).join('')}</div>` : ''}
    <details class="speed-help">
      <summary>How walking speed works</summary>
      <p class="mode-hint">One setting for keyboard (W/A/S/D and the movement buttons) and gamepad walking. Each value is how long <strong>one</strong> movement action takes. <strong>Longer is slower.</strong> A held movement keeps the timing it started with; a new value applies after release, standing, and a new movement. Changing it does not start the robot.</p>
      ${keyboard ? '<p class="mode-hint timing-keyboard-note"><strong>Keyboard:</strong> before each new key press the robot\u2019s keyboard timing factor is set to <em>duration ÷ original</em> (×2.00 = twice as slow). Pressing or releasing Shift while a key is held keeps the factor the press started with. The keyboard factor goes up to ×3.00, so keyboard forward is at most 1.5 s.</p>' : '<p class="mode-hint timing-keyboard-note"><strong>Keyboard:</strong> this gateway cannot set the robot\u2019s keyboard timing, so W/A/S/D cannot start.</p>'}
    </details>
  </section>`;
}
