// Actions & dance → Pose Designer layout (HTML only). Logic: controls/pose-designer.mjs.
// Buttons use data-op="pose-…"; inputs use data-pose-… attributes. app.js wires both.
// No inline style="" attributes: the page's Content-Security-Policy blocks them.
import { esc, icon, hasCommand } from '../ui-core.mjs';
import { ready, panelHead, tag } from '../shared/view-helpers.mjs';
import { BODY_GROUPS } from '../shared/servo-joints.mjs';
import { JOINTS } from './servo-diagram.mjs';
import { jointMoveTable } from './joint-move-table.mjs';
import { freshDesigner, designerBlocker, torqueSummary, frameProblems, pulseError, totalDuration, DEMO_TEXT, releaseBlocker, nextDefaultFrameLabel, JOG_STEP } from '../controls/pose-designer.mjs';

const pad = id => String(id).padStart(2, '0');
const PHASE = { idle: ['Not read', 'neutral'], loading: ['Reading…', 'neutral'], ready: ['API ready', 'green'], unsupported: ['Unsupported', ''], offline: ['Offline', 'neutral'], error: ['Error', ''] };
const ACTIVITY = { saving: 'Saving…', loading: 'Loading…', preview: 'Sending preview…', playing: 'Starting playback…', capturing: 'Capturing…', releasing: 'Releasing…', holding: 'Holding…', stopping: 'Stopping…' };
const TORQUE = { released: ['Released', ''], unknown: ['Unknown', 'neutral'] };
const show = value => (Number.isFinite(value) ? String(value) : '');

function statusRow(state, d) {
  const online = ready(state);
  const [phaseText, phaseTone] = state.demo ? ['Not in demo', 'neutral'] : PHASE[d.phase] || [d.phase, ''];
  const tags = [tag(state.demo ? 'Demo' : online ? 'Online' : 'Offline', online && !state.demo ? 'green' : 'neutral'), tag(phaseText, phaseTone)];
  if (d.config) {
    const t = torqueSummary(d);
    if (t.released) tags.push(tag(`${t.released} released`));
    if (t.held) tags.push(tag(`${t.held} held`, 'green'));
    if (t.unknown) tags.push(tag(`${t.unknown} unknown torque`, 'neutral'));
  }
  tags.push(d.dirty ? tag('Unsaved changes') : d.savedName ? tag('Saved on robot', 'green') : tag('Not saved', 'neutral'));
  if (d.activity) tags.push(tag(ACTIVITY[d.activity] || d.activity, 'neutral'));
  if (d.running) tags.push(tag(d.running.kind === 'preview' ? 'Preview running' : 'Action running'));
  return `<div class="pose-status" role="status" aria-live="polite">${tags.join('')}</div>`;
}

function toolbar(state, d, blocked) {
  const off = blocked ? 'disabled' : '';
  const stopOff = !ready(state) || state.demo || !hasCommand(state.catalog, 'StopUserActionAndStand', state.hardware) ? 'disabled' : '';
  const typedName = (d.project.name || '').trim();
  const dupAction = typedName && typedName !== d.savedName
    ? (d.actions || []).find(a => a.name.toLowerCase() === typedName.toLowerCase())
    : null;
  return `<div class="pose-toolbar">
      <div class="pose-toolbar-row">
        <label class="pose-name field">Action name<input id="pose-action-name" data-pose-name value="${esc(d.project.name)}" maxlength="64" pattern="[A-Za-z0-9_\-]+" placeholder="my_first_action" autocomplete="off" ${dupAction ? 'aria-invalid="true"' : ''} ${off}></label>
        <div class="pose-toolbar-buttons">
          <button class="button small pose-icon-btn" type="button" data-op="pose-new" aria-label="Reset action and return robot to initial startup pose" title="Reset action &amp; return robot to initial startup pose" ${off}>${icon('refresh')}</button>
          <button class="button small pose-icon-btn" type="button" data-op="pose-load" aria-expanded="${d.libraryOpen}" aria-label="Load saved actions" title="Load saved actions" ${off}>${icon('folder')}${Array.isArray(d.actions) ? `<span class="mono">${d.actions.length}</span>` : ''}</button>
          <button class="button small primary pose-icon-btn" type="button" data-op="pose-save" aria-label="Save to robot" title="Save to robot" ${off}>${icon('save')}</button>
          <span class="pose-toolbar-sep" aria-hidden="true"></span>
          <button class="button small danger pose-stop-btn" type="button" data-op="pose-stop" aria-label="Stop action and return to default standing pose" title="Stop action and stand (default upright pose)" ${stopOff}>${icon('stop')} Stop action</button>
        </div>
      </div>
      ${dupAction ? `<p class="status-message error" role="alert" data-pose-name-dup>An action named <strong>${esc(dupAction.name)}</strong> already exists on the robot. Choose another name or press Save to replace it.</p>` : ''}
      <div class="pose-toolbar-meta">
        <p class="mode-hint">${d.savedName ? `On the robot as <strong>${esc(d.savedName)}</strong>${d.dirty ? ' — unsaved changes in this browser.' : ' — available in Actions → Custom.'}` : 'Not saved on the robot yet.'} Reset returns the robot to its initial startup pose.</p>
        ${d.savedName ? '<button class="text-button" type="button" data-op="pose-open-custom-library">View in Custom library →</button>' : ''}
      </div>
    </div>`;
}

function library(d) {
  if (!d.libraryOpen) return '';
  const rows = d.actions?.length ? `<ul class="pose-library-list">${d.actions.map(action => `<li${action.name === d.savedName ? ' class="current"' : ''}>
      <span><strong>${esc(action.name)}</strong>${action.frames !== null ? ` <small>${action.frames} frame${action.frames === 1 ? '' : 's'}</small>` : ''}${action.modified ? ` <small>${esc(action.modified)}</small>` : ''}</span>
      <span class="pose-library-buttons">
        <button class="button small" type="button" data-op="pose-open" data-name="${esc(action.name)}">Open</button>
        <button class="button small" type="button" data-op="pose-delete" data-name="${esc(action.name)}">Delete</button>
      </span></li>`).join('')}</ul>`
    : d.actionsLoading ? '<p class="mode-hint">Reading saved actions…</p>'
    : d.actions ? '<p class="mode-hint">No user actions are saved on the robot yet.</p>' : '';
  return `<section class="pose-library" aria-label="Saved user actions">
      <div class="pose-section-head"><h3>Saved on the robot</h3><button class="button small" type="button" data-op="pose-library-refresh">Refresh</button></div>
      ${d.actionsError ? `<p class="status-message error">${esc(d.actionsError)}</p>` : ''}${rows}
    </section>`;
}

// Interactive robot diagram on /imag/robot_front.jpg (832 x 1255, robot faces camera:
// robot's RIGHT side is on photo-LEFT, robot's LEFT side is on photo-RIGHT).
const LIMB_ZONES = [
  { id: 'right_arm', label: 'Right arm', x: 76, y: 295, w: 158, h: 315, lx: 155, ly: 274 },
  { id: 'left_arm', label: 'Left arm', x: 598, y: 295, w: 158, h: 315, lx: 677, ly: 274 },
  { id: 'right_leg', label: 'Right leg', x: 245, y: 520, w: 155, h: 635, lx: 322, ly: 1192 },
  { id: 'left_leg', label: 'Left leg', x: 432, y: 520, w: 155, h: 635, lx: 510, ly: 1192 }
];

function robotPicker(d, off, isPlaying) {
  const modeOn = !!d.releaseMode && !off && !isPlaying;
  const servos = d.config?.servos || [];
  const selectedSet = new Set(d.selected);
  const allSelected = servos.length > 0 && servos.every(s => selectedSet.has(s.id));
  const limbParts = LIMB_ZONES.map(zone => {
    const ids = servos.filter(s => s.group === zone.id).map(s => s.id);
    const active = ids.length > 0 && ids.every(id => selectedSet.has(id));
    const partial = !active && ids.some(id => selectedSet.has(id));
    const released = active && d.diagramAction === 'released' && ids.every(id => d.torque[id] === 'released');
    const held = active && d.diagramAction === 'held' && ids.every(id => d.torque[id] === 'held');
    const cls = `pose-limb-zone${active ? ' selected' : partial ? ' partial' : ''}${released ? ' released' : ''}${held ? ' held' : ''}${modeOn ? ' interactive' : ''}`;
    const op = modeOn ? ` data-op="pose-limb" data-group="${zone.id}"` : '';
    const dots = ids.map(id => {
      const servo = servos.find(s => s.id === id);
      const pt = JOINTS[id];
      if (!pt || !servo) return '';
      const isSel = selectedSet.has(id);
      const isRel = isSel && d.diagramAction === 'released' && d.torque[id] === 'released';
      const isHeld = isSel && d.diagramAction === 'held' && d.torque[id] === 'held';
      const dotCls = `pose-joint-dot${isSel ? ' selected' : ''}${isRel ? ' released' : ''}${isHeld ? ' held' : ''}`;
      const dotOp = modeOn ? ` data-op="pose-joint-dot" data-id="${id}" role="button" aria-label="Toggle ${esc(servo.name)} (ID ${id})" aria-pressed="${isSel}"` : '';
      return `<g class="${dotCls}" data-pose-dot-id="${id}"${dotOp}>
        <title>${esc(servo.name)} (ID ${id})${modeOn ? ' — click to select ID' : ''}</title>
        <circle class="pose-joint-ring" cx="${pt[0]}" cy="${pt[1]}" r="36"/>
        <circle class="pose-joint-core" cx="${pt[0]}" cy="${pt[1]}" r="24"/>
        <text class="pose-joint-num" x="${pt[0]}" y="${pt[1] + 9}" text-anchor="middle">${id}</text>
      </g>`;
    }).join('');
    return `<g class="${cls}"${op} role="button" aria-label="${esc(zone.label)}" aria-pressed="${active}">
      <rect class="pose-limb-box" x="${zone.x}" y="${zone.y}" width="${zone.w}" height="${zone.h}" rx="28"/>
      <text class="pose-limb-label" x="${zone.lx}" y="${zone.ly}" text-anchor="middle">${esc(zone.label)}</text>
      ${dots}
    </g>`;
  }).join('');
  return `<div class="pose-robot-box${modeOn || (!!d.jogMode && !off && !isPlaying) ? ' active' : ''}${isPlaying ? ' playing' : ''}">
      <svg class="pose-robot-svg" viewBox="0 0 832 1255" role="group" aria-label="Click any limb on the robot to select all its joints">
        <image href="/imag/robot_front.jpg" x="0" y="0" width="832" height="1255" preserveAspectRatio="xMidYMid meet"/>
        <g class="pose-limb-layer">${limbParts}</g>
      </svg>
      ${isPlaying ? '<span class="pose-playing-badge" role="alert">Playing — do not touch robot</span>' : ''}
      <label class="pose-select-all">
        <input type="checkbox" data-pose-select-all ${allSelected ? 'checked' : ''} ${off || isPlaying || !d.releaseMode ? 'disabled' : ''}>
        <span>All</span>
      </label>
    </div>`;
}

function joints(state, d, off) {
  const config = d.config;
  const viewFilter = d.viewFilter || 'all';
  const isPlaying = d.running?.kind === 'action' || d.activity === 'playing';
  const blocked = d.selected.length ? releaseBlocker(d) : '';
  const mapping = config.mappingVerified ? '' : `<p class="status-warning" role="alert" data-pose-mapping="unverified"><strong>Joint mapping not verified.</strong> ${esc(config.mappingNotice || 'The robot reports that its servo ID to body-part mapping has not been verified. Joint names and groups may not match the real robot.')}${config.groupTorqueRelease ? '' : ' Group buttons only select joints for editing; to release torque, tick the exact servo IDs individually.'}</p>`;
  const selectedChips = d.selected.length
    ? `<div class="pose-selected-chips" aria-label="Selected servo IDs">${d.selected.map(id => `<span class="pose-id-chip mono">ID ${pad(id)}</span>`).join('')}</div>`
    : '';

  const editingFrameObj = Number.isInteger(d.editingFrame) ? d.project.frames[d.editingFrame] : null;
  const editingFrameLabel = editingFrameObj ? (editingFrameObj.label || `Frame ${d.editingFrame + 1}`) : '';

  return `<section class="panel pose-joints${isPlaying ? ' playing' : ''}">
      ${panelHead('Joints', '')}
      ${mapping}
      <div class="pose-picker-layout${isPlaying ? ' playing' : ''}">
        ${robotPicker(d, off, isPlaying)}
        <div class="pose-picker-controls">
          <div class="pose-release-switch-row">
            <div>
              <strong>Release mode</strong>
              <small>${isPlaying ? 'Locked while Play all is running.' : d.releaseMode ? 'ON — click any servo ID circle or limb on the robot, or tick IDs below.' : 'Turn ON to pick servo IDs or limbs on the robot.'}</small>
            </div>
            <label class="switch">
              <input type="checkbox" data-pose-release-mode ${d.releaseMode ? 'checked' : ''} ${off || isPlaying ? 'disabled' : ''} aria-label="Toggle Release selection mode">
              <span></span>
            </label>
          </div>
          <div class="pose-manual">
            <button class="button small${d.releaseMode && d.selected.length && !blocked && !isPlaying ? ' primary' : ''}" type="button" data-op="pose-release" ${off || isPlaying || !d.selected.length || blocked || !hasCommand(state.catalog, 'UnloadBusServoIDs', state.hardware) ? 'disabled' : ''}${blocked ? ` title="${esc(blocked)}"` : ''}>Release</button>
            <button class="button small" type="button" data-op="pose-hold" ${off || isPlaying || !d.selected.length || !hasCommand(state.catalog, 'HoldBusServoIDs', state.hardware) ? 'disabled' : ''}>Hold</button>
            <span class="mode-hint">${d.selected.length} selected</span>
            ${d.selected.length ? `<button class="text-button" type="button" data-op="pose-clear-selection" ${off}>Clear</button>` : ''}
          </div>
          ${selectedChips}
          ${blocked ? `<p class="status-message error" data-pose-release-blocked>${esc(blocked)}</p>` : ''}
          <p class="status-warning pose-compact-warning"><strong>Support the robot</strong> before releasing legs or whole body — torque is never released automatically.</p>
          ${config.mismatchIds.length ? `<p class="status-warning">The robot groups ID ${config.mismatchIds.join(', ')} differently from the Status page diagram. Pose Designer uses the robot's grouping.</p>` : ''}
          ${config.invalidIds.length ? `<p class="status-message error">The robot configuration has invalid limits for ID ${esc(config.invalidIds.join(', '))}; those servos are not editable.</p>` : ''}
        </div>
      </div>
      ${jointMoveTable(state, {
        context: 'pose-designer',
        servos: config.servos,
        viewFilter,
        jogMode: !!d.jogMode,
        pairMode: d.pairMode || 'off',
        selectable: true,
        selectedIds: d.selected,
        disabled: !!off,
        isPlaying,
        measured: d.measured,
        measuredAt: d.measuredAt,
        torque: d.torque,
        heldByButton: d.heldByButton,
        editingFrameLabel,
        editingValues: editingFrameObj ? d.editingDraft : null,
        failedIds: d.failedIds,
        failures: d.failures
      })}
    </section>`;
}

function timeline(state, d, off) {
  const { min, max } = d.config.duration, frames = d.project.frames;
  const none = d.selectedFrame < 0 ? 'disabled' : '';
  const isRunning = !!d.running;
  const previewOff = off || isRunning || !hasCommand(state.catalog, 'PreviewPose', state.hardware) ? 'disabled' : '';
  const playOff = off || isRunning || !d.savedName || d.dirty ? 'disabled' : '';
  const editingIndex = Number.isInteger(d.editingFrame) && frames[d.editingFrame] ? d.editingFrame : null;
  const rows = frames.map((frame, index) => {
    const problem = frameProblems(frame, d.config);
    const frameTitle = frame.label || `Frame ${index + 1}`;
    const isSelected = index === d.selectedFrame;
    const isEditing = index === editingIndex;
    return `<tr class="pose-frame-row${isSelected ? ' selected' : ''}${problem.errors.length ? ' invalid' : ''}" draggable="true" data-pose-frame-row="${index}" aria-selected="${isSelected}">
        <td class="pose-frame-order">
          <div class="pose-cell-flex">
            <span class="pose-drag-grip" title="Drag row to reorder" aria-hidden="true">⋮⋮</span>
            <span class="pose-frame-num mono">${index + 1}</span>
          </div>
        </td>
        <td class="pose-frame-name">
          <input class="pose-frame-label" type="text" maxlength="40" data-pose-frame-label="${index}" value="${esc(frame.label || '')}" placeholder="Frame ${index + 1}" aria-label="Name for frame ${index + 1}" ${off}>
        </td>
        <td><input class="pose-duration" type="number" data-pose-duration="${index}" min="${min}" max="${max}" step="10" value="${esc(show(frame.duration_ms))}" aria-label="Transition time into frame ${index + 1} (ms)" aria-invalid="${problem.errors.some(e => e.startsWith('Duration'))}" ${off}></td>
        <td class="pose-frame-actions">
          <div class="pose-cell-flex pose-cell-between">
            ${problem.errors.length ? `<small class="pose-error">${esc(problem.errors.join(' '))}</small>` : ''}
            <button class="button small pose-row-edit${isEditing ? ' primary' : ''}" type="button" data-op="pose-frame-edit" data-index="${index}" ${off} aria-expanded="${isEditing}" title="Edit servo positions for ${esc(frameTitle)}">${isEditing ? 'Editing' : 'Edit'}</button>
            <button class="text-button pose-row-preview" type="button" data-op="pose-frame-preview" data-index="${index}" ${previewOff} title="Preview ${esc(frameTitle)}" aria-label="Preview ${esc(frameTitle)}">▶</button>
          </div>
        </td>
      </tr>`;
  }).join('');
  return `<section class="panel pose-timeline">
      ${panelHead('Timeline', `duration_ms is the transition time into each frame (${min}–${max} ms). Total ${(totalDuration(d.project) / 1000).toFixed(1)} s.`)}
      <div class="pose-capture-row">
        <input class="pose-next-label" type="text" maxlength="40" data-pose-next-label value="${esc(d.nextFrameLabel || '')}" placeholder="Frame name (optional, default ${esc(nextDefaultFrameLabel(frames))})" aria-label="Optional frame name for next capture" autocomplete="off" ${off}>
        <button class="button small primary pose-capture-btn" type="button" data-op="pose-capture-frame" ${off || (!hasCommand(state.catalog, 'GetBusServosPulse', state.hardware) ? 'disabled' : '')}>+ Capture</button>
      </div>
      <div class="pose-timeline-primary">
        <div class="pose-timeline-edit-group">
          <button class="button small" type="button" data-op="pose-frame-duplicate" ${off || none}>Duplicate</button>
          <button class="button small" type="button" data-op="pose-frame-delete" ${off || none}>Delete</button>
          <button class="button small" type="button" data-op="pose-frame-zero" ${off} title="Add a Zero point frame without moving the robot (runs stand_slow when played)">Set zero point</button>
          <button class="button small" type="button" data-op="pose-stand-legs" ${off || !hasCommand(state.catalog, 'StandLegsOnly', state.hardware) ? 'disabled' : ''} title="Move only the legs to standing pose without moving arms (StandLegsOnly 2000 ms)">Stand object</button>
        </div>
        <button class="button small" type="button" data-op="pose-frames-clear" ${off || !frames.length ? 'disabled' : ''}>Clear</button>
      </div>
      ${frames.length ? `<div class="pose-table-wrap"><table class="pose-table pose-frames"><thead><tr><th>#</th><th>Frame</th><th>duration_ms</th><th>Edit</th></tr></thead><tbody>${rows}</tbody></table></div>`
        : '<div class="empty-state"><h3>No frames yet.</h3><p>Pose the robot by hand, optionally enter a frame name, then press <strong>+ Capture</strong>.</p></div>'}
      <div class="pose-frame-buttons pose-timeline-footer">
        <button class="button small pose-footer-btn" type="button" data-op="pose-save" aria-label="Save to robot" title="Save to robot" ${off}>${icon('save')} Save</button>
        <button class="button small primary pose-footer-btn" type="button" data-op="pose-play-all" ${playOff}>${isRunning && d.running?.kind === 'action' ? 'Playing…' : `${icon('play')} Play all`}</button>
        ${!d.savedName || d.dirty ? '<span class="mode-hint">Save first to enable Play all.</span>' : ''}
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
  return `<div class="pose-designer">
      <section class="panel pose-head">
        <div class="pose-head-top">
          ${panelHead('Pose Designer', 'Pose the robot by hand, capture frames, then save to Custom library.')}
          ${statusRow(state, d)}
        </div>
        ${toolbar(state, d, !!(blocker || busy))}
        ${message}
        ${library(d)}
      </section>
      ${unavailable || (d.config ? `<div class="pose-columns">${joints(state, d, off)}${timeline(state, d, off)}</div>` : '')}
    </div>`;
}
