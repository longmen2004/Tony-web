import { connectionNotice } from '../shared/connection-notice.mjs';
// Actions page layout — Full-Width Custom Actions Library (5-column grid / list view).
// Clean educational Scratch-style UI (English, Light default + Dark mode, #10B981 emerald).
// Strict CSP: zero inline style="" attributes.
import { icon, esc, actionsTabs } from '../ui-core.mjs';
import { disabled } from '../shared/view-helpers.mjs';
import { poseDesignerPanel } from '../components/pose-designer.mjs';
import { userActionRecords } from '../controls/pose-designer.mjs';
import { emptyFolders, folderOfAction, folderPath, folderPathText, folderItemCount } from '../controls/custom-folders.mjs';

export function libraryRecords(state) {
  return userActionRecords(state.poseDesigner?.actions);
}

export function actions(state) {
  const current = actionsTabs.some(t => t.id === state.actionsTab) ? state.actionsTab : 'library';
  const tabs = `<nav class="settings-tabs" aria-label="Actions sections">${actionsTabs.map(tab =>
    `<a href="${tab.path}" data-nav="actions" data-actions-tab="${tab.id}" class="${tab.id === current ? 'selected' : ''}" ${tab.id === current ? 'aria-current="page"' : ''}>${esc(tab.label)}</a>`).join('')}</nav>`;
  return current === 'pose-designer' ? `${connectionNotice(state)}${tabs}${poseDesignerPanel(state)}` : library(state, tabs);
}

const ICONS = {
  search: `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>`,
  grid: `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></svg>`,
  list: `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/></svg>`,
  folderPlus: `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4.5l2 2H19a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z"/><path d="M12 11v6M9 14h6"/></svg>`,
  dots: `<svg class="icon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="6" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="18" cy="12" r="1.6"/></svg>`,
  folderLg: `<svg class="cx-card-svg cx-folder-outline" viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 14a3.5 3.5 0 0 1 3.5-3.5h8.2l3.5 3.5H36.5A3.5 3.5 0 0 1 40 17.5v16a3.5 3.5 0 0 1-3.5 3.5h-25A3.5 3.5 0 0 1 8 33.5v-19.5Z"/></svg>`,
  folderSm: `<svg class="cx-row-svg cx-folder-outline" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4.5l2 2H19a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z"/></svg>`,
  waveLg: `<svg class="cx-card-svg cx-wave-outline" viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 24h7l4-11 6 22 4-11h7"/></svg>`,
  waveSm: `<svg class="cx-row-svg cx-wave-outline" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12h4l2.5-6.5L13 18.5 15.5 12H21"/></svg>`
};

function formatModified(value) {
  if (!value) return '—';
  const s = String(value);
  return s.length >= 16 ? s.slice(0, 16).replace('T', ' ') : s;
}

function formatDuration(ms, loading = false) {
  if (Number.isSafeInteger(ms) && ms > 0) {
    return ms >= 1000 ? `${(ms / 1000).toFixed(1)} s (${ms.toLocaleString('en-US')} ms)` : `${ms} ms`;
  }
  return loading ? '…' : '—';
}

function folderMenu(f, isOpen) {
  const menuId = `folder:${f.id}`;
  return `<div class="cx-menu-wrap">
    <button type="button" class="cx-dots-btn" data-op="cx-menu-toggle" data-menu-id="${esc(menuId)}" aria-expanded="${isOpen}" aria-haspopup="menu" aria-label="Options for ${esc(f.name)}">${ICONS.dots}</button>
    ${isOpen ? `<div class="cx-card-menu" role="menu">
      <button type="button" role="menuitem" data-op="folder-rename" data-folder-id="${esc(f.id)}">Rename</button>
      <button type="button" role="menuitem" class="danger" data-op="folder-delete" data-folder-id="${esc(f.id)}">Delete</button>
    </div>` : ''}
  </div>`;
}

function actionMenu(r, isOpen) {
  const menuId = `action:${r.action}`;
  return `<div class="cx-menu-wrap">
    <button type="button" class="cx-dots-btn" data-op="cx-menu-toggle" data-menu-id="${esc(menuId)}" aria-expanded="${isOpen}" aria-haspopup="menu" aria-label="Options for ${esc(r.name)}">${ICONS.dots}</button>
    ${isOpen ? `<div class="cx-card-menu" role="menu">
      <button type="button" role="menuitem" data-op="pose-edit-from-library" data-name="${esc(r.action)}">Edit</button>
      <button type="button" role="menuitem" data-op="library-rename-action" data-name="${esc(r.action)}">Rename</button>
      <button type="button" role="menuitem" data-op="folder-move-action" data-name="${esc(r.action)}">Move to folder</button>
      <button type="button" role="menuitem" data-op="library-duplicate-action" data-name="${esc(r.action)}">Duplicate</button>
      <button type="button" role="menuitem" class="danger" data-op="library-delete-action" data-name="${esc(r.action)}">Delete</button>
    </div>` : ''}
  </div>`;
}

function library(state, tabs) {
  const records = libraryRecords(state);
  const folderData = state.customFolders || emptyFolders();
  const currentId = state.currentFolderId && (state.currentFolderId === 'root' || folderData.folders.some(f => f.id === state.currentFolderId))
    ? state.currentFolderId : 'root';
  const currentFolder = folderData.folders.find(f => f.id === currentId) || null;
  const viewMode = state.libraryView === 'list' ? 'list' : 'grid';
  const q = (state.actionSearch || '').trim().toLowerCase();
  const searching = q.length > 0;
  const allActionNames = records.map(r => r.action);
  const openMenu = state.openActionMenu || null;

  let visibleFolders = searching
    ? folderData.folders.filter(f => f.name.toLowerCase().includes(q))
    : folderData.folders.filter(f => f.parentId === currentId);
  visibleFolders = [...visibleFolders].sort((a, b) => a.name.localeCompare(b.name));

  let visibleActions = searching
    ? records.filter(r => `${r.name} ${r.action}`.toLowerCase().includes(q))
    : records.filter(r => folderOfAction(folderData, r.action) === currentId);
  visibleActions = [...visibleActions].sort((a, b) => a.name.localeCompare(b.name));

  const trail = folderPath(folderData, currentId).map((f, idx) => (idx === 0 ? { ...f, name: 'All Actions' } : f));
  const breadcrumbs = trail.map((f, idx) =>
    `${idx > 0 ? '<span class="cx-crumb-sep" aria-hidden="true">/</span>' : ''}<button type="button" class="cx-crumb${idx === trail.length - 1 ? ' current' : ''}" data-op="folder-open" data-folder-id="${esc(f.id)}" data-folder-drop-id="${esc(f.id)}">${esc(f.name)}</button>`
  ).join('');

  const playDisabled = disabled(state, 'PlayUserAction');

  const gridHtml = `<div class="cx-grid-5">
    ${!searching && currentFolder ? `<article class="cx-card cx-up-card" data-op="folder-open" data-folder-id="${esc(currentFolder.parentId)}" data-folder-drop-id="${esc(currentFolder.parentId)}" title="Back to parent folder">
      <span class="cx-up-arrow" aria-hidden="true">↑</span>
      <strong class="cx-card-name">.. (Back)</strong>
      <span class="cx-card-meta">Parent folder</span>
    </article>` : ''}
    ${visibleFolders.map(f => {
      const items = folderItemCount(folderData, f.id, allActionNames);
      const isOpen = openMenu === `folder:${f.id}`;
      const loc = searching ? ` · ${folderPathText(folderData, f.parentId)}` : '';
      return `<article class="cx-card cx-folder-card${isOpen ? ' menu-open' : ''}" data-op="folder-open" data-folder-id="${esc(f.id)}" data-folder-drop-id="${esc(f.id)}" title="Open folder · Drop actions here to move">
        ${folderMenu(f, isOpen)}
        <div class="cx-card-body">
          ${ICONS.folderLg}
          <strong class="cx-card-name">${esc(f.name)}</strong>
          <span class="cx-card-meta">${items} ${items === 1 ? 'action' : 'actions'} · Folder${esc(loc)}</span>
        </div>
      </article>`;
    }).join('')}
    ${visibleActions.map(r => {
      const isOpen = openMenu === `action:${r.action}`;
      const frameText = r.frames ? `${r.frames} ${r.frames === 1 ? 'frame' : 'frames'}` : 'Custom action';
      return `<article class="cx-card cx-action-card${isOpen ? ' menu-open' : ''}" draggable="true" data-action-move-name="${esc(r.action)}" title="Drag onto a folder to move">
        ${actionMenu(r, isOpen)}
        <div class="cx-card-body">
          ${ICONS.waveLg}
          <strong class="cx-card-name">${esc(r.name)}</strong>
          <span class="cx-card-meta">${esc(frameText)}</span>
        </div>
        <button type="button" class="button primary cx-play-btn" data-op="run-record" data-id="${esc(r.id)}" ${playDisabled} aria-label="Play ${esc(r.name)}">${icon('play')} Play</button>
      </article>`;
    }).join('')}
  </div>`;

  const listHtml = `<div class="cx-table-wrap"><table class="cx-table">
    <thead><tr><th>Name</th><th>Frames / Items</th><th>Modified</th><th>Duration</th><th class="cx-col-actions" aria-label="Controls"></th></tr></thead>
    <tbody>
      ${!searching && currentFolder ? `<tr class="cx-row cx-up-row" data-op="folder-open" data-folder-id="${esc(currentFolder.parentId)}" data-folder-drop-id="${esc(currentFolder.parentId)}">
        <td colspan="5" class="cx-up-cell">↑ .. (Back to Parent)</td>
      </tr>` : ''}
      ${visibleFolders.map(f => {
        const items = folderItemCount(folderData, f.id, allActionNames);
        const isOpen = openMenu === `folder:${f.id}`;
        return `<tr class="cx-row" data-op="folder-open" data-folder-id="${esc(f.id)}" data-folder-drop-id="${esc(f.id)}">
          <td><div class="cx-row-name">${ICONS.folderSm}<strong>${esc(f.name)}</strong></div></td>
          <td class="mono">${items} ${items === 1 ? 'action' : 'actions'} · Folder</td>
          <td class="mono">${esc(formatModified(f.updatedAt))}</td>
          <td class="mono">—</td>
          <td class="cx-col-actions"><div class="cx-row-btns">${folderMenu(f, isOpen)}</div></td>
        </tr>`;
      }).join('')}
      ${visibleActions.map(r => {
        const isOpen = openMenu === `action:${r.action}`;
        const frameText = r.frames ? `${r.frames} ${r.frames === 1 ? 'frame' : 'frames'}` : '—';
        const durMs = Number.isSafeInteger(r.durationMs) ? r.durationMs : state.actionDurations?.[r.action];
        const durText = formatDuration(durMs, !!state.actionDurationsLoading && durMs === undefined);
        return `<tr class="cx-row" draggable="true" data-action-move-name="${esc(r.action)}">
          <td><div class="cx-row-name">${ICONS.waveSm}<strong>${esc(r.name)}</strong></div></td>
          <td class="mono">${esc(frameText)}</td>
          <td class="mono">${esc(formatModified(r.modified))}</td>
          <td class="mono">${esc(durText)}</td>
          <td class="cx-col-actions"><div class="cx-row-btns">
            <button type="button" class="button small primary" data-op="run-record" data-id="${esc(r.id)}" ${playDisabled} aria-label="Play ${esc(r.name)}">${icon('play')} Play</button>
            ${actionMenu(r, isOpen)}
          </div></td>
        </tr>`;
      }).join('')}
    </tbody>
  </table></div>`;

  const isEmpty = visibleFolders.length === 0 && visibleActions.length === 0;
  const emptyHtml = `<div class="empty-state"><span class="empty-symbol">${icon('play')}</span><h3>${searching ? 'No matching files or folders.' : 'No actions here yet.'}</h3><p>${searching ? 'Try another search keyword.' : 'Click + New Pose Action or New Folder to get started.'}</p></div>`;

  return `${connectionNotice(state)}${tabs}
  <section class="cx-full" aria-label="Actions library">
    <div class="cx-top-bar">
      <div class="cx-top-left">
        <label class="cx-search-box">${ICONS.search}<input id="action-search" value="${esc(state.actionSearch || '')}" placeholder="Search files and folders..." aria-label="Search files and folders"></label>
        <div class="cx-view-pill" role="group" aria-label="View mode">
          <button type="button" data-op="library-view" data-view="grid" class="${viewMode === 'grid' ? 'active' : ''}" aria-pressed="${viewMode === 'grid'}">${ICONS.grid} Grid</button>
          <button type="button" data-op="library-view" data-view="list" class="${viewMode === 'list' ? 'active' : ''}" aria-pressed="${viewMode === 'list'}">${ICONS.list} List</button>
        </div>
      </div>
      <div class="cx-top-right">
        <button class="button" type="button" data-op="library-zero-point" ${disabled(state, 'RunActionFrom')}>Set Zero Point</button>
        <button class="button" type="button" data-op="folder-new">${ICONS.folderPlus} New Folder</button>
        <a class="button primary" href="/actions/pose-designer" data-nav="actions" data-actions-tab="pose-designer">${icon('plus')} New Pose Action</a>
      </div>
    </div>
    <nav class="cx-path-row" aria-label="Folder path"><span class="cx-path-label">Path:</span>${breadcrumbs}</nav>
    ${state.poseDesigner?.actionsError ? `<p class="status-message error">${esc(state.poseDesigner.actionsError)}</p>` : ''}
    ${isEmpty ? emptyHtml : (viewMode === 'list' ? listHtml : gridHtml)}
  </section>`;
}
