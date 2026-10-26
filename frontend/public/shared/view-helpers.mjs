// Small display helpers shared by the page modules. No network requests here.
import { icon, esc, hasCommand } from '../ui-core.mjs';

// A demo is always usable. A real robot needs an online connection and a profile.
export function ready(state) {
  return state.demo || (state.robot?.status === 'online' && state.hardware);
}

// Return an HTML disabled attribute when a command is unavailable.
export function disabled(state, method) {
  if (!ready(state) || state.busy || !hasCommand(state.catalog, method, state.hardware)) {
    return 'disabled';
  }
  return '';
}

export function count(state) {
  return state.hardware?.servo_count || 0;
}

export function label(state) {
  if (state.demo) return 'SIMULATED DATA';
  return ready(state) ? 'LIVE TELEMETRY' : 'AWAITING CONNECTION';
}

export function tag(text, tone = '') {
  return `<span class="tag ${tone}">${esc(text)}</span>`;
}

export function panelHead(title, subtitle = '', extra = '') {
  return `<div class="panel-heading"><div><h2>${title}</h2>${subtitle ? `<p>${subtitle}</p>` : ''}</div>${extra}</div>`;
}

export function metric(name, value, unit, note, glyph = 'activity') {
  return `<div class="metric"><span class="metric-label">${icon(glyph)}${name}</span><div class="metric-value">${esc(value)}<small>${esc(unit)}</small></div><span class="metric-note">${esc(note)}</span></div>`;
}
