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

export function actions(state) {
  const current = actionsTabs.some(t => t.id === state.actionsTab) ? state.actionsTab : 'library';
  const tabs = `<nav class="settings-tabs" aria-label="Actions sections">${actionsTabs.map(tab =>
    `<a href="${tab.path}" data-nav="actions" data-actions-tab="${tab.id}" class="${tab.id === current ? 'selected' : ''}" ${tab.id === current ? 'aria-current="page"' : ''}>${esc(tab.label)}</a>`).join('')}</nav>`;
  return current === 'pose-designer' ? `${connectionNotice(state)}${tabs}${poseDesignerPanel(state)}` : library(state, tabs);
}

function library(state, tabs) {
  const records = [...actionPresets.map(r => ({ ...r, kind: 'action' })), ...state.records];
  const q = state.actionSearch.toLowerCase(), matches = records.filter(r => (state.actionFilter === 'All' || (r.type || (r.kind === 'pose' ? 'Pose' : 'Custom')) === state.actionFilter) && `${r.name} ${r.action || ''}`.toLowerCase().includes(q));
  return `${connectionNotice(state)}${tabs}<div class="actions-layout">
        <section>
        <div class="library-banner">
        <div>
        <span class="eyebrow">YOUR MOVEMENT LIBRARY</span>
        <h2>Every move<br>starts here<span>.</span>
        </h2>
        <p>Familiar gestures. New possibilities.<br>Give your robot a little personality.</p>
        <button class="button dark" data-op="add-action">${icon('plus')} Add action shortcut</button>
        </div>
        <div class="dance-art" aria-hidden="true">
        <img src="/robot-studio.svg" alt="">
        <div class="music-line line-a">
        </div>
        <div class="music-line line-b">
        </div>
        <span class="music-note">♪</span>
        <span class="music-note second-note">♫</span>
        </div>
        <span class="banner-index mono">01 / PERSONAL LIBRARY</span>
        </div>
        <div class="library-toolbar">
        <div class="filter-tabs">${['All', 'Movement', 'Gesture', 'Posture', 'Dance', 'Pose', 'Custom'].map(f => `<button data-filter="${f}" class="${state.actionFilter === f ? 'active' : ''}" aria-pressed="${state.actionFilter === f}">${f}</button>`).join('')}</div>
        <label class="search-field">${icon('target')}<input id="action-search" value="${esc(state.actionSearch)}" placeholder="Find a move…" aria-label="Find an action">
        </label>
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
        <span class="mono muted">${r.kind === 'pose' ? `${r.duration} MS` : 'SAVED ACTION'}</span>
        <button class="round-button" data-op="run-record" data-id="${esc(r.id)}" ${disabled(state, r.kind === 'pose' ? 'SetBusServoPulse' : 'RunActionFrom')} aria-label="Run ${esc(r.name)}">${icon('play')}</button>
        </div>
        </div>
        </article>`).join('') || '<div class="empty-state"><h3>No moves here yet.</h3><p>Try another filter or save your first pose.</p></div>'}</div>
        </section>
        <aside class="library-right">
        <section class="panel">${panelHead('Playback', 'One action at a time.')}<label class="field">Repetitions<input id="action-repeats" type="number" min="1" max="20" value="${state.repeats}">
        </label>
        <p class="inline-note">Built-in shortcuts use action files already installed on the robot. Add a shortcut for your own action library.</p>
        <div class="last-action">
        <span class="eyebrow">LAST REQUESTED</span>
        <strong id="last-action-label">${esc(state.lastAction || 'Nothing just yet')}</strong>
        <span>Acceptance is not completion feedback.</span>
        </div>
        <button class="button full" data-op="stop" ${!ready(state) ? 'disabled' : ''}>${icon('pause')} Stop playback</button>
        </section>
        ${recoveryPanel(state)}
        <section class="panel activity-panel">${panelHead('Activity', 'This browser session')}<div id="activity-list">${activityList(state)}</div>
        </section>
        <section class="coming-next">
        <span class="eyebrow">UP NEXT / RCSA ROADMAP</span>
        <h3>Better together.</h3>
        <p>Swarm choreography is the next chapter. Today, make one robot your own.</p>
        <span class="tag neutral">MULTI-ROBOT · PLANNED</span>
        </section>
        </aside>
        </div>`;
}
