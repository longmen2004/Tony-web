import { connectionNotice } from '../shared/connection-notice.mjs';
// Actions page layout.
// state contains the current robot readings and UI selections from app.js.
// These functions return HTML only. Button data-op values are handled in app.js.
// Two tabs: Library (/actions) and Pose Designer (/actions/pose-designer).
import { icon, esc, actionPresets, actionsTabs, hasCommand } from '../ui-core.mjs';
import { ready, disabled, panelHead } from '../shared/view-helpers.mjs';
import { activityList } from '../components/activity-list.mjs';
import { recoveryPanel } from '../components/recovery-panel.mjs';
import { poseDesignerPanel } from '../components/pose-designer.mjs';
import { sequencePanel } from '../components/sequence-panel.mjs';
import { isAction, MAX_STEPS } from '../controls/sequence.mjs';
import { userActionRecords } from '../controls/pose-designer.mjs';

export function libraryRecords(state) {
  return [
    ...actionPresets.map(r => ({ ...r, kind: 'action' })),
    ...userActionRecords(state.poseDesigner?.actions),
    ...(state.records || [])
  ];
}

export function actions(state) {
  const current = actionsTabs.some(t => t.id === state.actionsTab) ? state.actionsTab : 'library';
  const tabs = `<nav class="settings-tabs" aria-label="Actions sections">${actionsTabs.map(tab =>
    `<a href="${tab.path}" data-nav="actions" data-actions-tab="${tab.id}" class="${tab.id === current ? 'selected' : ''}" ${tab.id === current ? 'aria-current="page"' : ''}>${esc(tab.label)}</a>`).join('')}</nav>`;
  return current === 'pose-designer' ? `${connectionNotice(state)}${tabs}${poseDesignerPanel(state)}` : library(state, tabs);
}

function library(state, tabs) {
  const records = libraryRecords(state);
  const q = state.actionSearch.toLowerCase(), matches = records.filter(r => (state.actionFilter === 'All' || (r.type || (r.kind === 'pose' ? 'Pose' : 'Custom')) === state.actionFilter) && `${r.name} ${r.action || ''}`.toLowerCase().includes(q));
  const userActions = state.poseDesigner?.actions;
  const canRefreshCustom = !state.demo && ready(state) && hasCommand(state.catalog, 'ListUserActions', state.hardware);
  const customCount = Array.isArray(userActions) ? userActions.length : 0;
  return `${connectionNotice(state)}${tabs}<div class="two-col">
    <section>
      <div class="library-hero">
        <div><span class="eyebrow">Movement library</span><h2>Run a move with one click</h2><p>Built-in gestures and dances, Pose Designer actions saved on the robot, plus browser shortcuts.</p></div>
        <div class="library-hero-actions">
          <a class="button primary" href="/actions/pose-designer" data-nav="actions" data-actions-tab="pose-designer">${icon('plus')} New pose action</a>
          <button class="button" data-op="add-action">${icon('plus')} Add action shortcut</button>
        </div>
      </div>
      <div class="library-toolbar">
        <div class="filter-tabs" role="group" aria-label="Filter actions">${['All', 'Movement', 'Gesture', 'Posture', 'Dance', 'Pose', 'Custom'].map(f => `<button data-filter="${f}" class="${state.actionFilter === f ? 'active' : ''}" aria-pressed="${state.actionFilter === f}">${f}${f === 'Custom' && customCount ? ` (${customCount})` : ''}</button>`).join('')}</div>
        <div class="library-toolbar-right">
          ${canRefreshCustom ? `<button class="button small" type="button" data-op="pose-library-refresh" ${state.poseDesigner?.actionsLoading ? 'disabled' : ''}>${state.poseDesigner?.actionsLoading ? 'Loading…' : 'Refresh custom'}</button>` : ''}
          <label class="search-field">${icon('target')}<input id="action-search" value="${esc(state.actionSearch)}" placeholder="Search actions" aria-label="Find an action"></label>
        </div>
      </div>
      ${state.actionFilter === 'Custom' && state.poseDesigner?.actionsError ? `<p class="status-message error">${esc(state.poseDesigner.actionsError)}</p>` : ''}
      <div class="action-grid">${matches.map((r, index) => {
        const isUserAction = r.kind === 'user-action';
        const runMethod = r.kind === 'pose' ? 'SetBusServoPulse' : isUserAction ? 'PlayUserAction' : 'RunActionFrom';
        const footerLabel = r.kind === 'pose' ? `${r.duration} MS` : isUserAction ? 'USER ACTION' : 'SAVED ACTION';
        return `<article class="action-card${isUserAction ? ' user-action-card' : ''}">
        <div class="action-art art-${index % 4}">
          <span class="action-art-icon">${icon(r.icon || (r.kind === 'pose' ? 'servo' : 'play'))}</span>
          <span class="action-index mono">${String(index + 1).padStart(2, '0')}</span>
          <span class="action-kind">${esc(r.type || (r.kind === 'pose' ? 'Pose' : 'Custom'))}</span>
        </div>
        <div class="action-card-body">
          <h3>${esc(r.name)}</h3>
          <p>${esc(r.description || (r.kind === 'pose' ? `${r.targets.length} saved joint positions.` : `${r.library} / ${r.action}`))}</p>
          <div>
            <span class="mono">${footerLabel}</span>
            ${isUserAction ? `<button class="button small card-edit" type="button" data-op="pose-edit-from-library" data-name="${esc(r.action)}" aria-label="Edit ${esc(r.name)} in Pose Designer" title="Open in Pose Designer">Edit</button>` : ''}
            ${isAction(r) ? `<button class="icon-button small seq-add" data-op="seq-add" data-id="${esc(r.id)}" aria-label="Add ${esc(r.name)} to the sequence" title="Add to sequence" ${(state.sequence || []).length >= MAX_STEPS ? 'disabled' : ''}>${icon('plus')}</button>` : ''}
            <button class="round-button" data-op="run-record" data-id="${esc(r.id)}" ${disabled(state, runMethod)} aria-label="Run ${esc(r.name)}" title="${isUserAction ? 'Play once on robot' : 'Run'}">${icon('play')}</button>
          </div>
        </div>
      </article>`;
      }).join('') || `<div class="empty-state"><span class="empty-symbol">${icon('play')}</span><h3>No moves here yet.</h3><p>${state.actionFilter === 'Custom' ? 'Create an action in Pose Designer and save it to the robot, or add a shortcut.' : 'Try another filter or save your first pose.'}</p></div>`}</div>
    </section>
    <aside class="side-stack">
      <section class="panel">${panelHead('Playback', 'One action at a time.', icon('play'))}
        <label class="field">Repetitions<input id="action-repeats" type="number" min="1" max="20" value="${state.repeats}"></label>
        <div class="last-action"><span class="eyebrow">Last requested</span><strong id="last-action-label">${esc(state.lastAction || 'Nothing just yet')}</strong><span>Acceptance is not completion feedback.</span></div>
        <button class="button danger full" data-op="stop" ${!ready(state) ? 'disabled' : ''}>${icon('stop')} Stop playback</button>
        <p class="inline-note">Built-in shortcuts use action files already installed on the robot. Pose Designer actions play once via PlayUserAction.</p>
      </section>
      ${sequencePanel(state, records)}
      ${recoveryPanel(state)}
      <section class="panel activity-panel">${panelHead('Activity', 'This browser session')}<div id="activity-list">${activityList(state)}</div></section>
    </aside>
  </div>`;
}
