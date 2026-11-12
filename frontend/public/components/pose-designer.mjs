// Actions & dance → Pose Designer layout (HTML only). Logic: controls/pose-designer.mjs.
// Buttons use data-op="pose-…"; inputs use data-pose-… attributes. app.js wires both.
// No inline style="" attributes: the page's Content-Security-Policy blocks them.
import { esc, hasCommand } from '../ui-core.mjs';
import { ready, panelHead, tag } from '../shared/view-helpers.mjs';
import { BODY_GROUPS } from '../shared/servo-joints.mjs';
import { freshDesigner, designerBlocker, torqueSummary, frameProblems, pulseError, totalDuration, DEMO_TEXT, releaseBlocker } from '../controls/pose-designer.mjs';

const pad = id => String(id).padStart(2, '0');
const PHASE = { idle: ['Not read', 'neutral'], loading: ['Reading…', 'neutral'], ready: ['API ready', 'green'], unsupported: ['Unsupported', ''], offline: ['Offline', 'neutral'], error: ['Error', ''] };
const ACTIVITY = { saving: 'Saving…', loading: 'Loading…', preview: 'Sending preview…', playing: 'Starting playback…', capturing: 'Capturing…', releasing: 'Releasing…', holding: 'Holding…', stopping: 'Stopping…' };
const TORQUE = { released: ['Released', ''], held: ['Held', 'green'], unknown: ['Unknown', 'neutral'] };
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
  const stopOff = !ready(state) || state.demo || !hasCommand(state.catalog, 'StopUserAction', state.hardware) ? 'disabled' : '';
  const standOff = !ready(state) || state.demo || !hasCommand(state.catalog, 'StopUserActionAndStand', state.hardware) ? 'disabled' : '';
  const playOff = blocked || !d.savedName || d.dirty ? 'disabled' : '';
  return `<div class="pose-toolbar">
      <label class="pose-name field">Action name<input id="pose-action-name" data-pose-name value="${esc(d.project.name)}" maxlength="64" pattern="[A-Za-z0-9_\-]+" placeholder="my_first_action" autocomplete="off" ${off}></label>
      <div class="pose-toolbar-buttons">
        <button class="button small" type="button" data-op="pose-new" ${off}>New</button>
        <button class="button small" type="button" data-op="pose-load" aria-expanded="${d.libraryOpen}" ${off}>Load</button>
        <button class="button small primary" type="button" data-op="pose-save" ${off}>Save to robot</button>
        <button class="button small" type="button" data-op="pose-save-as" ${off}>Save as</button>
        <button class="button small" type="button" data-op="pose-play" ${playOff} title="Plays the saved copy once (repeat = 1)">Play once</button>
        <button class="button small" type="button" data-op="pose-stop" ${stopOff}>Stop</button>
        <button class="button small" type="button" data-op="pose-stop-stand" ${standOff}>Stop &amp; stand</button>
      </div>
      <p class="mode-hint">${d.savedName ? `On the robot as <strong>${esc(d.savedName)}</strong>${d.dirty ? ' — unsaved changes in this browser.' : '.'}` : 'Not saved on the robot yet.'} Play once always plays the saved copy, one time.</p>
    </div>`;
}

function library(d) {
  if (!d.libraryOpen) return '';
  const rows = d.actions?.length ? `<ul class="pose-library-list">${d.actions.map(action => `<li${action.name === d.savedName ? ' class="current"' : ''}>
      <span><strong>${esc(action.name)}</strong>${action.frames !== null ? ` <small>${action.frames} frame${action.frames === 1 ? '' : 's'}</small>` : ''}${action.modified ? ` <small>${esc(action.modified)}</small>` : ''}</span>
      <span class="pose-library-buttons">
        <button class="button small" type="button" data-op="pose-open" data-name="${esc(action.name)}">Open</button>
        <button class="button small" type="button" data-op="pose-rename" data-name="${esc(action.name)}">Rename</button>
        <button class="button small" type="button" data-op="pose-delete" data-name="${esc(action.name)}">Delete</button>
      </span></li>`).join('')}</ul>`
    : d.actionsLoading ? '<p class="mode-hint">Reading saved actions…</p>'
    : d.actions ? '<p class="mode-hint">No user actions are saved on the robot yet.</p>' : '';
  return `<section class="pose-library" aria-label="Saved user actions">
      <div class="pose-section-head"><h3>Saved on the robot</h3><button class="button small" type="button" data-op="pose-library-refresh">Refresh</button></div>
      ${d.actionsError ? `<p class="status-message error">${esc(d.actionsError)}</p>` : ''}${rows}
    </section>`;
}

function selector(d, off) {
  const groups = [{ id: 'all', label: 'All body' }, ...BODY_GROUPS];
  return `<div class="pose-groups" role="group" aria-label="Select joints">${groups.map(g =>
    `<button class="button small${d.group === g.id ? ' selected' : ''}" type="button" data-op="pose-group" data-group="${g.id}" aria-pressed="${d.group === g.id}" ${off}>${esc(g.label)}</button>`).join('')}
    <span class="mode-hint">${d.selected.length} selected${d.group === 'custom' ? ' (individual)' : ''}</span></div>`;
}

function jointRow(state, d, servo, off) {
  const value = d.draft[servo.id];
  const frame = d.project.frames[d.selectedFrame];
  const frameValue = frame?.servos?.[servo.id];
  const measured = d.measured[servo.id] ?? state.positions?.[servo.id - 1];
  const invalid = value !== undefined && pulseError(servo, value);
  const failed = d.failedIds.includes(servo.id);
  const reason = d.failures.find(f => f.id === servo.id)?.reason;
  const [torqueText, torqueTone] = TORQUE[d.torque[servo.id]] || ['—', 'neutral'];
  const slider = Number.isFinite(value) ? Math.max(servo.min, Math.min(servo.max, value)) : Number.isFinite(frameValue) ? frameValue : Math.round((servo.min + servo.max) / 2);
  return `<tr class="${[failed && 'failed', invalid && 'invalid', d.selected.includes(servo.id) && 'chosen'].filter(Boolean).join(' ')}">
      <td><input type="checkbox" data-pose-servo="${servo.id}" ${d.selected.includes(servo.id) ? 'checked' : ''} aria-label="Select ${esc(servo.name)} (ID ${servo.id})" ${off}></td>
      <td><strong>${esc(servo.name)}</strong>${failed ? `<small class="pose-error">Failed${reason ? `: ${esc(reason)}` : ''}</small>` : ''}</td>
      <td class="mono">ID ${pad(servo.id)}</td>
      <td>${tag(torqueText, torqueTone)}</td>
      <td class="mono">${Number.isFinite(measured) ? measured : '—'}</td>
      <td><input class="pose-pulse" type="number" id="pose-pulse-${servo.id}" data-pose-pulse="${servo.id}" min="${servo.min}" max="${servo.max}" step="1" value="${esc(show(value))}" aria-label="Pulse for ID ${servo.id}" aria-invalid="${!!invalid}" ${off}></td>
      <td><input class="pose-slider" type="range" data-pose-slider="${servo.id}" min="${servo.min}" max="${servo.max}" step="1" value="${slider}" aria-label="Pulse slider for ID ${servo.id}" ${off}></td>
      <td class="mono muted">${servo.min}–${servo.max}</td>
      <td class="mono">${Number.isFinite(frameValue) ? frameValue : '—'} <button class="text-button" type="button" data-op="pose-restore" data-id="${servo.id}" ${off || frameValue === undefined ? 'disabled' : ''} aria-label="Restore ID ${servo.id} from the selected frame">Restore</button></td>
    </tr>`;
}

function joints(state, d, off) {
  const config = d.config;
  const groups = [...BODY_GROUPS.map(g => ({ ...g, servos: config.servos.filter(s => s.group === g.id) })),
    { id: 'other', label: 'Other joints', servos: config.servos.filter(s => !BODY_GROUPS.some(g => g.id === s.group)) }].filter(g => g.servos.length);
  const capture = !hasCommand(state.catalog, 'GetBusServosPulse', state.hardware) ? 'disabled' : '';
  const blocked = d.selected.length ? releaseBlocker(d) : '';
  const mapping = config.mappingVerified ? '' : `<p class="status-warning" role="alert" data-pose-mapping="unverified"><strong>Joint mapping not verified.</strong> ${esc(config.mappingNotice || 'The robot reports that its servo ID to body-part mapping has not been verified. Joint names and groups may not match the real robot.')}${config.groupTorqueRelease ? '' : ' Group buttons only select joints for editing; to release torque, tick the exact servo IDs individually.'}</p>`;
  return `<section class="panel pose-joints">
      ${panelHead('Joints', 'Select joints, release them, pose the robot by hand, capture, then hold.')}
      ${mapping}
      ${selector(d, off)}
      <div class="pose-manual">
        <button class="button small" type="button" data-op="pose-release" ${off || !d.selected.length || blocked || !hasCommand(state.catalog, 'UnloadBusServoIDs', state.hardware) ? 'disabled' : ''}${blocked ? ` title="${esc(blocked)}"` : ''}>Release selected joints</button>
        <button class="button small primary" type="button" data-op="pose-capture" ${off || capture}>Capture current pose</button>
        <button class="button small" type="button" data-op="pose-hold" ${off || !d.selected.length || !hasCommand(state.catalog, 'HoldBusServoIDs', state.hardware) ? 'disabled' : ''}>Hold selected joints</button>
      </div>
      ${blocked ? `<p class="status-message error" data-pose-release-blocked>${esc(blocked)}</p>` : ''}
      <p class="status-warning"><strong>Support the robot.</strong> Releasing a leg or the whole body makes the robot go limp; it asks you to confirm it is held or on a stand. Torque is never released automatically. Held / released shows what was requested — the robot does not report torque back.</p>
      ${config.mismatchIds.length ? `<p class="status-warning">The robot groups ID ${config.mismatchIds.join(', ')} differently from the Status page diagram. Pose Designer uses the robot's grouping.</p>` : ''}
      ${config.invalidIds.length ? `<p class="status-message error">The robot configuration has invalid limits for ID ${esc(config.invalidIds.join(', '))}; those servos are not editable.</p>` : ''}
      <div class="pose-table-wrap"><table class="pose-table">
        <thead><tr><th>Pick</th><th>Joint</th><th>Servo</th><th>Torque</th><th>Measured</th><th>Pulse</th><th>Adjust</th><th>Limits</th><th>Frame value</th></tr></thead>
        ${groups.map(g => `<tbody><tr class="pose-group-row"><th colspan="9">${esc(g.label)}</th></tr>${g.servos.map(s => jointRow(state, d, s, off)).join('')}</tbody>`).join('')}
      </table></div>
      <div class="pose-editor-buttons">
        <button class="button small" type="button" data-op="pose-apply-frame" ${off || d.selectedFrame < 0 ? 'disabled' : ''}>Apply to selected frame</button>
        <button class="button small" type="button" data-op="pose-add-frame" ${off}>Add frame</button>
        <span class="mode-hint">Measured = last position read (capture or live readback). Editor values are sent only by Preview or Save.</span>
      </div>
    </section>`;
}

// Visual timeline (redesign): one block per frame, its width follows its duration
// (bucketed classes span-1 … span-12, because the page's CSP blocks inline styles).
function frameStrip(d) {
  const frames = d.project.frames;
  const blocks = frames.map((frame, index) => {
    const ms = Number(frame.duration_ms);
    const span = Number.isFinite(ms) ? Math.max(1, Math.min(12, Math.round(ms / 250))) : 1;
    return `<button type="button" class="pose-strip-frame span-${span}${index === d.selectedFrame ? ' selected' : ''}" data-op="pose-frame-select" data-index="${index}" aria-pressed="${index === d.selectedFrame}" aria-label="Frame ${index + 1}, ${esc(show(frame.duration_ms) || '?')} ms"><strong>F${index + 1}</strong><small class="mono">${esc(show(frame.duration_ms) || '?')} ms</small></button>`;
  }).join('');
  return `<div class="pose-strip" role="group" aria-label="Timeline: frame lengths">${blocks}</div><div class="pose-strip-meta mono">${frames.length} frame(s) · ${(totalDuration(d.project) / 1000).toFixed(1)} s</div>`;
}

function timeline(state, d, off) {
  const { min, max } = d.config.duration, frames = d.project.frames, selected = frames[d.selectedFrame];
  const none = d.selectedFrame < 0 ? 'disabled' : '';
  const rows = frames.map((frame, index) => {
    const problem = frameProblems(frame, d.config);
    return `<tr class="${index === d.selectedFrame ? 'selected' : ''}${problem.errors.length ? ' invalid' : ''}">
        <td><button class="text-button" type="button" data-op="pose-frame-select" data-index="${index}" aria-pressed="${index === d.selectedFrame}">Frame ${index + 1}</button></td>
        <td><input class="pose-duration" type="number" data-pose-duration="${index}" min="${min}" max="${max}" step="10" value="${esc(show(frame.duration_ms))}" aria-label="Transition time into frame ${index + 1} (ms)" aria-invalid="${problem.errors.some(e => e.startsWith('Duration'))}" ${off}></td>
        <td class="mono">${Object.keys(frame.servos).length}</td>
        <td>${problem.errors.length ? `<small class="pose-error">${esc(problem.errors.join(' '))}</small>` : tag('Ready', 'green')}</td>
      </tr>`;
  }).join('');
  return `<section class="panel pose-timeline">
      ${panelHead('Timeline', `duration_ms is the transition time into each frame (${min}–${max} ms). Total ${(totalDuration(d.project) / 1000).toFixed(1)} s.`)}
      <div class="pose-frame-buttons">
        <button class="button small" type="button" data-op="pose-add-frame" ${off}>Add frame</button>
        <button class="button small" type="button" data-op="pose-capture-frame" ${off || (!hasCommand(state.catalog, 'GetBusServosPulse', state.hardware) ? 'disabled' : '')}>Capture as new frame</button>
        <button class="button small" type="button" data-op="pose-frame-duplicate" ${off || none}>Duplicate</button>
        <button class="button small" type="button" data-op="pose-frame-delete" ${off || none}>Delete</button>
        <button class="button small" type="button" data-op="pose-frame-up" ${off || none || (d.selectedFrame === 0 ? 'disabled' : '')} aria-label="Move selected frame up">Move up</button>
        <button class="button small" type="button" data-op="pose-frame-down" ${off || none || (d.selectedFrame === frames.length - 1 ? 'disabled' : '')} aria-label="Move selected frame down">Move down</button>
      </div>
      ${frames.length ? frameStrip(d) : ''}
      ${frames.length ? `<div class="pose-table-wrap"><table class="pose-table pose-frames"><thead><tr><th>Frame</th><th>duration_ms</th><th>Servos</th><th>Check</th></tr></thead><tbody>${rows}</tbody></table></div>`
        : '<div class="empty-state"><h3>No frames yet.</h3><p>Capture the current pose, or capture straight into a new frame.</p></div>'}
      <div class="pose-frame-buttons">
        <button class="button small primary" type="button" data-op="pose-preview" ${off || none || !hasCommand(state.catalog, 'PreviewPose', state.hardware) ? 'disabled' : ''}>Preview selected frame</button>
        <button class="button small" type="button" data-op="pose-play-all" ${off || !d.savedName || d.dirty ? 'disabled' : ''}>Play all once</button>
        <span class="mode-hint">${selected ? `Frame ${d.selectedFrame + 1} selected: the robot moves there in ${esc(show(selected.duration_ms) || '?')} ms.` : 'Select a frame to preview it.'} Play all plays the saved copy once.</span>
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
        ${panelHead('Pose Designer', 'Pose the robot by hand, capture frames, then save and play them once.')}
        ${statusRow(state, d)}
        ${toolbar(state, d, !!(blocker || busy))}
        ${message}
        ${library(d)}
      </section>
      ${unavailable || (d.config ? `<div class="pose-columns">${joints(state, d, off)}${timeline(state, d, off)}</div>` : '')}
    </div>`;
}
