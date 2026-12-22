// Shared Move Joints component: interactive sliders + fine −/+ step buttons for ID 01–16.
// Reused in TWO places without duplicating markup or logic:
//   1. Diagnostics -> Joint Test (/status/joint-test) for hardware checkout & tuning
//   2. Actions -> Pose Designer -> Move joints tab (next to Release mode) so users can
//      fine-tune joints before pressing + Capture
// Strict CSP: zero inline style="" attributes.
import { esc, hasCommand, servoNames } from '../ui-core.mjs';
import { tag } from '../shared/view-helpers.mjs';
import { BODY_GROUPS } from '../shared/servo-joints.mjs';
import { JOG_STEP } from '../controls/pose-designer.mjs';

const pad = id => String(id).padStart(2, '0');
const TORQUE = { released: ['Released', 'amber'], held: ['Holding', 'green'] };

// Default servo list when Pose Designer config is not loaded (e.g. Diagnostics -> Joint Test).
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
    const hw = state.hardware?.servos?.[id];
    const min = Number.isFinite(hw?.limit_min) ? hw.limit_min : 0;
    const max = Number.isFinite(hw?.limit_max) ? hw.limit_max : 1000;
    return { id, name: servoNames[i] || `Servo ${id}`, group: DEFAULT_GROUP_BY_ID(id), min, max };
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

/**
 * Shared Move Joints table (filter pills + Move joints ON/OFF toggle + sliders + −/+ buttons).
 *
 * @param {object} state
 * @param {object} opts
 * @param {'pose-designer'|'diagnostics'} opts.context
 * @param {Array}   [opts.servos]         Servo metadata list
 * @param {string}  [opts.viewFilter]     'all' | 'left_leg' | 'right_leg' | 'left_arm' | 'right_arm'
 * @param {boolean} [opts.jogMode]        Whether live servo movement is unlocked
 * @param {boolean} [opts.disabled]       Global disabled state (offline/busy/playing)
 * @param {boolean} [opts.isPlaying]      Locked while playback is running
 * @param {object}  [opts.measured]       Map of id -> last measured tick
 * @param {number}  [opts.measuredAt]     Timestamp of measured map
 * @param {object}  [opts.torque]         Map of id -> 'released'|'held'
 * @param {Array}   [opts.failedIds]      Failed servo IDs
 * @param {Array}   [opts.failures]       Failure details [{ id, reason }]
 */
export function jointMoveTable(state, opts = {}) {
  const context = opts.context || 'diagnostics';
  const isPose = context === 'pose-designer';
  const servos = Array.isArray(opts.servos) && opts.servos.length ? opts.servos : defaultServosFor(state);
  const viewFilter = opts.viewFilter || 'all';
  const jogMode = !!opts.jogMode;
  const off = opts.disabled ? 'disabled' : '';
  const isPlaying = !!opts.isPlaying;
  const canSetPulse = state.demo || hasCommand(state.catalog || [], 'SetBusServoPulse', state.hardware);

  const filterOp = isPose ? 'pose-view-filter' : 'joint-test-filter';
  const stepOp = isPose ? 'pose-nudge' : 'joint-test-step';
  const toggleAttr = isPose ? 'data-pose-jog-mode' : 'data-joint-test-jog';
  const filters = [{ id: 'all', label: 'All joints' }, ...BODY_GROUPS];

  const allGroups = [
    ...BODY_GROUPS.map(g => ({ ...g, servos: servos.filter(s => s.group === g.id) })),
    { id: 'other', label: 'Other joints', servos: servos.filter(s => !BODY_GROUPS.some(g => g.id === s.group)) }
  ].filter(g => g.servos.length);
  const groups = viewFilter === 'all' ? allGroups : allGroups.filter(g => g.id === viewFilter);

  const rowsFor = servo => {
    const measured = readMeasured(state, servo.id, opts.measured, opts.measuredAt);
    const hw = state.hardware?.servos?.[servo.id];
    const min = Number.isFinite(hw?.limit_min) ? Math.max(servo.min ?? 0, hw.limit_min) : (servo.min ?? 0);
    const max = Number.isFinite(hw?.limit_max) ? Math.min(servo.max ?? 1000, hw.limit_max) : (servo.max ?? 1000);
    const hasReading = Number.isFinite(measured);
    const rounded = hasReading ? Math.round(measured) : NaN;
    const measuredOut = hasReading && (measured < min || measured > max);
    const pct = hasReading ? Math.max(0, Math.min(1, (measured - min) / Math.max(1, max - min))) : 0.5;
    const nearLimit = hasReading && !measuredOut && (pct <= 0.1 || pct >= 0.9);
    const canMove = !off && !isPlaying && jogMode && hasReading && !measuredOut && canSetPulse;
    const minusOff = !canMove || rounded <= min;
    const plusOff = !canMove || rounded >= max;
    const sliderVal = hasReading ? Math.max(min, Math.min(max, rounded)) : Math.round((min + max) / 2);
    const minusTarget = hasReading ? Math.max(min, rounded - JOG_STEP) : min;
    const plusTarget = hasReading ? Math.min(max, rounded + JOG_STEP) : max;
    const minusTitle = !jogMode ? 'Turn Move joints ON first' : measuredOut ? `Out of range (${min}–${max})` : !hasReading ? 'Waiting for live reading' : rounded <= min ? `At minimum limit (${min})` : `Hold or click to move ID ${servo.id} to ${minusTarget}`;
    const plusTitle = !jogMode ? 'Turn Move joints ON first' : measuredOut ? `Out of range (${min}–${max})` : !hasReading ? 'Waiting for live reading' : rounded >= max ? `At maximum limit (${max})` : `Hold or click to move ID ${servo.id} to ${plusTarget}`;
    const failed = (opts.failedIds || []).includes(servo.id);
    const reason = (opts.failures || []).find(f => f.id === servo.id)?.reason;
    const torqueTag = opts.torque && TORQUE[opts.torque[servo.id]] ? tag(...TORQUE[opts.torque[servo.id]]) : '';

    return `<tr class="${[failed && 'failed', measuredOut && 'invalid'].filter(Boolean).join(' ')}" data-pose-joint-row="${servo.id}">
      <td class="pose-col-joint">
        <div class="pose-joint-meta">
          <strong>${esc(servo.name)}</strong>
          <span class="pose-joint-sub"><span class="mono muted">ID ${pad(servo.id)}</span>${torqueTag ? ` ${torqueTag}` : ''}</span>
        </div>
        ${failed ? `<small class="pose-error">Failed${reason ? `: ${esc(reason)}` : ''}</small>` : ''}
        ${measuredOut ? `<small class="pose-error">Out of limit (${min}–${max}) — locked</small>` : ''}
      </td>
      <td class="mono pose-col-measured">
        <div class="jm-control-row">
          <button class="button small pose-step-btn" type="button" data-op="${stepOp}" data-id="${servo.id}" data-delta="-${JOG_STEP}" data-pose-step-dec="${servo.id}" ${minusOff ? 'disabled' : ''} aria-label="Decrease ${esc(servo.name)} (ID ${servo.id}) by ${JOG_STEP}" title="${esc(minusTitle)}">−</button>
          <input class="jm-slider" type="range" min="${min}" max="${max}" step="1" value="${sliderVal}" data-joint-move-slider="${servo.id}" data-joint-move-context="${context}" ${!canMove ? 'disabled' : ''} aria-label="Move ${esc(servo.name)} (ID ${servo.id})">
          <button class="button small pose-step-btn" type="button" data-op="${stepOp}" data-id="${servo.id}" data-delta="${JOG_STEP}" data-pose-step-inc="${servo.id}" ${plusOff ? 'disabled' : ''} aria-label="Increase ${esc(servo.name)} (ID ${servo.id}) by ${JOG_STEP}" title="${esc(plusTitle)}">+</button>
          <span class="pose-measured-val ov-num${measuredOut ? ' out-of-range' : nearLimit ? ' near-limit' : ''}" data-pose-measured="${servo.id}" data-min="${min}" data-max="${max}">${hasReading ? rounded : '—'}</span>
          <span class="mono muted pose-limits">${min}–${max}</span>
        </div>
      </td>
    </tr>`;
  };

  return `<div class="jm-shared" data-joint-move-table="${context}">
    <div class="pose-table-toolbar">
      <div class="pose-view-filter" role="group" aria-label="Filter visible joints"><span class="pose-bar-label">Show:</span>${filters.map(g =>
        `<button class="pose-filter-pill${viewFilter === g.id ? ' active' : ''}" type="button" data-op="${filterOp}" data-view-filter="${g.id}" aria-pressed="${viewFilter === g.id}" ${off}>${esc(g.label)}</button>`).join('')}</div>
      <div class="pose-jog-toggle">
        <strong>Move joints</strong>
        <label class="switch">
          <input type="checkbox" ${toggleAttr} ${jogMode ? 'checked' : ''} ${off || isPlaying || !canSetPulse ? 'disabled' : ''} aria-label="Toggle Move joints mode">
          <span></span>
        </label>
      </div>
    </div>
    <div class="pose-table-wrap"><table class="pose-table jm-table">
      <thead><tr><th>Joint</th><th>Adjust (slider · −/+ · live ticks)</th></tr></thead>
      ${groups.map(g => `<tbody><tr class="pose-group-row"><th colspan="2">${esc(g.label)}</th></tr>${g.servos.map(rowsFor).join('')}</tbody>`).join('')}
    </table></div>
  </div>`;
}
