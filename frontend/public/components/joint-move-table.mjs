// Shared Move Joints component: interactive sliders + fine −/+ step buttons + editable
// pulse input + Left↔Right paired movement for ID 01–16.
// Reused in TWO places without duplicating markup or logic:
//   1. Diagnostics -> Joint Test (/status/joint-test) for hardware checkout & tuning
//   2. Actions -> Pose Designer (unified with Release mode) so users can release/hold
//      specific IDs or fine-tune joints (single or paired) before pressing + Capture
// Strict CSP: zero inline style="" attributes.
import { esc, hasCommand, servoNames } from '../ui-core.mjs';
import { tag } from '../shared/view-helpers.mjs';
import { BODY_GROUPS, pairPartnerOf } from '../shared/servo-joints.mjs';
import { JOG_STEP } from '../controls/pose-designer.mjs';

const pad = id => String(id).padStart(2, '0');
const TORQUE = { released: ['Released', 'amber'], held: ['Holding', 'green'] };

const DEFAULT_GROUP_BY_ID = id => (
  id >= 1 && id <= 5 ? 'left_leg'
    : id >= 6 && id <= 8 ? 'left_arm'
      : id >= 9 && id <= 13 ? 'right_leg'
        : id >= 14 && id <= 16 ? 'right_arm'
          : 'other'
);

export function defaultServosFor(state) {
  const count = Number.isInteger(state.hardware?.servo_count) && state.hardware.servo_count > 0 ? state.hardware.servo_count : 16;
  return Array.from({ length: count }, (_, i) => {
    const id = i + 1;
    return { id, name: servoNames[i] || `Servo ${id}`, group: DEFAULT_GROUP_BY_ID(id), min: 0, max: 1000 };
  });
}

function readMeasured(state, id, measuredMap, measuredAt) {
  const statusPos = state.servoStatus?.byId?.[id]?.state === 'ok' ? state.servoStatus.byId[id].position : null;
  const live = Number.isFinite(state.positions?.[id - 1]) ? state.positions[id - 1] : statusPos;
  const captured = measuredMap?.[id];
  if ((state.positionsAt || 0) >= (measuredAt || 0) && Number.isFinite(live)) return live;
  if (Number.isFinite(captured)) return captured;
  return Number.isFinite(live) ? live : statusPos;
}

const PAIR_MODES = [
  { id: 'off', label: 'Single', title: 'Move one servo at a time' },
  { id: 'mirror', label: 'Pair: Mirror (±)', title: 'Move Left ↔ Right twin in opposite pulse direction (same physical motion, e.g. both knees squat together)' },
  { id: 'same', label: 'Pair: Same (+/+)', title: 'Move Left ↔ Right twin by the same pulse delta (+/+)' }
];

/**
 * Shared Move Joints table (filter pills + Pair mode + Read positions + Move joints ON/OFF
 * + sliders + −/+ buttons + editable pulse input).
 */
export function jointMoveTable(state, opts = {}) {
  const context = opts.context || 'diagnostics';
  const isPose = context === 'pose-designer';
  const servos = Array.isArray(opts.servos) && opts.servos.length ? opts.servos : defaultServosFor(state);
  const viewFilter = opts.viewFilter || 'all';
  const jogMode = !!opts.jogMode;
  const pairMode = opts.pairMode === 'mirror' || opts.pairMode === 'same' ? opts.pairMode : 'off';
  const selectable = !!opts.selectable;
  const selectedSet = new Set(opts.selectedIds || []);
  const off = opts.disabled ? 'disabled' : '';
  const isPlaying = !!opts.isPlaying;
  const editingLabel = opts.editingFrameLabel || '';
  const editingValues = opts.editingValues || null;
  const isEditingFrame = !!editingLabel && !!editingValues;
  const canSetPulse = state.demo || hasCommand(state.catalog || [], 'SetBusServoPulse', state.hardware);
  const canReadPulse = state.demo || hasCommand(state.catalog || [], 'GetBusServosPulse', state.hardware);

  const filterOp = isPose ? 'pose-view-filter' : 'joint-test-filter';
  const stepOp = isPose ? 'pose-nudge' : 'joint-test-step';
  const pairOp = isPose ? 'pose-pair-mode' : 'joint-test-pair-mode';
  const toggleAttr = isPose ? 'data-pose-jog-mode' : 'data-joint-test-jog';
  const filters = [{ id: 'all', label: 'All joints' }, ...BODY_GROUPS];
  const colSpan = selectable ? 3 : 2;

  const allGroups = [
    ...BODY_GROUPS.map(g => ({ ...g, servos: servos.filter(s => s.group === g.id) })),
    { id: 'other', label: 'Other joints', servos: servos.filter(s => !BODY_GROUPS.some(g => g.id === s.group)) }
  ].filter(g => g.servos.length);
  const groups = viewFilter === 'all' ? allGroups : allGroups.filter(g => g.id === viewFilter);

  const rowsFor = servo => {
    const measured = isEditingFrame ? editingValues[servo.id] : readMeasured(state, servo.id, opts.measured, opts.measuredAt);
    const min = 0;
    const max = 1000;
    const hasReading = Number.isFinite(measured);
    const rounded = hasReading ? Math.round(measured) : NaN;
    const measuredOut = hasReading && (measured < min || measured > max);
    const pct = hasReading ? Math.max(0, Math.min(1, (measured - min) / Math.max(1, max - min))) : 0.5;
    const nearLimit = hasReading && !measuredOut && (pct <= 0.1 || pct >= 0.9);
    const isChosen = selectable && selectedSet.has(servo.id);
    const pickedOk = !selectable || isChosen;
    const canMove = !off && !isPlaying && jogMode && pickedOk && hasReading && !measuredOut && (isEditingFrame || canSetPulse);
    const canType = !off && !isPlaying && jogMode && pickedOk && (isEditingFrame || canSetPulse);
    const minusOff = !canMove || rounded <= min;
    const plusOff = !canMove || rounded >= max;
    const sliderVal = hasReading ? Math.max(min, Math.min(max, rounded)) : Math.round((min + max) / 2);
    const minusTarget = hasReading ? Math.max(min, rounded - JOG_STEP) : min;
    const plusTarget = hasReading ? Math.min(max, rounded + JOG_STEP) : max;
    const minusTitle = !jogMode ? 'Turn Move joints ON first' : !pickedOk ? 'Tick Pick on this joint first' : measuredOut ? `Out of range (${min}–${max})` : !hasReading ? 'Waiting for reading' : rounded <= min ? `At minimum limit (${min})` : `Hold or click to move ID ${servo.id} to ${minusTarget}`;
    const plusTitle = !jogMode ? 'Turn Move joints ON first' : !pickedOk ? 'Tick Pick on this joint first' : measuredOut ? `Out of range (${min}–${max})` : !hasReading ? 'Waiting for reading' : rounded >= max ? `At maximum limit (${max})` : `Hold or click to move ID ${servo.id} to ${plusTarget}`;
    const failed = (opts.failedIds || []).includes(servo.id);
    const reason = (opts.failures || []).find(f => f.id === servo.id)?.reason;
    const isReleasedTag = !jogMode && opts.torque?.[servo.id] === 'released';
    const isHeldTag = !!opts.heldByButton?.[servo.id] && opts.torque?.[servo.id] === 'held';
    const torqueTag = isReleasedTag ? tag(...TORQUE.released) : isHeldTag ? tag(...TORQUE.held) : '';
    const partnerId = pairMode !== 'off' ? pairPartnerOf(servo.id) : null;
    const pairChip = partnerId ? `<span class="jm-pair-chip" title="Paired with ID ${pad(partnerId)} (${pairMode === 'mirror' ? 'mirror ±' : 'same +/+'})">↔ ID ${pad(partnerId)} ${pairMode === 'mirror' ? '±' : '+'}</span>` : '';

    return `<tr class="${[failed && 'failed', measuredOut && 'invalid', isChosen && 'chosen'].filter(Boolean).join(' ')}" data-pose-joint-row="${servo.id}">
      ${selectable ? `<td class="pose-col-pick"><input type="checkbox" data-pose-servo="${servo.id}" ${isChosen ? 'checked' : ''} aria-label="Select ${esc(servo.name)} (ID ${servo.id})" ${off}></td>` : ''}
      <td class="pose-col-joint">
        <div class="pose-joint-meta">
          <strong>${esc(servo.name)}</strong>
          <span class="pose-joint-sub"><span class="mono muted">ID ${pad(servo.id)}</span>${torqueTag ? ` ${torqueTag}` : ''}${pairChip}</span>
        </div>
        ${failed ? `<small class="pose-error">Failed${reason ? `: ${esc(reason)}` : ''}</small>` : ''}
        ${measuredOut ? `<small class="pose-error">Out of limit (${min}–${max}) — locked</small>` : ''}
      </td>
      <td class="mono pose-col-measured">
        <div class="jm-control-row">
          <button class="button small pose-step-btn" type="button" data-op="${stepOp}" data-id="${servo.id}" data-delta="-${JOG_STEP}" data-pose-step-dec="${servo.id}" ${minusOff ? 'disabled' : ''} aria-label="Decrease ${esc(servo.name)} (ID ${servo.id}) by ${JOG_STEP}" title="${esc(minusTitle)}">−</button>
          <input class="jm-slider" type="range" min="${min}" max="${max}" step="1" value="${sliderVal}" data-joint-move-slider="${servo.id}" data-joint-move-context="${context}" ${!canMove ? 'disabled' : ''} aria-label="Move ${esc(servo.name)} (ID ${servo.id})">
          <button class="button small pose-step-btn" type="button" data-op="${stepOp}" data-id="${servo.id}" data-delta="${JOG_STEP}" data-pose-step-inc="${servo.id}" ${plusOff ? 'disabled' : ''} aria-label="Increase ${esc(servo.name)} (ID ${servo.id}) by ${JOG_STEP}" title="${esc(plusTitle)}">+</button>
          <input class="jm-pulse-input ov-num${measuredOut ? ' out-of-range' : nearLimit ? ' near-limit' : ''}" type="number" min="${min}" max="${max}" step="1" value="${hasReading ? rounded : ''}" placeholder="—" data-joint-move-input="${servo.id}" data-joint-move-context="${context}" data-pose-measured="${servo.id}" data-min="${min}" data-max="${max}" ${!canType ? 'disabled' : ''} aria-label="Pulse value for ${esc(servo.name)} (ID ${servo.id})" title="${canType ? `Type pulse (${min}–${max}) and press Enter` : 'Turn Move joints ON to type a pulse'}">
          <span class="mono muted pose-limits">${min}–${max}</span>
        </div>
      </td>
    </tr>`;
  };

  return `<div class="jm-shared" data-joint-move-table="${context}">
    <div class="pose-table-toolbar">
      <div class="pose-view-filter" role="group" aria-label="Filter visible joints"><span class="pose-bar-label">Show:</span>${filters.map(g =>
        `<button class="pose-filter-pill${viewFilter === g.id ? ' active' : ''}" type="button" data-op="${filterOp}" data-view-filter="${g.id}" aria-pressed="${viewFilter === g.id}" ${off}>${esc(g.label)}</button>`).join('')}</div>
      <div class="jm-toolbar-actions">
        <div class="pose-jog-toggle">
          <strong>Move joints</strong>
          <label class="switch">
            <input type="checkbox" ${toggleAttr} ${jogMode ? 'checked' : ''} ${off || isPlaying || !canSetPulse ? 'disabled' : ''} aria-label="Toggle Move joints mode">
            <span></span>
          </label>
        </div>
      </div>
    </div>
    <div class="jm-pair-bar" role="group" aria-label="Paired servo movement">
      <span class="pose-bar-label">Pair L↔R:</span>
      <div class="jm-pair-pills">${PAIR_MODES.map(m =>
        `<button class="pose-filter-pill${pairMode === m.id ? ' active' : ''}" type="button" data-op="${pairOp}" data-pair-mode="${m.id}" aria-pressed="${pairMode === m.id}" title="${esc(m.title)}" ${off || isPlaying ? 'disabled' : ''}>${esc(m.label)}</button>`).join('')}
      </div>
      ${pairMode !== 'off' ? `<span class="mode-hint jm-pair-hint">${pairMode === 'mirror' ? 'Mirror (±): moving e.g. Left knee (ID 03) moves Right knee (ID 11) in opposite pulse sign for matching physical motion.' : 'Same (+/+): both Left and Right twin servos move by the exact same pulse delta.'}</span>` : ''}
    </div>
    ${isEditingFrame ? `<div class="pose-edit-banner" role="status"><strong>Editing: ${esc(editingLabel)}</strong><span class="mode-hint">Use Release mode (pose by hand) or Move joints below, then press Save or Cancel.</span></div>` : ''}
    <div class="pose-table-wrap"><table class="pose-table jm-table">
      <thead><tr>${selectable ? '<th>Pick</th>' : ''}<th>Joint</th><th>Adjust (slider · −/+ · pulse)</th></tr></thead>
      ${groups.map(g => {
        const groupAll = selectable && g.servos.length > 0 && g.servos.every(s => selectedSet.has(s.id));
        const header = selectable
          ? `<label class="pose-group-pick"><span>${esc(g.label)}</span><small class="pose-group-all-tag">All</small><input type="checkbox" data-pose-group-all="${esc(g.id)}" ${groupAll ? 'checked' : ''} ${off} aria-label="Select all ${esc(g.label)} joints"></label>`
          : esc(g.label);
        return `<tbody><tr class="pose-group-row"><th colspan="${colSpan}">${header}</th></tr>${g.servos.map(rowsFor).join('')}</tbody>`;
      }).join('')}
    </table></div>
    ${isEditingFrame ? `<div class="pose-edit-footer"><button class="button primary" type="button" data-op="pose-frame-edit-save" ${off}>Save</button><button class="button" type="button" data-op="pose-frame-edit-cancel" ${off}>Cancel</button></div>` : ''}
  </div>`;
}
