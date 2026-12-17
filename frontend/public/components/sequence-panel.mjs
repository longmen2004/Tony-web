// Actions → Library side panel: the Sequence (controls/sequence.mjs). HTML only;
// drag-and-drop and data-op clicks are handled in app.js. Order changes support both
// drag-and-drop and Up/Down buttons (keyboard friendly).
import { esc, icon } from '../ui-core.mjs';
import { ready, panelHead, tag } from '../shared/view-helpers.mjs';
import { MAX_STEPS, MAX_TIMES, resolveSteps } from '../controls/sequence.mjs';

export function sequencePanel(state, records) {
  const steps = state.sequence || [];
  const resolved = resolveSteps(steps, records);
  const off = !ready(state) || state.busy;
  const full = steps.length >= MAX_STEPS;
  const rows = steps.map((step, index) => {
    const record = records.find(r => r.id === step.id);
    const label = record?.name || step.id;
    return `<li class="sequence-step" draggable="true" data-seq-step-index="${index}">
      <span class="sequence-num mono" title="Drag to reorder">${index + 1}</span>
      <span class="sequence-name">${esc(label)}</span>
      <span class="sequence-stepper">
        <button class="icon-button small" type="button" data-op="seq-dec" data-index="${index}" aria-label="Decrease repetitions for ${esc(label)}" ${step.times <= 1 ? 'disabled' : ''}>−</button>
        <span class="sequence-times mono" data-sequence-times="${index}">×${step.times}</span>
        <button class="icon-button small" type="button" data-op="seq-inc" data-index="${index}" aria-label="Increase repetitions for ${esc(label)}" ${step.times >= MAX_TIMES ? 'disabled' : ''}>+</button>
      </span>
      <button class="icon-button small" type="button" data-op="seq-remove" data-index="${index}" aria-label="Remove ${esc(label)}">×</button>
    </li>`;
  }).join('');
  return `<section class="panel sequence-panel" data-seq-dropzone>
    ${panelHead('Sequence', 'Drag action cards here to play them in a row.', tag(`${steps.length} / ${MAX_STEPS}`, 'neutral'))}
    <div class="sequence-dropzone${steps.length ? ' has-steps' : ''}${full ? ' is-full' : ''}" data-seq-dropzone>
      ${steps.length ? `<ol class="sequence-list">${rows}</ol><p class="sequence-drop-hint">${full ? `Sequence full (${MAX_STEPS} / ${MAX_STEPS}).` : 'Drop another action card here to add it.'}</p>`
        : `<p class="quiet-empty sequence-drop-empty">Drag an action card here (such as Say hello or A small step) to add it.</p>`}
    </div>
    <div class="button-pair">
      <button class="button primary" type="button" data-op="seq-run" ${off || !resolved.length ? 'disabled' : ''}>${icon('play')} Run sequence</button>
      <button class="button" type="button" data-op="seq-clear" ${!steps.length ? 'disabled' : ''}>Clear</button>
    </div>
    <p class="inline-note">Each step plays, then the robot stands, then the next step starts. STOP cancels the remaining steps. Saved in this browser only.</p>
  </section>`;
}
