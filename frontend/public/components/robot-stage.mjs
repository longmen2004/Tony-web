// Robot card with the reference illustration, shown on the Dashboard.
// state contains the current robot readings and UI selections from app.js.
// These functions return HTML only. Button data-op values are handled in app.js.

import { icon, esc, format } from '../ui-core.mjs';
import { ready } from '../shared/view-helpers.mjs';

export function robotStage(state, compact = false) {
  const status = state.demo ? 'DEMO MODEL' : ready(state) ? 'CONNECTED' : 'PREVIEW MODEL';
  return `<section class="robot-stage ${compact ? 'compact-stage' : ''}" aria-label="Robot reference illustration">
    <div class="stage-top">
      <div><h2>${esc(state.robot?.model || 'RCSA Humanoid')}</h2><p>${esc(state.demo ? 'Demo robot · simulated data' : state.robot?.ip || 'Connect a robot to see live values')}</p></div>
      <span class="stage-live"><span class="status-dot ${state.demo ? 'demo' : ready(state) ? 'online' : ''}"></span>${status}</span>
    </div>
    <div class="stage-figure">
      <img class="robot-model ${state.modelView === 'angle' ? 'angled' : ''}" src="/robot-studio.svg" alt="Illustrated RCSA humanoid robot with a white shell and orange joints. Reference model, not live pose.">
      ${compact ? '' : `<div class="stage-readings">
        <button class="model-callout callout-shoulder" data-op="servo-focus" data-id="1"><small>SERVO 01</small><b>${format(state.positions[0], 0)} <em>ticks</em></b></button>
        <button class="model-callout callout-knee" data-op="servo-focus" data-id="9"><small>SERVO 09</small><b>${format(state.positions[8], 0)} <em>ticks</em></b></button>
      </div>`}
      <div class="stage-tools">
        <button class="stage-tool ${state.modelView !== 'angle' ? 'selected' : ''}" data-op="model-front" aria-label="Front view" title="Front view">${icon('servo')}</button>
        <button class="stage-tool ${state.modelView === 'angle' ? 'selected' : ''}" data-op="model-angle" aria-label="Angled illustration" title="Angled illustration">${icon('imu')}</button>
        <button class="stage-tool" data-op="refresh" aria-label="Refresh telemetry" title="Refresh telemetry">${icon('refresh')}</button>
      </div>
    </div>
    <div class="stage-caption">Reference model · not the live pose</div>
  </section>`;
}
