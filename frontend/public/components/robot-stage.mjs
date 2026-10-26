// Reusable robot illustration, shown on Overview and Control.
// state contains the current robot readings and UI selections from app.js.
// These functions return HTML only. Button data-op values are handled in app.js.

import { icon, format } from '../ui-core.mjs';
import { ready } from '../shared/view-helpers.mjs';

export function robotStage(state, compact = false) {
  return `<section class="robot-stage ${compact ? 'compact-stage' : ''}" aria-label="Robot reference illustration">
    <div class="stage-top">
        <span class="mono">RCSA HUMANOID <span class="muted">/ 01</span>
        </span>
        <span class="stage-live">
        <span class="status-dot ${ready(state) ? 'online' : ''}">
        </span>${state.demo ? 'DEMO MODEL' : ready(state) ? 'CONNECTED' : 'PREVIEW MODEL'}</span>
        </div>
    ${compact ? '' : '<div class="stage-title"><span class="eyebrow">BUILT TO MOVE</span><h2>A little robot.<br>A world of possibility.</h2></div>'}
    <div class="axis-marker" aria-hidden="true">
        <span>X</span>
        <span>Y</span>
        <span>Z</span>
        </div>
    <div class="floor-grid">
        </div>
        <div class="stage-ring ring-one">
        </div>
        <div class="stage-ring ring-two">
        </div>
    <img class="robot-model ${state.modelView === 'angle' ? 'angled' : ''}" src="/robot-studio.svg" alt="Illustrated RCSA humanoid robot with a white shell and orange joints. Reference model, not live pose.">
    ${compact ? '' : `<button class="model-callout callout-shoulder" data-op="servo-focus" data-id="1">
        <span class="callout-line">
        </span>
        <span class="callout-dot">
        </span>
        <small>SHOULDER <b>${format(state.positions[0], 0)} <em>ticks</em>
        </b>
        </small>
        </button>
        <button class="model-callout callout-knee" data-op="servo-focus" data-id="9">
        <span class="callout-line">
        </span>
        <span class="callout-dot">
        </span>
        <small>KNEE <b>${format(state.positions[8], 0)} <em>ticks</em>
        </b>
        </small>
        </button>`}
    <div class="stage-tools">
        <button class="stage-tool ${state.modelView !== 'angle' ? 'selected' : ''}" data-op="model-front" aria-label="Front view" title="Front view">${icon('servo')}</button>
        <button class="stage-tool ${state.modelView === 'angle' ? 'selected' : ''}" data-op="model-angle" aria-label="Angled illustration" title="Angled illustration">${icon('imu')}</button>
        <span>
        </span>
        <button class="stage-tool" data-op="refresh" aria-label="Refresh telemetry" title="Refresh telemetry">${icon('refresh')}</button>
        </div>
    <div class="stage-caption">
        <span>REFERENCE MODEL · NOT LIVE POSE</span>
        <span>RCSA / STUDIO 01</span>
        </div>
  </section>`;
}
