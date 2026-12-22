// Control page layout (HTML only). Nothing here sends robot commands.
// Buttons carry data-op / data-robot-mode / data-head attributes; app.js and
// controls/mode-controller.mjs react to those clicks.
//
// Layout:  safety bar (AUTO stand up, Stop, Reboot system)
//          mode picker (modes 1-8; Mode 8 is experimental) | camera + control rail
//          side by side (stacked on narrow screens). Mode 1 (redesign 2026-11): camera on
//          top, a row of cards under it, then the full Walking speed panel.
import { icon, esc, hasCommand } from '../ui-core.mjs';
import { ready } from '../shared/view-helpers.mjs';
import { connectionNotice } from '../shared/connection-notice.mjs';
import { controlCamera } from '../components/control-camera.mjs';
import { activeModes, modeGroups, modeIcons, selectedMode, mode1InputUnknown } from '../controls/modes.mjs';
import { modeSettings } from '../components/mode-settings.mjs';
import { lineStepper } from '../components/line-following.mjs';
import { recoveryStatus } from '../components/recovery-status.mjs';
import { canApprove, RECOVERY_MODES } from '../controls/recovery-monitor.mjs';
import { walkingSpeedPanel } from '../components/action-timing.mjs';
import { joystickRows } from '../controls/action-timing.mjs';

// ---- Mode 1 (redesign 2026-11, slides 05 and M1) ----
// Camera on top (key hints and the live movement status laid over it), then a row of
// cards: Manual PC = Body pad · Head pad · Walking speed summary; Gamepad = Controller ·
// How it works · Walking speed summary. The full, editable Walking speed panel follows.

const IK_SPEED_MAX = 1.0;
const IK_DIRECTIONS = [
  { id: 'forward', label: 'Forward', api: 'forward' },
  { id: 'backward', label: 'Backward', api: 'backward' },
  { id: 'rotate_left', label: 'Turn left', api: 'turn_left' },
  { id: 'rotate_right', label: 'Turn right', api: 'turn_right' },
  { id: 'shift_left', label: 'Shift left', api: 'move_left' },
  { id: 'shift_right', label: 'Shift right', api: 'move_right' }
];
function ikSpeedValue(state, dir = null) {
  const raw = dir && state.ikSpeeds && Number.isFinite(state.ikSpeeds[dir]) ? state.ikSpeeds[dir]
    : Number.isFinite(state.ikSpeed) ? state.ikSpeed : 0.5;
  return Math.round(Math.max(0, Math.min(IK_SPEED_MAX, raw)) * 10) / 10;
}

// Small card head: a title and an optional right-hand note.
const cardHead = (title, note = '') => `<div class="m1-card-head"><h3>${title}</h3>${note ? `<span class="mode-hint">${note}</span>` : ''}</div>`;

// Manual PC: body pad (3 × 3). Enabled only after Start and not during a fall recovery.
function bodyCard(state) {
  // Paused while the robot recovers from a fall (state.recoveryLock) or while the
  // running Mode 1 input method is unknown; Stop stays available.
  const disabled = !state.controlRunning || state.busy || state.recoveryLock || state.modeInputUnknown ? 'disabled' : '';
  return `<section class="m1-card m1-body">${cardHead('Body', 'Continuous IK')}
    <div class="m1-pad">
      <button data-op="walk" data-direction="rotate_left" aria-label="Rotate left" ${disabled}><span>↶</span><kbd>A</kbd></button>
      <button class="primary-key" data-op="walk" data-direction="forward" aria-label="Walk forward" ${disabled}><span>↑</span><kbd>W</kbd></button>
      <button data-op="walk" data-direction="rotate_right" aria-label="Rotate right" ${disabled}><span>↷</span><kbd>D</kbd></button>
      <button data-op="walk" data-direction="shift_left" aria-label="Shift left" ${disabled}><span>⇤</span><kbd>Shift+A</kbd></button>
      <button class="stop-key" data-op="movement-stop" aria-label="Stop movement" ${!ready(state) ? 'disabled' : ''}><span>■</span><kbd>stop</kbd></button>
      <button data-op="walk" data-direction="shift_right" aria-label="Shift right" ${disabled}><span>⇥</span><kbd>Shift+D</kbd></button>
      <span aria-hidden="true"></span>
      <button data-op="walk" data-direction="backward" aria-label="Walk backward" ${disabled}><span>↓</span><kbd>S</kbd></button>
      <span aria-hidden="true"></span>
    </div>
  </section>`;
}

// Manual PC: head pad. Needs the robot's calibrated head centers (GetHardwareConfig.head_centers).
function headCard(state) {
  const disabled = !state.controlRunning || state.busy || state.recoveryLock || state.modeInputUnknown ? 'disabled' : '';
  const headDisabled = disabled || !hasCommand(state.catalog, 'set_pwm_servo', state.hardware) || !state.hardware?.head_centers ? 'disabled' : '';
  // Center uses the robot's CenterHead command, which moves to the saved center.
  const centerDisabled = disabled || !hasCommand(state.catalog, 'CenterHead', state.hardware) ? 'disabled' : '';
  return `<section class="m1-card m1-head">${cardHead('Head', '<kbd>←↑→↓</kbd> gradual · <kbd>Home</kbd> center')}
    <div class="m1-pad">
      <span aria-hidden="true"></span>
      <button data-head="up" aria-label="Head up" ${headDisabled}><span>▲</span></button>
      <span aria-hidden="true"></span>
      <button data-head="left" aria-label="Head left" ${headDisabled}><span>◀</span></button>
      <button class="center-key" data-op="head-center" aria-label="Center head" ${centerDisabled}><span>Center</span></button>
      <button data-head="right" aria-label="Head right" ${headDisabled}><span>▶</span></button>
      <span aria-hidden="true"></span>
      <button data-head="down" aria-label="Head down" ${headDisabled}><span>▼</span></button>
      <span aria-hidden="true"></span>
    </div>
    <p id="head-target" class="mode-hint mono">Pan ${state.headPan ?? '—'} · Tilt ${state.headTilt ?? '—'} µs targets</p>
  </section>`;
}

// Gear button next to LIVE CAMERA for Manual PC walking speed popover.
function speedGearButton(state) {
  const open = !!state.ikSpeedOpen;
  return `<button class="icon-button camera-speed-btn${open ? ' selected' : ''}" type="button" data-op="ik-speed-toggle" aria-expanded="${open}" aria-controls="ik-speed-popover" aria-label="Walking speed settings" title="Walking speed">${icon('sliders')}</button>`;
}

// Floating Walking speed popover (0.0–1.0) opened from the settings button next to LIVE CAMERA.
function ikSpeedPopover(state) {
  if (!state.ikSpeedOpen) return '';
  const drafts = state.ikSpeedDrafts || {};
  return `<section class="ik-speed-popover" id="ik-speed-popover" role="dialog" aria-label="Walking speed">
    <div class="ik-popover-head"><h3>Walking speed</h3><span class="mode-hint">0.0–1.0</span></div>
    <div class="ik-popover-rows">
      ${IK_DIRECTIONS.map(dir => {
        const saved = ikSpeedValue(state, dir.id);
        const draft = drafts[dir.id];
        const value = draft !== undefined && Number.isFinite(draft) ? draft : saved;
        return `<label class="ik-popover-row" for="ik-pop-${dir.id}">
          <span>${esc(dir.label)}</span>
          <input id="ik-pop-${dir.id}" class="speed-range" type="range" min="0" max="${IK_SPEED_MAX}" step="0.1" value="${value.toFixed(1)}" data-ik-speed-range="${dir.id}">
          <strong class="mono" data-ik-speed-val="${dir.id}">${value.toFixed(1)}</strong>
        </label>`;
      }).join('')}
    </div>
    <div class="ik-popover-foot">
      <button class="button small" type="button" data-op="ik-speed-close">Cancel</button>
      <button class="button small primary" type="button" data-op="ik-speed-save-all">Save</button>
    </div>
  </section>`;
}

// Mode 1 "Control" has two tabs: Manual PC and Gamepad (a physical controller on the robot).
// Redesign: the tabs sit in the mode heading, next to Start.
// When the running method is unknown neither tab is shown as selected; clicking one
// stops the running mode first (like any selection change), then Start is needed.
function inputTabs(state) {
  const unknown = mode1InputUnknown(state);
  const gamepad = !unknown && state.controlMethod === 'gamepad', pc = !unknown && !gamepad;
  return `<div class="input-methods" role="group" aria-label="Control method">
    <button data-control-method="pc" aria-pressed="${pc}" class="${pc ? 'selected' : ''}">Manual PC</button>
    <button data-control-method="gamepad" aria-pressed="${gamepad}" class="${gamepad ? 'selected' : ''}">Gamepad</button>
  </div>`;
}
// Shown when the robot reports Mode 1 running but not its input method.
function inputUnknownNotice(state) {
  if (!mode1InputUnknown(state)) return '';
  return `<p class="kick-ball-warning" role="status" id="mode-input-unknown"><strong>Mode 1 is running on the robot, but the page does not know whether it uses Manual PC or Gamepad.</strong> Keyboard and on-screen movement controls are off. Press <strong>■ Stop</strong>, then choose Manual PC or Gamepad and press Start.</p>`;
}
// Camera overlay for Mode 1: key hints (Manual PC) and the live movement status,
// which app.js keeps up to date (#held-movement-status, updateHeldStatus).
function mode1Overlay(state) {
  if (mode1InputUnknown(state)) return '<div class="m1-overlay"><span class="m1-chip accent">Input method unknown · controls off</span></div>';
  if (state.controlMethod === 'gamepad') return '<div class="m1-overlay"><span class="m1-chip accent">Gamepad in control · keyboard disabled</span></div>';
  return `<div class="m1-overlay"><span class="m1-keys"><kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd> walk · <kbd>Shift</kbd> sideways · <kbd>←↑→↓</kbd> head</span><span id="held-movement-status" class="m1-chip accent" aria-live="polite"></span></div>`;
}
// ---- Gamepad tab (slide M1): camera + Walking speed in the middle, a rail on the right ----
// Gamepad button map (SVG). For reference only; the exact layout comes from the robot's
// gamepad program (joystick.service).
const gamepadMap = `<svg class="m1-pad-map" viewBox="0 0 226 120" role="img" aria-label="Gamepad button map: left stick walks, right side buttons for actions">
  <path d="M50 30h126a30 30 0 0 1 29 24l8 40a16 16 0 0 1-28 12l-16-18H57l-16 18a16 16 0 0 1-28-12l8-40a30 30 0 0 1 29-24z" class="body"/>
  <circle cx="70" cy="62" r="13" class="stick on"/><circle cx="156" cy="62" r="13" class="stick"/>
  <text x="70" y="22" text-anchor="middle" class="label on">Left stick · walk</text><text x="156" y="22" text-anchor="middle" class="label">Buttons · actions</text>
</svg>`;
function serviceRow(label, value, tone) {
  return `<div class="m1-rail-row"><span>${esc(label)}</span><strong class="${tone}">${tone === 'ok' ? '● ' : tone === 'off' ? '○ ' : ''}${esc(value)}</strong></div>`;
}
function controllerRail(state) {
  const status = state.programStatus;
  const service = status?.gamepadService || 'unknown';
  return `<section class="m1-rail-card gamepad-panel m1-gp-controller">
    <div class="m1-card-head">
      <h3>Controller</h3>
      <button class="button small" data-op="program-status" ${state.busy ? 'disabled' : ''}>Refresh controller status</button>
    </div>
    <div class="m1-gp-controller-grid">
      <div class="m1-gp-facts">
        ${serviceRow('joystick.service', service, service === 'active' ? 'ok' : service === 'unknown' ? '' : 'off')}
        ${serviceRow('Control link (SSH)', status ? 'available' : 'not checked', status ? 'ok' : '')}
        ${serviceRow('Gamepad', status ? status.gamepadConnected ? (status.gamepadName || 'connected') : 'not detected' : '—', status?.gamepadConnected ? 'ok' : status ? 'off' : '')}
      </div>
      <div class="m1-gp-map-col">
        <p class="m1-rail-sub">Physical gamepad</p>
        ${gamepadMap}
        <div class="gamepad-mapping"><span>Left stick / D-pad: movement</span><span>L2 / R2: turn</span><span>L1 / R1: kick</span><span>Triangle: wave · Cross: bow</span></div>
      </div>
    </div>
  </section>`;
}
function recoveryRail(state) {
  const r = state.recovery;
  const phase = !r ? '—' : !r.enabled ? 'Off' : r.phase ? String(r.phase).replace(/_/g, ' ') : 'Monitoring';
  return `<section class="m1-rail-card m1-gp-recovery">
    <div class="m1-card-head"><h3>Fall recovery</h3></div>
    <div class="m1-gp-facts">
      ${serviceRow('AUTO stand-up', r ? r.enabled ? 'On' : 'Off' : 'unavailable', r?.enabled ? 'ok' : '')}
      ${serviceRow('Status', phase, r?.enabled ? 'ok' : '')}
      ${serviceRow('Approval required', canApprove(state) ? 'Yes' : 'not reported', '')}
    </div>
    <p class="m1-rail-note">After a fall the robot stands up and waits. Return the stick to neutral before continuing.</p>
  </section>`;
}
function gamepadLayout(state) {
  return `<div class="mode-stage m1-stage">
      <div class="m1-camera-wrap">
        ${controlCamera(state, { overlay: mode1Overlay(state), headAction: speedGearButton(state) })}
        ${ikSpeedPopover(state)}
      </div>
      <div class="m1-gp-bottom">
        ${controllerRail(state)}
        ${recoveryRail(state)}
      </div>
    </div>`;
}

function mode1Stage(state) {
  if (state.controlMethod === 'gamepad') return gamepadLayout(state);
  return `<div class="mode-stage m1-stage">
      <div class="m1-camera-wrap">
        ${controlCamera(state, { overlay: mode1Overlay(state), headAction: speedGearButton(state) })}
        ${ikSpeedPopover(state)}
      </div>
      <div class="mode-controls m1-cards two-col">${bodyCard(state)}${headCard(state)}</div>
    </div>`;
}

// ---- Mode 2 (redesign 2026-11, slide M2): camera full width on top, then the D1-D3 cards ----
// A short chip on the picture says what the page holds; nothing here sends a command.
function mode2Chip(state) {
  const sel = state.ballSelection;
  if (!sel || sel.armed) return '';
  const candidate = sel.method === 'auto' && sel.auto?.status === 'found';
  const text = candidate ? 'Candidate found · not sent yet' : sel.method === 'manual' && sel.manual ? 'Point selected · not sent yet' : sel.applied ? 'Target applied' : '';
  return text ? `<div class="m1-overlay"><span></span><span class="m1-chip ${sel.applied && !candidate && !sel.manual ? 'ok' : 'accent'}">${esc(text)}</span></div>` : '';
}
function mode2Stage(state) {
  return `<div class="m2-wrap"><div class="mode-stage">
          ${controlCamera(state, { overlay: mode2Chip(state) })}
          <div class="mode-controls">${modeSettings(state)}</div>
        </div></div>`;
}

// ---- Mode 4 (redesign 2026-11, slide M4): stepper, camera full width, then D1-D3 cards ----
function mode4Stage(state) {
  return `<div class="m2-wrap m4-wrap">${lineStepper(state)}<div class="mode-stage">
          ${controlCamera(state)}
          <div class="mode-controls">${modeSettings(state)}</div>
        </div></div>`;
}

// ---- Modes 3, 5, 6, 7 (redesign 2026-11, slides M3, M5, M6, M7) ----
// Same frame as Modes 2 and 4: camera full width on top, D1–D3 cards and the guide below.
function cameraFirstStage(state, panel, before = '') {
  return `<div class="m2-wrap">${before}<div class="mode-stage">
          ${controlCamera(state)}
          <div class="mode-controls">${panel}</div>
        </div></div>`;
}
// Mode 5 Color tracking: the same fields and operation as the generic tracking target
// (ids mode-target-x / -y / mode-threshold / mode-rgb, data-op="mode-target"), laid out as
// D1 Target · D2 Apply · D3 Safety. Clicking the camera fills X and Y (app.js).
function colorTrackingPanel(state) {
  const off = !state.controlRunning || state.busy ? 'disabled' : '';
  const point = state.visionDraft || { x: .5, y: .5, threshold: .3 };
  const picked = Array.isArray(state.pickedColor) && state.pickedColor.length ? `Picked color (RGB): ${state.pickedColor.join(', ')}` : '';
  return `<section class="mode-settings m5-guide" aria-labelledby="m5-title"><h3 id="m5-title" class="sr-only">Color tracking</h3>
    <div class="m2-cards">
      <section class="m2-card" aria-label="Target"><h4 class="m2-card-title"><span class="m2-code">D1</span>Target</h4>
        <p class="mode-hint">After Start, click the camera picture on the colour to track: X and Y fill in. You can also type them (0 to 1, left → right, top → bottom).</p>
        <div class="mode-fields kick-ball-fields">
          <label>Target X<input id="mode-target-x" type="number" min="0" max="1" step=".01" value="${esc(point.x)}"></label>
          <label>Target Y<input id="mode-target-y" type="number" min="0" max="1" step=".01" value="${esc(point.y)}"></label>
        </div>
      </section>
      <section class="m2-card" aria-label="Apply"><h4 class="m2-card-title"><span class="m2-code">D2</span>Apply</h4>
        <div class="mode-fields kick-ball-fields"><label>Color threshold<input id="mode-threshold" type="number" min="0" max="1" step=".01" value="${esc(point.threshold)}"></label></div>
        <span class="mode-hint">How wide a range of colours around the picked one counts. Start at 0.3.</span>
        <span id="mode-rgb" class="mode-hint">${esc(picked)}</span>
        <button class="button primary m-apply" data-op="mode-target" ${off}>Apply target</button>
      </section>
      <section class="m2-card m2-safety" aria-label="Safety and tips"><h4 class="m2-card-title"><span class="m2-code">D3</span>Safety &amp; tips</h4>
        <p class="kick-ball-warning"><strong>The robot may move right after Apply</strong> to follow the colour. Keep <strong>■ Stop</strong> within reach; Stop is a software stop, not an instant emergency stop.</p>
        <p class="m2-fall">Use one solid-coloured object in even light. Raise the threshold a little if the target is lost; lower it if it jumps to other objects. Stop or a mode change clears the target.</p>
      </section>
    </div>
  </section>`;
}
function colorTrackingStepper(state) {
  const running = !!state.controlRunning, applied = Array.isArray(state.pickedColor) && state.pickedColor.length > 0;
  const chip = (n, label, done, active) => `<li class="line-chip${done ? ' done' : ''}${active ? ' active' : ''}"><span class="line-chip-num" aria-hidden="true">${n}</span>${label}${done ? ' <span aria-hidden="true">✓</span>' : ''}</li>`;
  return `<ol class="line-stepper" aria-label="Color tracking steps">${chip(1, 'Start Mode 5', running, !running)}${chip(2, 'Pick the colour on the camera', applied, running && !applied)}${chip(3, applied ? 'Tracking' : 'Apply target', applied, false)}</ol>`;
}

// Mode picker: supported UI modes in groups. A mode outside the picker that the
// robot reports remains visible as Current.
function modePicker(mode) {
  const button = item => `<button data-robot-mode="${item.id}" class="${item.id===mode.id?'selected':''}" ${item.id===mode.id?'aria-current="page"':''}><span class="mode-icon">${icon(modeIcons[item.id] || 'chip')}</span><span class="mode-name"><small>MODE ${item.id}${item.id === 8 ? ' · EXPERIMENTAL' : ''}</small>${esc(item.name)}</span></button>`;
  const groups = modeGroups.map(group => ({ label: group.label, items: group.ids.map(id => activeModes.find(m => m.id === id)).filter(Boolean) }));
  if (!activeModes.some(m => m.id === mode.id)) groups.push({ label: 'Current', items: [mode] });
  return `<aside class="mode-sidebar"><span class="mode-eyebrow">ROBOT MODES</span><nav aria-label="Robot modes">${groups.map(group =>
    `<div class="mode-group"><span class="mode-group-label">${esc(group.label)}</span>${group.items.map(button).join('')}</div>`).join('')}</nav></aside>`;
}

// The whole Control page.
export function control(state) {
  const mode = selectedMode(state), connected = ready(state), busy = state.busy;
  const autoDisabled = !connected || busy || !state.recovery ? 'disabled' : '';
  return `${connectionNotice(state)}<div class="mode-studio">
    <div class="mode-global-bar">
      <button class="mode-auto" data-op="confirm-auto" role="switch" aria-checked="${!!state.recovery?.enabled}" ${autoDisabled}><span class="mode-switch" aria-hidden="true"></span><span class="mode-auto-text">AUTO stand up <small>Stands up after a fall</small></span><strong id="mode-auto-state">${state.recovery ? state.recovery.enabled?'On':'Off':'Unavailable'}</strong></button>
      <div class="mode-button-row"><button data-op="confirm-reboot" ${!connected||busy?'disabled':''}>${icon('power')} Reboot system</button></div>
    </div>
    <div class="mode-layout">
      ${modePicker(mode)}
      <section class="mode-workspace">
        <div class="mode-heading"><span class="mode-heading-icon">${icon(modeIcons[mode.id] || 'chip')}</span><div><span class="mode-eyebrow">MODE ${String(mode.id).padStart(2,'0')}</span><h2>${esc(mode.name)}</h2><p>${esc(mode.description)}</p></div>
          ${mode.id===1?inputTabs(state):''}
          <span class="mode-status ${state.controlRunning?'running':''}" id="mode-status">${state.controlRunning?'Started':'Ready'}</span>
          <button class="button primary" data-op="mode-start" ${!connected||busy||state.controlRunning?'disabled':''}>${icon('play')} Start</button>
          <button class="mode-stop" data-op="mode-stop" ${!connected?'disabled':''}>■ Stop</button>
        </div>
        ${inputUnknownNotice(state)}
        ${RECOVERY_MODES.includes(mode.id) ? recoveryStatus(state, { supported: canApprove(state) }) : ''}
        ${mode.id===1 ? mode1Stage(state) : mode.id===2 ? mode2Stage(state) : mode.id===4 ? mode4Stage(state) : mode.id===5 ? cameraFirstStage(state, colorTrackingPanel(state), colorTrackingStepper(state)) : [3,6,7].includes(mode.id) ? cameraFirstStage(state, modeSettings(state)) : `<div class="mode-stage">
          ${controlCamera(state)}
          <div class="mode-controls">${modeSettings(state)}</div>
        </div>`}
        <p class="mode-hint">${state.demo?'Demo workspace — no physical robot commands.':'Camera shows the selected function’s output when the robot supplies frames.'} Selecting a mode stops the current task. Press Start to run it.</p>
      </section>
    </div>
  </div>`;
}
