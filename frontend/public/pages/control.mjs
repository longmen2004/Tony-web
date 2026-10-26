// Control page layout (HTML only). Nothing here sends robot commands.
// Buttons carry data-op / data-robot-mode / data-head attributes; app.js and
// controls/mode-controller.mjs react to those clicks.
//
// Layout:  global bar (AUTO stand up, Stop, Reset, Restart)
//          sidebar with the 18 modes | stage: camera + control rail side by side
//          (golden ratio, ~62 : 38; stacked on narrow screens), then Walking speed.
//          Sizes come from the spacing/type scale at the top of control.css.
import { icon, esc, hasCommand } from '../ui-core.mjs';
import { ready } from '../shared/view-helpers.mjs';
import { connectionNotice } from '../shared/connection-notice.mjs';
import { controlCamera } from '../components/control-camera.mjs';
import { robotModes, selectedMode } from '../controls/modes.mjs';
import { modeSettings } from '../components/mode-settings.mjs';
import { recoveryStatus } from '../components/recovery-status.mjs';
import { canApprove } from '../controls/recovery-monitor.mjs';
import { walkingSpeedPanel } from '../components/action-timing.mjs';

// Manual PC tab: body movement pad and head pad. Enabled only after Start.
function manualControls(state) {
  // Paused while the robot recovers from a fall (state.recoveryLock); Stop stays available.
  const disabled = !state.controlRunning || state.busy || state.recoveryLock ? 'disabled' : '';
  // Head controls need the robot's calibrated head centers (GetHardwareConfig.head_centers).
  const headDisabled = disabled || !hasCommand(state.catalog, 'set_pwm_servo', state.hardware) || !state.hardware?.head_centers ? 'disabled' : '';
  // Center uses the robot's CenterHead command, which moves to the saved center.
  const centerDisabled = disabled || !hasCommand(state.catalog, 'CenterHead', state.hardware) ? 'disabled' : '';
  return `<div class="manual-dock">
    <section><h3>Body movement</h3>
      <div class="dock-body">
      <div class="compact-pad">
        <button class="up" data-op="walk" data-direction="forward" aria-label="Walk forward" ${disabled}>↑ W</button>
        <button class="left" data-op="walk" data-direction="rotate_left" aria-label="Rotate left" ${disabled}>↶ A</button>
        <button class="middle" data-op="movement-stop" aria-label="Stop movement" ${!ready(state)?'disabled':''}>■</button>
        <button class="right" data-op="walk" data-direction="rotate_right" aria-label="Rotate right" ${disabled}>↷ D</button>
        <button class="down" data-op="walk" data-direction="backward" aria-label="Walk backward" ${disabled}>↓ S</button>
      </div>
      <div class="dock-side"><div class="mode-button-row shift-row"><button data-op="walk" data-direction="shift_left" aria-label="Shift left" ${disabled}>⇤ Shift+A</button><button data-op="walk" data-direction="shift_right" aria-label="Shift right" ${disabled}>Shift+D ⇥</button></div>
        <p class="mode-hint">Hold W/S to walk, A/D to rotate, Shift+A/D to shift sideways. Release → the robot finishes and stands. Click a button for one action at the same walking speed.</p>
      </div></div><span id="held-movement-status" class="mode-hint" aria-live="polite"></span>
      <p class="mode-hint">Speed: set by <strong>Walking speed · Action duration (seconds)</strong> below, the same setting as the gamepad. Longer is slower. Not yet validated on hardware.</p>
    </section>
    <section><h3>Head movement</h3><div class="dock-body">
      <div class="compact-pad">
        <button class="up" data-head="up" aria-label="Head up" ${headDisabled}>↑</button>
        <button class="left" data-head="left" aria-label="Head left" ${headDisabled}>←</button>
        <button class="middle" data-op="head-center" aria-label="Center head" ${centerDisabled}>Center</button>
        <button class="right" data-head="right" aria-label="Head right" ${headDisabled}>→</button>
        <button class="down" data-head="down" aria-label="Head down" ${headDisabled}>↓</button>
      </div><div class="dock-side"><p class="mode-hint">Hold an arrow button or arrow key for gradual motion. Home = center.</p><span id="head-target" class="mode-hint">Pan ${state.headPan ?? '—'} · Tilt ${state.headTilt ?? '—'} µs targets</span></div>
    </div></section>
  </div>`;
}

// Mode 1 "Control" has two tabs: Manual PC and Gamepad (a physical controller on the robot).
function inputControls(state) {
  const gamepad = state.controlMethod === 'gamepad';
  const status = state.programStatus;
  return `<div class="input-methods" aria-label="Control method">
    <button data-control-method="pc" aria-pressed="${!gamepad}" class="${!gamepad?'selected':''}">Manual PC</button>
    <button data-control-method="gamepad" aria-pressed="${gamepad}" class="${gamepad?'selected':''}">Gamepad</button>
  </div>${gamepad ? `<section class="gamepad-panel"><h3>Physical gamepad</h3>
    <p>${status ? status.gamepadConnected ? esc(status.gamepadName || 'Controller detected') : 'No gamepad detected on the robot' : 'Controller status unavailable'}</p>
    <span class="mode-hint">Service: ${esc(status?.gamepadService || 'unknown')}. Press Start to hand control to the robot’s joystick service.</span>
    <div class="gamepad-mapping"><span>Left stick / D-pad: movement</span><span>L2 / R2: turn</span><span>L1 / R1: kick</span><span>Triangle: wave · Cross: bow</span></div>
    <button class="button" data-op="program-status" ${state.busy?'disabled':''}>Refresh controller status</button>
  </section>` : manualControls(state)}`;
}

// The whole Control page.
export function control(state) {
  const mode = selectedMode(state), connected = ready(state), busy = state.busy;
  const autoDisabled = !connected || busy || !state.recovery ? 'disabled' : '';
  return `${connectionNotice(state)}<div class="mode-studio">
    <div class="mode-global-bar">
      <button class="mode-auto" data-op="confirm-auto" role="switch" aria-checked="${!!state.recovery?.enabled}" ${autoDisabled}><span class="mode-switch" aria-hidden="true"></span>AUTO stand up <strong id="mode-auto-state">${state.recovery ? state.recovery.enabled?'On':'Off':'Unavailable'}</strong></button>
      <div class="mode-button-row"><button class="mode-stop" data-op="mode-stop" ${!connected?'disabled':''}>■ Stop</button><button data-op="mode-reset" ${!connected||busy?'disabled':''}>Reset robot</button><button data-op="confirm-restart" ${!connected||busy?'disabled':''}>Restart program</button></div>
    </div>
    <div class="mode-layout">
      <aside class="mode-sidebar"><span class="mode-eyebrow">ROBOT MODES / 18</span><nav aria-label="Robot modes">${robotModes.map(item => `<button data-robot-mode="${item.id}" class="${item.id===mode.id?'selected':''}" ${item.id===mode.id?'aria-current="page"':''}><small>${String(item.id).padStart(2,'0')}</small><span>${esc(item.name)}</span></button>`).join('')}</nav></aside>
      <section class="mode-workspace">
        <div class="mode-heading"><div><span class="mode-eyebrow">MODE ${String(mode.id).padStart(2,'0')}</span><h2>${esc(mode.name)}</h2><p>${esc(mode.description)}</p></div>
          <span class="mode-status" id="mode-status">${state.controlRunning?'Started':'Ready'}</span>
          <button class="button primary" data-op="mode-start" ${!connected||busy||state.controlRunning?'disabled':''}>${icon('play')} Start</button>
        </div>
        ${mode.id === 1 ? recoveryStatus(state, { supported: canApprove(state) }) : ''}
        <div class="mode-stage">
          ${controlCamera(state)}
          <div class="mode-controls">${mode.id===1?inputControls(state):modeSettings(state)}</div>
        </div>
        ${mode.id===1?`<div class="mode-card">${walkingSpeedPanel(state)}</div>`:''}
        <p class="mode-hint">${state.demo?'Demo workspace — no physical robot commands.':'Camera shows the selected function’s output when the robot supplies frames.'} Selecting a mode stops the current task. Press Start to run it.</p>
      </section>
    </div>
  </div>`;
}
