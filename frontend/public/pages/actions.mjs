import { connectionNotice } from '../shared/connection-notice.mjs';
// Actions page layout.
// state contains the current robot readings and UI selections from app.js.
// These functions return HTML only. Button data-op values and drag-and-drop are handled in app.js.
// Two tabs: Library (/actions) and Pose Designer (/actions/pose-designer).
import { icon, esc, actionPresets, actionsTabs, hasCommand } from '../ui-core.mjs';
import { ready, disabled } from '../shared/view-helpers.mjs';
import { autoStandUpTogglePanel } from '../components/recovery-panel.mjs';
import { poseDesignerPanel } from '../components/pose-designer.mjs';
import { sequencePanel } from '../components/sequence-panel.mjs';
import { isAction } from '../controls/sequence.mjs';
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

function trashDropzone(filterName) {
  return `<section class="actions-trash" data-trash-dropzone aria-label="Drag ${esc(filterName)} card here to delete">
    <svg class="trash-svg" viewBox="0 0 64 72" aria-hidden="true">
      <g class="trash-lid">
        <rect class="trash-fill" x="22" y="4" width="20" height="7" rx="3"/>
        <rect class="trash-fill" x="10" y="10" width="44" height="8" rx="3"/>
      </g>
      <g class="trash-body">
        <path class="trash-fill" d="M13 22h38l-4 42a5 5 0 0 1-5 4H22a5 5 0 0 1-5-4L13 22Z"/>
        <line class="trash-slot" x1="24" y1="31" x2="25" y2="57"/>
        <line class="trash-slot" x1="32" y1="31" x2="32" y2="57"/>
        <line class="trash-slot" x1="40" y1="31" x2="39" y2="57"/>
      </g>
    </svg>
    <span class="trash-label">Drag ${esc(filterName)} card here to delete</span>
  </section>`;
}

function library(state, tabs) {
  const records = libraryRecords(state);
  const filters = ['All', 'Movement', 'Gesture', 'Posture', 'Dance', 'Pose', 'Custom'];
  const activeFilter = filters.includes(state.actionFilter) ? state.actionFilter : 'All';
  const cardType = r => r.type || (r.kind === 'pose' ? 'Pose' : 'Custom');
  const q = state.actionSearch.toLowerCase(), matches = records.filter(r => (activeFilter === 'All' || cardType(r) === activeFilter) && `${r.name} ${r.action || ''}`.toLowerCase().includes(q));
  const poseCount = records.filter(r => cardType(r) === 'Pose').length;
  const customCount = records.filter(r => cardType(r) === 'Custom').length;
  const showTrash = activeFilter === 'Pose' || activeFilter === 'Custom';
  const countBadge = f => (f === 'Pose' && poseCount ? ` (${poseCount})` : f === 'Custom' && customCount ? ` (${customCount})` : '');
  return `${connectionNotice(state)}${tabs}<div class="two-col">
    <section>
      <div class="library-hero">
        <div><span class="eyebrow">Movement library</span><h2>Run a move with one click</h2><p>Built-in gestures and dances, plus Pose Designer poses and custom actions saved on the robot. Drag any action card into Sequence.</p></div>
        <div class="library-hero-actions">
          <a class="button primary" href="/actions/pose-designer" data-nav="actions" data-actions-tab="pose-designer">${icon('plus')} New pose action</a>
        </div>
      </div>
      <div class="library-toolbar">
        <div class="filter-tabs" role="group" aria-label="Filter actions">${filters.map(f => `<button data-filter="${f}" class="${activeFilter === f ? 'active' : ''}" aria-pressed="${activeFilter === f}">${f}${countBadge(f)}</button>`).join('')}</div>
        <div class="library-toolbar-right">
          <button class="button small" type="button" data-op="library-zero-point" ${disabled(state, 'RunActionFrom')} title="Move robot to the initial standing pose (stand_slow)">Set zero point</button>
          <label class="search-field">${icon('target')}<input id="action-search" value="${esc(state.actionSearch)}" placeholder="Search actions" aria-label="Find an action"></label>
        </div>
      </div>
      ${(activeFilter === 'Custom' || activeFilter === 'Pose') && state.poseDesigner?.actionsError ? `<p class="status-message error">${esc(state.poseDesigner.actionsError)}</p>` : ''}
      <div class="action-grid">${matches.map((r, index) => {
        const isUserAction = r.kind === 'user-action';
        const seqDraggable = isAction(r);
        const deletable = isUserAction || cardType(r) === 'Pose' || cardType(r) === 'Custom';
        const draggable = seqDraggable || deletable;
        const runMethod = r.kind === 'pose' ? 'SetBusServoPulse' : isUserAction ? 'PlayUserAction' : 'RunActionFrom';
        const footerLabel = r.kind === 'pose' ? `${r.duration} MS` : isUserAction ? (r.type === 'Pose' ? 'POSE (1 FRAME)' : 'USER ACTION') : 'SAVED ACTION';
        const dragTitle = seqDraggable && deletable ? 'Drag to Sequence or Trash' : seqDraggable ? 'Drag to Sequence' : 'Drag to Trash to delete';
        return `<article class="action-card${isUserAction ? ' user-action-card' : ''}${draggable ? ' seq-draggable' : ''}"${draggable ? ' draggable="true"' : ''}${seqDraggable ? ` data-seq-drag-id="${esc(r.id)}"` : ''}${deletable ? ` data-trash-drag-id="${esc(r.id)}"` : ''}${draggable ? ` title="${dragTitle}"` : ''}>
        <div class="action-art art-${index % 4}">
          <span class="action-art-icon">${icon(r.icon || (r.kind === 'pose' ? 'servo' : 'play'))}</span>
          <span class="action-index mono">${String(index + 1).padStart(2, '0')}</span>
          <span class="action-kind">${esc(cardType(r))}</span>
        </div>
        <div class="action-card-body">
          <h3>${esc(r.name)}</h3>
          <p>${esc(r.description || (r.kind === 'pose' ? `${r.targets.length} saved joint positions.` : `${r.library} / ${r.action}`))}</p>
          <div>
            <span class="mono">${footerLabel}</span>
            ${isUserAction ? `<button class="button small card-edit" type="button" data-op="pose-edit-from-library" data-name="${esc(r.action)}" aria-label="Edit ${esc(r.name)} in Pose Designer" title="Open in Pose Designer">Edit</button>` : ''}
            <button class="round-button" data-op="run-record" data-id="${esc(r.id)}" ${disabled(state, runMethod)} aria-label="Run ${esc(r.name)}" title="${isUserAction ? 'Play once on robot' : 'Run'}">${icon('play')}</button>
          </div>
        </div>
      </article>`;
      }).join('') || `<div class="empty-state"><span class="empty-symbol">${icon('play')}</span><h3>No moves here yet.</h3><p>${activeFilter === 'Pose' ? 'Save a 1-frame pose in Pose Designer and it will appear here.' : activeFilter === 'Custom' ? 'Create a multi-frame action in Pose Designer and save it to the robot.' : 'Try another filter or create a new pose action.'}</p></div>`}</div>
    </section>
    <aside class="side-stack actions-sidebar">
      ${autoStandUpTogglePanel(state)}
      ${sequencePanel(state, records)}
      ${showTrash ? trashDropzone(activeFilter) : ''}
    </aside>
  </div>`;
}
