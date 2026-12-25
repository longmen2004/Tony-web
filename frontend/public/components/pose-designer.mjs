// Actions → Pose Designer layout (HTML only). Logic: controls/pose-designer.mjs.
// Clean 2-column single-screen educational UI (Light default + Dark mode, #10B981 emerald).
// Buttons use data-op="pose-…"; inputs use data-pose-… attributes. app.js wires both.
// Strict CSP: zero inline style="" attributes.
import { esc, icon, hasCommand } from '../ui-core.mjs';
import { ready, panelHead } from '../shared/view-helpers.mjs';
import { BODY_GROUPS, pairPartnerOf } from '../shared/servo-joints.mjs';
import { JOINTS } from './servo-diagram.mjs';
import { emptyFolders, folderOfAction, folderPathText } from '../controls/custom-folders.mjs';
import { freshDesigner, designerBlocker, frameProblems, totalDuration, DEMO_TEXT, releaseBlocker, nextDefaultFrameLabel, JOG_STEP } from '../controls/pose-designer.mjs';

const pad = id => String(id).padStart(2, '0');
const show = value => (Number.isFinite(value) ? String(value) : '');

const PD_ICONS = {
  hand: `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 11V6a2 2 0 0 0-4 0v4"/><path d="M14 10V4a2 2 0 0 0-4 0v6"/><path d="M10 10.5V6a2 2 0 0 0-4 0v8"/><path d="M6 14a2 2 0 0 0-2 2v1a7 7 0 0 0 14 0v-6a2 2 0 0 0-4 0"/></svg>`,
  sliders: `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="4" y1="6" x2="20" y2="6"/><line x1="4" y1="12" x2="20" y2="12"/><line x1="4" y1="18" x2="20" y2="18"/><circle cx="9" cy="6" r="2"/><circle cx="15" cy="12" r="2"/><circle cx="11" cy="18" r="2"/></svg>`,
  copy: `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`,
  edit: `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>`,
  trash: `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/></svg>`,
  warn: `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z"/><path d="M12 9v4M12 17h.01"/></svg>`
};

// Top Action Bar (single row: Action name + Save state on left; Reset Robot, Play All, Save Action on right)
function topActionBar(state, d, blocked) {
  const off = blocked ? 'disabled' : '';
  const isRunning = !!d.running;
  const playOff = blocked || isRunning || !d.savedName || d.dirty ? 'disabled' : '';
  const typedName = (d.project.name || '').trim();
  const dupAction = typedName && typedName !== d.savedName
    ? (d.actions || []).find(a => a.name.toLowerCase() === typedName.toLowerCase())
    : null;
  const saveState = d.dirty
    ? `<span class="pd-save-state unsaved" role="status">(Unsaved Changes)</span>`
    : d.savedName
      ? `<span class="pd-save-state saved" role="status">Saved</span>`
      : `<span class="pd-save-state muted" role="status">Not saved</span>`;
  return `<section class="panel pd-action-bar" aria-label="Action controls">
    <div class="pd-action-bar-row">
      <div class="pd-action-left">
        <label class="pd-name-label" for="pose-action-name">Action name</label>
        <input id="pose-action-name" class="pd-name-input" data-pose-name value="${esc(d.project.name)}" maxlength="64" pattern="[A-Za-z0-9_\\-]+" placeholder="my_first_action" autocomplete="off" ${dupAction ? 'aria-invalid="true"' : ''} ${off}>
        ${saveState}
      </div>
      <div class="pd-action-right">
        <button class="button pd-bar-btn" type="button" data-op="pose-new" ${off}>${icon('refresh')} Reset Robot</button>
        <button class="button pd-bar-btn pd-play-all-btn" type="button" data-op="pose-play-all" ${playOff}>${icon('play')} ${isRunning && d.running?.kind === 'action' ? 'Playing…' : 'Play All'}</button>
        <button class="button primary pd-bar-btn" type="button" data-op="pose-save" ${off}>${icon('save')} Save Action</button>
      </div>
    </div>
    ${dupAction ? `<p class="status-message error" role="alert" data-pose-name-dup>An action named <strong>${esc(dupAction.name)}</strong> already exists on the robot. Choose another name or press Save Action to replace it.</p>` : ''}
  </section>`;
}

// Left & Right callout columns for front-view TonyPi diagram (robot's RIGHT is photo-left: 16..09; LEFT is photo-right: 08..01)
const LEFT_CALLOUTS = [16, 15, 14, 13, 12, 11, 10, 9];
const RIGHT_CALLOUTS = [8, 7, 6, 5, 4, 3, 2, 1];
const CALLOUT_Y = [225, 335, 445, 555, 665, 775, 885, 995];

// Whole-limb clickable zones on the photo (photo is shifted x = +190, y = -20 inside 1212x1140 SVG)
const LIMB_ZONES = [
  { id: 'right_arm', label: 'Right arm', x: 76 + 190, y: 295 - 20, w: 158, h: 315, lx: 155 + 190, ly: 266 - 20 },
  { id: 'left_arm', label: 'Left arm', x: 598 + 190, y: 295 - 20, w: 158, h: 315, lx: 677 + 190, ly: 266 - 20 },
  { id: 'right_leg', label: 'Right leg', x: 245 + 190, y: 520 - 20, w: 155, h: 610, lx: 322 + 190, ly: 1125 },
  { id: 'left_leg', label: 'Left leg', x: 432 + 190, y: 520 - 20, w: 155, h: 610, lx: 510 + 190, ly: 1125 }
];

// Interactive TonyPi front-view diagram: click whole limbs (4 zones) OR individual ID 01–16 callouts
function robotPicker(d, off, isPlaying) {
  const modeOn = !!d.releaseMode && !off && !isPlaying;
  const servos = d.config?.servos || [];
  const byId = new Map(servos.map(s => [s.id, s]));
  const selectedSet = new Set(d.selected);
  const allSelected = servos.length > 0 && servos.every(s => selectedSet.has(s.id));

  const limbZones = LIMB_ZONES.map(zone => {
    const ids = servos.filter(s => s.group === zone.id).map(s => s.id);
    const active = ids.length > 0 && ids.every(id => selectedSet.has(id));
    const released = active && d.diagramAction === 'released' && ids.every(id => d.torque[id] === 'released');
    const held = active && d.diagramAction === 'held' && ids.every(id => d.torque[id] === 'held');
    const cls = `pose-limb-zone${active ? ' selected' : ''}${released ? ' released' : ''}${held ? ' held' : ''}${modeOn ? ' interactive' : ''}`;
    const op = modeOn ? ` data-op="pose-limb" data-group="${zone.id}"` : '';
    return `<g class="${cls}"${op} role="button" aria-label="${esc(zone.label)}" aria-pressed="${active}">
      <rect class="pose-limb-box" x="${zone.x}" y="${zone.y}" width="${zone.w}" height="${zone.h}" rx="28"/>
      <text class="pose-limb-label" x="${zone.lx}" y="${zone.ly}" text-anchor="middle">${esc(zone.label)}</text>
    </g>`;
  }).join('');

  const renderCallout = (id, idx, side) => {
    const servo = byId.get(id);
    const pt = JOINTS[id];
    if (!servo || !pt) return '';
    const isSel = selectedSet.has(id);
    const isRel = isSel && d.diagramAction === 'released' && d.torque[id] === 'released';
    const isHeld = d.diagramAction === 'held' && isSel && d.torque[id] === 'held';
    const cls = `pd-id-node${isSel ? ' selected' : ''}${isRel ? ' released' : ''}${isHeld ? ' held' : ''}${modeOn ? ' interactive' : ''}`;
    const op = modeOn ? ` data-op="pose-joint-dot" data-id="${id}" role="button" aria-label="Toggle ${esc(servo.name)} (ID ${pad(id)})" aria-pressed="${isSel}"` : '';
    const cy = CALLOUT_Y[idx];
    const pillW = 152, pillH = 56;
    const rx = side === 'left' ? 14 : 1198 - pillW;
    const lineX1 = side === 'left' ? rx + pillW : rx;
    // Map photo coords (832x1255) into centered SVG (1212x1140, offset x = +190, y = -20)
    const jx = pt[0] + 190, jy = pt[1] - 20;
    return `<g class="${cls}" data-pose-dot-id="${id}"${op}>
      <title>${esc(servo.name)} (ID ${pad(id)})${modeOn ? ' — click to select' : ''}</title>
      <line class="pd-leader" x1="${lineX1}" y1="${cy}" x2="${jx}" y2="${jy}"/>
      <circle class="pd-joint-ring" cx="${jx}" cy="${jy}" r="28"/>
      <circle class="pd-joint-pin" cx="${jx}" cy="${jy}" r="14"/>
      <rect class="pd-id-pill" x="${rx}" y="${cy - pillH / 2}" width="${pillW}" height="${pillH}" rx="28"/>
      <text class="pd-id-text" x="${rx + pillW / 2}" y="${cy + 9}" text-anchor="middle">ID ${pad(id)}</text>
    </g>`;
  };

  const callouts = [
    ...LEFT_CALLOUTS.map((id, i) => renderCallout(id, i, 'left')),
    ...RIGHT_CALLOUTS.map((id, i) => renderCallout(id, i, 'right'))
  ].join('');

  return `<div class="pd-robot-stage${modeOn ? ' active' : ''}${isPlaying ? ' playing' : ''}">
    <svg class="pd-robot-svg" viewBox="0 0 1212 1150" role="group" aria-label="Click any limb or servo ID 01 to 16 to select joints">
      <image href="/imag/robot_front.jpg" x="190" y="-20" width="832" height="1255" preserveAspectRatio="xMidYMid meet"/>
      <g class="pose-limb-layer">${limbZones}</g>
      <g class="pd-callout-layer">${callouts}</g>
    </svg>
    ${isPlaying ? '<span class="pose-playing-badge" role="alert">Playing — do not touch robot</span>' : ''}
    <label class="pose-select-all pd-all-check">
      <input type="checkbox" data-pose-select-all ${allSelected ? 'checked' : ''} ${off || isPlaying || !d.releaseMode ? 'disabled' : ''}>
      <span>All</span>
    </label>
  </div>`;
}

function readMeasured(state, id, measuredMap, measuredAt) {
  const statusPos = state.servoStatus?.byId?.[id]?.state === 'ok' ? state.servoStatus.byId[id].position : null;
  const live = Number.isFinite(state.positions?.[id - 1]) ? state.positions[id - 1] : statusPos;
  const captured = measuredMap?.[id];
  if ((state.positionsAt || 0) >= (measuredAt || 0) && Number.isFinite(live)) return live;
  if (Number.isFinite(captured)) return captured;
  return Number.isFinite(live) ? live : statusPos;
}

// Tab 2: Move joint (All grouped with arms first, or per body part, with Move joint ON/OFF switch + Single / ± / ++ buttons)
function slidersTabContent(state, d, off, isPlaying) {
  const servos = d.config?.servos || [];
  const activeGroup = d.viewFilter === 'all' || BODY_GROUPS.some(g => g.id === d.viewFilter) ? d.viewFilter : 'all';
  const jogMode = !!d.jogMode;
  const pairMode = d.pairMode === 'mirror' || d.pairMode === 'same' ? d.pairMode : 'off';
  const canSetPulse = state.demo || hasCommand(state.catalog || [], 'SetBusServoPulse', state.hardware);
  const editingFrameObj = Number.isInteger(d.editingFrame) ? d.project.frames[d.editingFrame] : null;
  const editingValues = editingFrameObj ? d.editingDraft : null;
  const isEditingFrame = !!editingValues;
  const groupTabs = [{ id: 'all', label: 'All' }, ...BODY_GROUPS];
  const orderedGroups = [
    ...BODY_GROUPS.map(g => ({ ...g, servos: servos.filter(s => s.group === g.id) })),
    { id: 'other', label: 'Other joints', servos: servos.filter(s => !BODY_GROUPS.some(g => g.id === s.group)) }
  ].filter(g => g.servos.length);
  const visibleGroups = activeGroup === 'all' ? orderedGroups : orderedGroups.filter(g => g.id === activeGroup);

  const renderServoRow = servo => {
    const measured = isEditingFrame ? editingValues[servo.id] : readMeasured(state, servo.id, d.measured, d.measuredAt);
    const min = 0, max = 1000;
    const hasReading = Number.isFinite(measured);
    const rounded = hasReading ? Math.round(measured) : NaN;
    const measuredOut = hasReading && (measured < min || measured > max);
    const canMove = !off && !isPlaying && jogMode && hasReading && !measuredOut && (isEditingFrame || canSetPulse);
    const canType = !off && !isPlaying && jogMode && (isEditingFrame || canSetPulse);
    const sliderVal = hasReading ? Math.max(min, Math.min(max, rounded)) : 500;
    const partnerId = pairMode !== 'off' ? pairPartnerOf(servo.id) : null;
    const pairChip = partnerId ? `<span class="jm-pair-chip">↔ ID ${pad(partnerId)} ${pairMode === 'mirror' ? '±' : '+'}</span>` : '';

    return `<div class="pd-slider-row" data-pose-joint-row="${servo.id}">
      <div class="pd-slider-meta">
        <strong>${esc(servo.name)}</strong>
        <span class="mono muted">ID ${pad(servo.id)}</span>
        ${pairChip}
      </div>
      <div class="pd-slider-ctrl">
        <button class="button small pose-step-btn" type="button" data-op="pose-nudge" data-id="${servo.id}" data-delta="-${JOG_STEP}" data-pose-step-dec="${servo.id}" ${!canMove || rounded <= min ? 'disabled' : ''} aria-label="Decrease ${esc(servo.name)}">−</button>
        <input class="jm-slider" type="range" min="${min}" max="${max}" step="1" value="${sliderVal}" data-joint-move-slider="${servo.id}" data-joint-move-context="pose-designer" ${!canMove ? 'disabled' : ''} aria-label="Move ${esc(servo.name)} (ID ${servo.id})">
        <button class="button small pose-step-btn" type="button" data-op="pose-nudge" data-id="${servo.id}" data-delta="${JOG_STEP}" data-pose-step-inc="${servo.id}" ${!canMove || rounded >= max ? 'disabled' : ''} aria-label="Increase ${esc(servo.name)}">+</button>
        <input class="jm-pulse-input ov-num" type="number" min="${min}" max="${max}" step="1" value="${hasReading ? rounded : ''}" placeholder="—" data-joint-move-input="${servo.id}" data-joint-move-context="pose-designer" data-pose-measured="${servo.id}" data-min="${min}" data-max="${max}" ${!canType ? 'disabled' : ''} aria-label="Pulse for ${esc(servo.name)} (ID ${servo.id})">
      </div>
    </div>`;
  };

  const listHtml = visibleGroups.map(g => {
    const heading = activeGroup === 'all' ? `<div class="pd-group-heading">${esc(g.label)}</div>` : '';
    return `${heading}${g.servos.map(renderServoRow).join('')}`;
  }).join('');

  return `<div class="pd-sliders-wrap">
    <div class="pd-release-box pd-move-switch-box">
      <div class="pd-release-top">
        <div>
          <strong>Move joint</strong>
          <small>${isPlaying ? 'Locked while Play All is running.' : jogMode ? 'ON — drag sliders, click − / +, or type 0–1000 to move servos.' : 'Turn ON to unlock sliders and move joints live.'}</small>
        </div>
        <label class="switch">
          <input type="checkbox" data-pose-jog-mode ${jogMode ? 'checked' : ''} ${off || isPlaying || (!isEditingFrame && !canSetPulse) ? 'disabled' : ''} aria-label="Toggle Move joint mode">
          <span></span>
        </label>
      </div>
    </div>
    <div class="pd-sliders-bar">
      <div class="pd-group-tabs" role="tablist" aria-label="Body parts">
        ${groupTabs.map(g => `<button type="button" role="tab" class="pd-group-tab${activeGroup === g.id ? ' active' : ''}" data-op="pose-view-filter" data-view-filter="${g.id}" aria-selected="${activeGroup === g.id}" ${off}>${esc(g.label)}</button>`).join('')}
      </div>
      <div class="pd-pair-controls" role="group" aria-label="Servo movement mode">
        <button type="button" class="pd-pair-btn${pairMode === 'off' ? ' active' : ''}" data-op="pose-pair-mode" data-pair-mode="off" aria-pressed="${pairMode === 'off'}" title="Single: move one joint at a time" ${off || isPlaying ? 'disabled' : ''}>Single</button>
        <button type="button" class="pd-pair-btn${pairMode === 'mirror' ? ' active' : ''}" data-op="pose-pair-mode" data-pair-mode="mirror" aria-pressed="${pairMode === 'mirror'}" title="Mirror (±): move Left and Right twin in opposite pulse direction" ${off || isPlaying ? 'disabled' : ''}>±</button>
        <button type="button" class="pd-pair-btn${pairMode === 'same' ? ' active' : ''}" data-op="pose-pair-mode" data-pair-mode="same" aria-pressed="${pairMode === 'same'}" title="Same (++): move Left and Right twin by the same pulse delta" ${off || isPlaying ? 'disabled' : ''}>++</button>
      </div>
    </div>
    <div class="pd-slider-list">${listHtml || '<p class="mode-hint">No servos in this group.</p>'}</div>
  </div>`;
}

// Left Column Card: Robot Joint Controls
function jointControlsCard(state, d, off) {
  const config = d.config;
  const isPlaying = d.running?.kind === 'action' || d.activity === 'playing';
  const activeTab = d.jointTab === 'move' ? 'move' : 'release';
  const blocked = d.selected.length ? releaseBlocker(d) : '';
  const mapping = config.mappingVerified ? '' : `<p class="status-warning" role="alert" data-pose-mapping="unverified"><strong>Joint mapping not verified.</strong> ${esc(config.mappingNotice || 'The robot reports that its servo ID to body-part mapping has not been verified.')}</p>`;
  const pairMode = d.pairMode === 'mirror' || d.pairMode === 'same' ? d.pairMode : 'off';

  const handContent = `<div class="pd-hand-wrap">
    <div class="pd-release-box">
      <div class="pd-release-top">
        <div>
          <strong>Release mode</strong>
          <small>${isPlaying ? 'Locked while Play All is running.' : 'Turn ON to pick and move joints by hand on the robot'}</small>
        </div>
        <label class="switch">
          <input type="checkbox" data-pose-release-mode ${d.releaseMode ? 'checked' : ''} ${off || isPlaying ? 'disabled' : ''} aria-label="Toggle Release mode">
          <span></span>
        </label>
      </div>
      <div class="pd-release-actions">
        <button class="button small${d.releaseMode && d.selected.length && !blocked && !isPlaying ? ' primary' : ''}" type="button" data-op="pose-release" ${off || isPlaying || !d.selected.length || blocked || !hasCommand(state.catalog, 'UnloadBusServoIDs', state.hardware) ? 'disabled' : ''}${blocked ? ` title="${esc(blocked)}"` : ''}>Release Selected</button>
        <button class="button small" type="button" data-op="pose-hold" ${off || isPlaying || !d.selected.length || !hasCommand(state.catalog, 'HoldBusServoIDs', state.hardware) ? 'disabled' : ''}>Hold Selected</button>
        <span class="pd-sel-sep" aria-hidden="true"></span>
        <span class="mode-hint">${d.selected.length} selected</span>
        ${d.selected.length ? `<button class="text-button" type="button" data-op="pose-clear-selection" ${off}>Clear</button>` : ''}
      </div>
      ${blocked ? `<p class="status-message error" data-pose-release-blocked>${esc(blocked)}</p>` : ''}
    </div>
    ${robotPicker(d, off, isPlaying)}
  </div>`;

  const editingFrameObj = Number.isInteger(d.editingFrame) ? d.project.frames[d.editingFrame] : null;
  const editingLabel = editingFrameObj ? (editingFrameObj.label || `Frame ${d.editingFrame + 1}`) : '';

  const footerRight = activeTab === 'release'
    ? `<span class="pd-warn-note">${PD_ICONS.warn} Support the robot before releasing legs to prevent falling.</span>`
    : `<span class="mode-hint">${pairMode === 'mirror' ? 'Mirror L↔R (±) active · 0–1000' : pairMode === 'same' ? 'Pair Same (+/+) active · 0–1000' : d.jogMode ? 'Drag slider or type 0–1000' : 'Turn Move joint ON to adjust'}</span>`;

  return `<section class="panel pd-card pd-joints-card${isPlaying ? ' playing' : ''}">
    <div class="pd-card-head"><h3>Robot Joint Controls</h3></div>
    ${mapping}
    ${editingFrameObj ? `<div class="pose-edit-banner" role="status">
      <div><strong>Editing: ${esc(editingLabel)}</strong><span class="mode-hint">Adjust with Pose by Hand or Move joint, then Save or Cancel.</span></div>
      <div class="pd-edit-banner-btns">
        <button class="button small primary" type="button" data-op="pose-frame-edit-save" ${off}>Save</button>
        <button class="button small" type="button" data-op="pose-frame-edit-cancel" ${off}>Cancel</button>
      </div>
    </div>` : ''}
    <div class="pd-mode-tabs" role="tablist" aria-label="Joint control mode">
      <button type="button" role="tab" class="pd-mode-tab${activeTab === 'release' ? ' active' : ''}" data-op="pose-joint-tab" data-joint-tab="release" aria-selected="${activeTab === 'release'}" ${off}>${PD_ICONS.hand} Pose by Hand</button>
      <button type="button" role="tab" class="pd-mode-tab${activeTab === 'move' ? ' active' : ''}" data-op="pose-joint-tab" data-joint-tab="move" aria-selected="${activeTab === 'move'}" ${off}>${PD_ICONS.sliders} Move joint</button>
    </div>
    <div class="pd-card-body">
      ${activeTab === 'move' ? slidersTabContent(state, d, off, isPlaying) : handContent}
    </div>
    <div class="pd-card-footer">
      <button class="button small" type="button" data-op="library-zero-point" ${off || !hasCommand(state.catalog, 'RunActionFrom', state.hardware) ? 'disabled' : ''} title="Move robot to zero posture (stand_slow)">${icon('refresh')} Set Zero Posture</button>
      ${footerRight}
    </div>
  </section>`;
}

// Right Column Card: Timeline
function timelineCard(state, d, off) {
  const { min, max } = d.config.duration;
  const frames = d.project.frames;
  const isRunning = !!d.running;
  const previewOff = off || isRunning || !hasCommand(state.catalog, 'PreviewPose', state.hardware) ? 'disabled' : '';
  const totalSec = (totalDuration(d.project) / 1000).toFixed(1);

  const folderData = state.customFolders || emptyFolders();
  const savedLoc = d.savedName ? folderPathText(folderData, folderOfAction(folderData, d.savedName)) : '';

  const editingIndex = Number.isInteger(d.editingFrame) && frames[d.editingFrame] ? d.editingFrame : null;
  const rows = frames.map((frame, index) => {
    const problem = frameProblems(frame, d.config);
    const frameTitle = frame.label || `Frame ${index + 1}`;
    const isSelected = index === d.selectedFrame;
    const isEditing = index === editingIndex;
    return `<div class="pd-frame-item${isSelected ? ' selected' : ''}${isEditing ? ' editing' : ''}${problem.errors.length ? ' invalid' : ''}" draggable="true" data-pose-frame-row="${index}" aria-selected="${isSelected}">
      <div class="pd-frame-left">
        <span class="pd-drag-handle" title="Drag to reorder frame" aria-hidden="true">⋮⋮</span>
        <span class="pd-frame-dot" aria-hidden="true"></span>
        <input class="pd-frame-name-input" type="text" maxlength="40" data-pose-frame-label="${index}" value="${esc(frame.label || '')}" placeholder="Frame ${index + 1}" aria-label="Name for frame ${index + 1}" ${off}>
      </div>
      <div class="pd-frame-right">
        <button class="button small primary pd-frame-play" type="button" data-op="pose-frame-preview" data-index="${index}" ${previewOff} title="Test play ${esc(frameTitle)}" aria-label="Play ${esc(frameTitle)}">${icon('play')} Play</button>
        <div class="pd-dur-box">
          <input class="pd-dur-input mono" type="number" data-pose-duration="${index}" min="${min}" max="${max}" step="10" value="${esc(show(frame.duration_ms))}" aria-label="Transition duration for frame ${index + 1} in ms" aria-invalid="${problem.errors.some(e => e.startsWith('Duration'))}" ${off}>
          <span class="pd-dur-unit">ms</span>
        </div>
        <button class="pd-icon-act${isEditing ? ' active' : ''}" type="button" data-op="pose-frame-edit" data-index="${index}" ${off} aria-expanded="${isEditing}" aria-label="Edit ${esc(frameTitle)}" title="Edit frame">${PD_ICONS.edit}</button>
        <button class="pd-icon-act" type="button" data-op="pose-frame-duplicate" data-index="${index}" ${off} aria-label="Duplicate ${esc(frameTitle)}" title="Duplicate frame">${PD_ICONS.copy}</button>
        <button class="pd-icon-act danger" type="button" data-op="pose-frame-delete" data-index="${index}" ${off} aria-label="Delete ${esc(frameTitle)}" title="Delete frame">${PD_ICONS.trash}</button>
      </div>
      ${problem.errors.length ? `<small class="pose-error pd-frame-err">${esc(problem.errors.join(' '))}</small>` : ''}
    </div>`;
  }).join('');

  return `<section class="panel pd-card pd-timeline-card">
    <div class="pd-card-head pd-timeline-head">
      <div class="pd-timeline-title">
        <h3>Timeline</h3>
        <span class="pd-summary-pill mono">${frames.length} ${frames.length === 1 ? 'frame' : 'frames'} · ${totalSec} s</span>
      </div>
      <button class="button small" type="button" data-op="pose-frames-clear" ${off || !frames.length ? 'disabled' : ''}>Clear</button>
    </div>
    <p class="pd-timeline-sub">Adjust transition duration (ms) and test play each frame.</p>
    <div class="pd-capture-row">
      <input class="pose-next-label" type="text" maxlength="40" data-pose-next-label value="${esc(d.nextFrameLabel || '')}" placeholder="Frame name (optional)" aria-label="Frame name (optional)" autocomplete="off" ${off}>
      <button class="button primary pd-capture-btn" type="button" data-op="pose-capture-frame" ${off || (!hasCommand(state.catalog, 'GetBusServosPulse', state.hardware) ? 'disabled' : '')}>+ Capture Frame</button>
    </div>
    <div class="pd-frame-list">
      ${rows}
      <div class="pd-frame-placeholder">+ Click <strong>+ Capture Frame</strong> to add frame ${pad(frames.length + 1)}</div>
    </div>
    <div class="pd-card-footer pd-timeline-footer">
      <span class="mode-hint">${d.savedName ? `Ready to preview or save · Saved in <strong>${esc(savedLoc)}</strong>` : 'Ready to preview or save · Capture frames then press Save Action.'}</span>
    </div>
  </section>`;
}

export function poseDesignerPanel(state) {
  const d = state.poseDesigner || freshDesigner();
  const blocker = designerBlocker({ ...state, poseDesigner: d });
  const busy = state.busy || !!d.activity;
  const off = blocker || busy ? 'disabled' : '';
  const message = d.notice ? `<p class="status-message ${d.notice.tone === 'error' ? 'error' : d.notice.tone === 'ok' ? 'ok' : ''}" role="${d.notice.tone === 'error' ? 'alert' : 'status'}">${esc(d.notice.text)}</p>` : '';
  const unavailable = blocker && !d.config ? `<section class="panel pose-unavailable">
      ${panelHead('Pose Designer is not available', '')}
      <p class="status-message ${d.phase === 'loading' ? '' : state.demo || d.phase === 'unsupported' ? 'unsupported' : ready(state) ? 'error' : 'disconnected'}">${esc(state.demo ? DEMO_TEXT : blocker)}</p>
      <p class="inline-note">Pose Designer needs the robot method GetActionDesignerConfig (servo names, groups and pulse limits). Without it nothing here can move the robot.</p>
      ${ready(state) && !state.demo && d.phase !== 'loading' ? '<button class="button small" type="button" data-op="pose-config-retry">Try again</button>' : ''}
    </section>` : '';
  return `<div class="pose-designer pd-v2">
    ${topActionBar(state, d, !!(blocker || busy))}
    ${message}
    ${unavailable || (d.config ? `<div class="pd-columns">${jointControlsCard(state, d, off)}${timelineCard(state, d, off)}</div>` : '')}
  </div>`;
}
