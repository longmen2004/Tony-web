import { connectionNotice } from '../shared/connection-notice.mjs';
// Actions page layout.
// state contains the current robot readings and UI selections from app.js.
// These functions return HTML only. Button data-op values are handled in app.js.
// Two tabs: Library (/actions) and Pose Designer (/actions/pose-designer).
import { icon, esc, actionPresets, actionsTabs } from '../ui-core.mjs';
import { ready, disabled, panelHead } from '../shared/view-helpers.mjs';
import { activityList } from '../components/activity-list.mjs';
import { recoveryPanel } from '../components/recovery-panel.mjs';
import { poseDesignerPanel } from '../components/pose-designer.mjs';
import { sequencePanel } from '../components/sequence-panel.mjs';
import { isAction, MAX_STEPS } from '../controls/sequence.mjs';

export function actions(state) {
  const current = actionsTabs.some(t => t.id === state.actionsTab) ? state.actionsTab : 'library';
  const tabs = `<nav class="settings-tabs" aria-label="Actions sections">${actionsTabs.map(tab =>
    `<a href="${tab.path}" data-nav="actions" data-actions-tab="${tab.id}" class="${tab.id === current ? 'selected' : ''}" ${tab.id === current ? 'aria-current="page"' : ''}>${esc(tab.label)}</a>`).join('')}</nav>`;
  return current === 'pose-designer' ? `${connectionNotice(state)}${tabs}${poseDesignerPanel(state)}` : library(state, tabs);
}

function library(state, tabs) {
  const records = [...actionPresets.map(r => ({ ...r, kind: 'action' })), ...state.records];
  const q = state.actionSearch.toLowerCase(), matches = records.filter(r => (state.actionFilter === 'All' || (r.type || (r.kind === 'pose' ? 'Pose' : 'Custom')) === state.actionFilter) && `${r.name} ${r.action || ''}`.toLowerCase().includes(q));
  return `${connectionNotice(state)}${tabs}<div class="two-col">
    <section>
      <div class="library-hero">
        <div><span class="eyebrow">Movement library</span><h2>Run a move with one click</h2><p>Built-in gestures and dances, plus the poses and shortcuts you saved in this browser.</p></div>
        <button class="button primary" data-op="add-action">${icon('plus')} Add action shortcut</button>
      </div>
      <div class="library-toolbar">
        <div class="filter-tabs" role="group" aria-label="Filter actions">${['All', 'Movement', 'Gesture', 'Posture', 'Dance', 'Pose', 'Custom'].map(f => `<button data-filter="${f}" class="${state.actionFilter === f ? 'active' : ''}" aria-pressed="${state.actionFilter === f}">${f}</button>`).join('')}</div>
        <label class="search-field">${icon('target')}<input id="action-search" value="${esc(state.actionSearch)}" placeholder="Search actions" aria-label="Find an action"></label>
      </div>
      <div class="action-grid">${matches.map((r, index) => `<article class="action-card">
        <div class="action-art art-${index % 4}">
          <span class="action-art-icon">${icon(r.icon || (r.kind === 'pose' ? 'servo' : 'play'))}</span>
          <span class="action-index mono">${String(index + 1).padStart(2, '0')}</span>
          <span class="action-kind">${esc(r.type || (r.kind === 'pose' ? 'Pose' : 'Custom'))}</span>
        </div>
        <div class="action-card-body">
          <h3>${esc(r.name)}</h3>
          <p>${esc(r.description || (r.kind === 'pose' ? `${r.targets.length} saved joint positions.` : `${r.library} / ${r.action}`))}</p>
          <div>
            <span class="mono">${r.kind === 'pose' ? `${r.duration} MS` : 'SAVED ACTION'}</span>
            ${isAction(r) ? `<button class="icon-button small seq-add" data-op="seq-add" data-id="${esc(r.id)}" aria-label="Add ${esc(r.name)} to the sequence" title="Add to sequence" ${(state.sequence || []).length >= MAX_STEPS ? 'disabled' : ''}>${icon('plus')}</button>` : ''}
            <button class="round-button" data-op="run-record" data-id="${esc(r.id)}" ${disabled(state, r.kind === 'pose' ? 'SetBusServoPulse' : 'RunActionFrom')} aria-label="Run ${esc(r.name)}" title="Run">${icon('play')}</button>
          </div>
        </div>
      </article>`).join('') || `<div class="empty-state"><span class="empty-symbol">${icon('play')}</span><h3>No moves here yet.</h3><p>Try another filter or save your first pose.</p></div>`}</div>
    </section>
    <aside class="side-stack">
      <section class="panel">${panelHead('Playback', 'One action at a time.', icon('play'))}
        <label class="field">Repetitions<input id="action-repeats" type="number" min="1" max="20" value="${state.repeats}"></label>
        <div class="last-action"><span class="eyebrow">Last requested</span><strong id="last-action-label">${esc(state.lastAction || 'Nothing just yet')}</strong><span>Acceptance is not completion feedback.</span></div>
        <button class="button danger full" data-op="stop" ${!ready(state) ? 'disabled' : ''}>${icon('stop')} Stop playback</button>
        <p class="inline-note">Built-in shortcuts use action files already installed on the robot. Add a shortcut for your own action library.</p>
      </section>
      ${sequencePanel(state, records)}
      ${recoveryPanel(state)}
      <section class="panel activity-panel">${panelHead('Activity', 'This browser session')}<div id="activity-list">${activityList(state)}</div></section>
    </aside>
  </div>`;
}
