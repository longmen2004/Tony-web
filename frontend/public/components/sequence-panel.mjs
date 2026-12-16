// Actions → Library side panel: the Sequence (controls/sequence.mjs). HTML only;
// data-op clicks are handled in app.js. Order changes use Up/Down buttons (keyboard friendly).
import { esc, icon } from '../ui-core.mjs';
import { ready, panelHead, tag } from '../shared/view-helpers.mjs';
import { MAX_STEPS, MAX_TIMES, resolveSteps } from '../controls/sequence.mjs';

export function sequencePanel(state, records) {
  const steps = state.sequence || [];
  const resolved = resolveSteps(steps, records);
  const off = !ready(state) || state.busy;
  const rows = steps.map((step, index) => {
    const record = records.find(r => r.id === step.id);
    const isUserAction = record?.kind === 'user-action';
    return `<li class="sequence-step">
      <span class="sequence-num mono">${index + 1}</span>
      <span class="sequence-name">${esc(record?.name || step.id)}</span>
      ${isUserAction
        ? `<span class="sequence-times mono" title="Pose Designer actions play once per step">×1</span>`
        : `<label class="sequence-times"><span class="sr-only">Repetitions for ${esc(record?.name || step.id)}</span>×<input type="number" min="1" max="${MAX_TIMES}" value="${step.times}" data-sequence-times="${index}"></label>`}
      <span class="sequence-tools">
        <button class="icon-button small" type="button" data-op="seq-up" data-index="${index}" aria-label="Move ${esc(record?.name || step.id)} up" ${index === 0 ? 'disabled' : ''}>↑</button>
        <button class="icon-button small" type="button" data-op="seq-down" data-index="${index}" aria-label="Move ${esc(record?.name || step.id)} down" ${index === steps.length - 1 ? 'disabled' : ''}>↓</button>
        <button class="icon-button small" type="button" data-op="seq-remove" data-index="${index}" aria-label="Remove ${esc(record?.name || step.id)}">×</button>
      </span>
    </li>`;
  }).join('');
  return `<section class="panel sequence-panel">${panelHead('Sequence', 'Play several actions in a row, like a dance routine.', tag(`${steps.length} / ${MAX_STEPS}`, 'neutral'))}
    ${steps.length ? `<ol class="sequence-list">${rows}</ol>` : `<p class="quiet-empty">Press ${icon('plus')} on an action card to add it here.</p>`}
    <div class="button-pair">
      <button class="button primary" type="button" data-op="seq-run" ${off || !resolved.length ? 'disabled' : ''}>${icon('play')} Run sequence</button>
      <button class="button" type="button" data-op="seq-clear" ${!steps.length ? 'disabled' : ''}>Clear</button>
    </div>
    <p class="inline-note">Each step plays, then the robot stands, then the next step starts. STOP cancels the remaining steps. Saved in this browser only.</p>
  </section>`;
}
