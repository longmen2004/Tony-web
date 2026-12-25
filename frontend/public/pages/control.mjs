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
import { DEFAULT_KEYBINDS } from '../controls/control-keybinds.mjs';
import { availableGamepadCombos } from '../controls/gamepad-binds.mjs';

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
// Camera overlay for Mode 1: shows live movement status (#held-movement-status).
function mode1Overlay(state) {
  if (mode1InputUnknown(state)) return '<div class="m1-overlay"><span class="m1-chip accent">Input method unknown · controls off</span></div>';
  if (state.controlMethod === 'gamepad') return '<div class="m1-overlay"><span class="m1-chip accent">Gamepad in control · keyboard disabled</span></div>';
  return `<div class="m1-overlay"><span></span><span id="held-movement-status" class="m1-chip accent" aria-live="polite"></span></div>`;
}

// Compact controls bar inside the Robot Camera header for Mode 1 (replaces the old MODE 01 card).
function mode1CameraActions(state) {
  const connected = ready(state), busy = state.busy;
  return `${inputTabs(state)}
    <span class="mode-status ${state.controlRunning ? 'running' : ''}" id="mode-status">${state.controlRunning ? 'Started' : 'Ready'}</span>
    <button class="button small primary" data-op="mode-start" ${!connected || busy || state.controlRunning ? 'disabled' : ''}>${icon('play')} Start</button>
    <button class="mode-stop small" data-op="mode-stop" ${!connected ? 'disabled' : ''}>■ Stop</button>
    ${speedGearButton(state)}`;
}

const KEYBOARD_ICON = `<svg class="icon rc-kbd-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="6" width="20" height="12" rx="2.5"/><path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M8 14h8"/></svg>`;

function autoStandupSwitch(state) {
  const autoOn = !!state.recovery?.enabled;
  const autoDisabled = !ready(state) || state.busy || (!state.demo && !hasCommand(state.catalog, 'SetAutoStandUp', state.hardware)) ? 'disabled' : '';
  return `<label class="gp-auto-toggle" title="Automatically stand up when a fall is detected">
    <span>Auto stand-up</span>
    <span class="switch">
      <input type="checkbox" id="auto-standup" ${autoOn ? 'checked' : ''} ${autoDisabled} aria-label="Toggle Auto stand-up">
      <span></span>
    </span>
  </label>`;
}

function robotControlsPanel(state) {
  const connected = ready(state);
  const activeRun = !!state.controlRunning && !state.busy && !state.recoveryLock && !state.modeInputUnknown;
  const actionDisabled = !activeRun ? 'disabled' : '';
  const centerDisabled = !activeRun || !hasCommand(state.catalog, 'CenterHead', state.hardware) ? 'disabled' : '';
  const carryOn = !!state.carryMode?.enabled;
  const binds = Array.isArray(state.controlKeybinds) ? state.controlKeybinds : DEFAULT_KEYBINDS;

  return `<section class="rc-panel" aria-label="Robot Controls">
    <div class="rc-head">
      <div class="rc-title"><h3>Robot Controls</h3>${KEYBOARD_ICON}</div>
      <div class="rc-head-right">
        <span id="m1-carry-pill" class="m1-carry-pill${carryOn ? ' on' : ''}">${carryOn ? 'Carry ON' : 'Carry OFF'}</span>
        ${autoStandupSwitch(state)}
        <span class="rc-sub">Keyboard Shortcuts</span>
      </div>
    </div>
    <div class="rc-group">
      <span class="rc-group-label">Movement</span>
      <div class="rc-chips">
        <span class="rc-chip"><kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd><span>Move Body</span></span>
        <span class="rc-chip"><kbd>Shift</kbd><span class="rc-plus">+</span><kbd>A</kbd><kbd>D</kbd><span>Slide</span></span>
        <span class="rc-chip"><kbd>↑</kbd><kbd>↓</kbd><kbd>←</kbd><kbd>→</kbd><span>Move Head</span></span>
        <button type="button" class="rc-chip rc-chip-btn" data-op="head-center" ${centerDisabled}><kbd>Home</kbd><span>Center Head</span></button>
        <button type="button" class="rc-chip rc-chip-btn" data-op="movement-stop" ${!connected ? 'disabled' : ''}><kbd>Space</kbd><span>Stop</span></button>
      </div>
    </div>
    <div class="rc-group">
      <span class="rc-group-label">Custom Actions</span>
      <div class="rc-chips">
        ${binds.map(b => `<div class="rc-bind-chip">
          <button type="button" class="rc-bind-run" data-op="run-keybind" data-keybind-id="${esc(b.id)}" ${actionDisabled} title="Run ${esc(b.action)} (${esc(b.keyLabel)})"><kbd>${esc(b.keyLabel)}</kbd><span>${esc(b.label)}</span></button>
          <button type="button" class="rc-bind-del" data-op="keybind-remove" data-keybind-id="${esc(b.id)}" aria-label="Remove ${esc(b.label)} shortcut" title="Remove shortcut">×</button>
        </div>`).join('')}
        <button type="button" class="rc-bind-add" data-op="keybind-add">+ Bind Action</button>
      </div>
    </div>
  </section>`;
}
// ---- Gamepad tab: large 4:3 camera on top, clean DualShock diagram + Custom Actions below ----
const dualShockDiagram = `<svg class="gp-ds-svg" viewBox="0 0 940 280" role="img" aria-label="DualShock gamepad button layout">
  <!-- Left callout lines -->
  <polyline class="gp-line" points="282,42 365,42 396,68"/>
  <polyline class="gp-line" points="282,92 355,92 382,84"/>
  <polyline class="gp-line" points="282,150 342,150 374,132"/>
  <polyline class="gp-line" points="282,216 355,216 420,176"/>
  <!-- Right callout lines -->
  <polyline class="gp-line" points="658,42 575,42 544,68"/>
  <polyline class="gp-line" points="658,92 585,92 558,84"/>
  <polyline class="gp-line" points="658,136 560,136 520,104"/>
  <polyline class="gp-line" points="658,180 598,180 562,134"/>
  <polyline class="gp-line" points="658,228 575,228 520,176"/>

  <!-- Left callout labels -->
  <text class="gp-lbl-r" x="272" y="46"><tspan class="gp-key">L2</tspan> · Turn Left</text>
  <text class="gp-lbl-r" x="272" y="96"><tspan class="gp-key">L1</tspan> · Keep Up (Carry ON)</text>
  <text class="gp-lbl-r" x="272" y="154"><tspan class="gp-key">D-Pad / L-Stick</tspan> · Walk &amp; Slide</text>
  <text class="gp-lbl-r" x="272" y="220"><tspan class="gp-key">L3</tspan> · Stop</text>

  <!-- Right callout labels -->
  <text class="gp-lbl-l" x="668" y="46"><tspan class="gp-key">R2</tspan> · Turn Right</text>
  <text class="gp-lbl-l" x="668" y="96"><tspan class="gp-key">R1</tspan> · Keep Down (Carry OFF)</text>
  <text class="gp-lbl-l" x="668" y="140"><tspan class="gp-key">START</tspan> · Stand Slow</text>
  <text class="gp-lbl-l" x="668" y="184"><tspan class="gp-key">X</tspan> Left Shot · <tspan class="gp-key">B</tspan> Right Shot · <tspan class="gp-key">Y</tspan> Wave · <tspan class="gp-key">A</tspan> Bow</text>
  <text class="gp-lbl-l" x="668" y="232"><tspan class="gp-key">R-Stick</tspan> · Move Head (R3 Center)</text>

  <!-- DualShock shoulder bumpers (L2/L1, R2/R1) -->
  <rect class="gp-trigger" x="378" y="64" width="44" height="12" rx="6"/>
  <rect class="gp-trigger" x="518" y="64" width="44" height="12" rx="6"/>
  <rect class="gp-bumper" x="372" y="74" width="54" height="14" rx="7"/>
  <rect class="gp-bumper" x="514" y="74" width="54" height="14" rx="7"/>

  <!-- DualShock body -->
  <path class="gp-body" d="M394 82h152c26 0 46 17 52 43l14 70c6 28-11 50-35 50-16 0-28-8-38-24l-14-24h-110l-14 24c-10 16-22 24-38 24-24 0-41-22-35-50l14-70c6-26 26-43 52-43Z"/>

  <!-- Touchpad & SELECT / START -->
  <rect class="gp-touchpad" x="432" y="88" width="76" height="44" rx="6"/>
  <rect class="gp-small-btn" x="414" y="100" width="10" height="16" rx="4"/>
  <rect class="gp-small-btn" x="516" y="100" width="10" height="16" rx="4"/>

  <!-- D-Pad (accent green) -->
  <rect class="gp-dpad" x="378" y="108" width="14" height="42" rx="3"/>
  <rect class="gp-dpad" x="364" y="122" width="42" height="14" rx="3"/>

  <!-- Face buttons: Y B A X -->
  <circle class="gp-face" cx="556" cy="112" r="9"/><text class="gp-face-txt" x="556" y="116" text-anchor="middle">Y</text>
  <circle class="gp-face" cx="576" cy="130" r="9"/><text class="gp-face-txt" x="576" y="134" text-anchor="middle">B</text>
  <circle class="gp-face" cx="556" cy="148" r="9"/><text class="gp-face-txt" x="556" y="152" text-anchor="middle">A</text>
  <circle class="gp-face" cx="536" cy="130" r="9"/><text class="gp-face-txt" x="536" y="134" text-anchor="middle">X</text>

  <!-- Left & Right Analog Sticks -->
  <circle class="gp-stick-ring" cx="422" cy="172" r="22"/>
  <circle class="gp-stick-cap" cx="422" cy="172" r="14"/>
  <circle class="gp-stick-ring" cx="518" cy="172" r="22"/>
  <circle class="gp-stick-cap" cx="518" cy="172" r="14"/>

  <!-- Center home button -->
  <circle class="gp-home" cx="470" cy="166" r="8"/>
</svg>`;

function gamepadControlsPanel(state) {
  const carryOn = !!state.carryMode?.enabled;
  const binds = Array.isArray(state.gamepadBinds) ? state.gamepadBinds : [];
  const remaining = availableGamepadCombos(binds).length;
  const actionDisabled = !ready(state) || state.busy ? 'disabled' : '';

  return `<section class="rc-panel gp-panel" aria-label="Gamepad Controls">
    <div class="gp-head">
      <div class="rc-title">${icon('gamepad')}<h3>Gamepad Controls</h3></div>
      <div class="gp-status-pills">
        <span id="m1-carry-pill" class="m1-carry-pill${carryOn ? ' on' : ''}">${carryOn ? 'Carry ON' : 'Carry OFF'}</span>
        ${autoStandupSwitch(state)}
      </div>
    </div>
    <div class="gp-diagram-wrap">
      ${dualShockDiagram}
    </div>
    <div class="rc-group gp-custom-group">
      <span class="rc-group-label">Custom Actions (SELECT + Button)</span>
      <div class="rc-chips">
        ${binds.map(b => `<div class="rc-bind-chip">
          <button type="button" class="rc-bind-run" data-op="run-gamepad-bind" data-gp-bind-id="${esc(b.id)}" ${actionDisabled} title="Run ${esc(b.action)} (${esc(b.chipLabel)})"><kbd>${esc(b.chipLabel)}</kbd><span>${esc(b.action)}</span></button>
          <button type="button" class="rc-bind-del" data-op="gp-bind-remove" data-gp-bind-id="${esc(b.id)}" aria-label="Remove ${esc(b.chipLabel)} binding" title="Remove binding">×</button>
        </div>`).join('')}
        <button type="button" class="rc-bind-add gp-bind-add" data-op="gp-bind-add" ${remaining === 0 ? 'disabled title="All 8 SELECT + Button combos are bound"' : ''}>+ Bind Action</button>
      </div>
    </div>
  </section>`;
}

function gamepadLayout(state) {
  return `<div class="mode-stage m1-stage">
      <div class="m1-camera-wrap">
        ${controlCamera(state, { overlay: mode1Overlay(state), headAction: mode1CameraActions(state) })}
        ${ikSpeedPopover(state)}
      </div>
      ${gamepadControlsPanel(state)}
    </div>`;
}

function mode1Stage(state) {
  if (state.controlMethod === 'gamepad') return gamepadLayout(state);
  return `<div class="mode-stage m1-stage">
      <div class="m1-camera-wrap">
        ${controlCamera(state, { overlay: mode1Overlay(state), headAction: mode1CameraActions(state) })}
        ${ikSpeedPopover(state)}
      </div>
      ${robotControlsPanel(state)}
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
// Mode 5 Color tracking: single-bar layout with camera crosshair pin, color swatch,
// threshold slider, and collapsible manual X/Y coordinates. Keeps the exact IDs
// (#mode-target-x, #mode-target-y, #mode-threshold, #mode-rgb, data-op="mode-target")
// used by controls/mode-controller.mjs.
function colorTrackingOverlay(state) {
  const point = state.visionDraft || { x: .5, y: .5, threshold: .3 };
  const x = Number.isFinite(Number(point.x)) ? Math.max(0, Math.min(1, Number(point.x))) : 0.5;
  const y = Number.isFinite(Number(point.y)) ? Math.max(0, Math.min(1, Number(point.y))) : 0.5;
  const applied = Array.isArray(state.pickedColor) && state.pickedColor.length >= 3;
  const showPin = !!state.controlRunning && (!!point.picked || applied);
  const cx = (x * 100).toFixed(2), cy = (y * 100).toFixed(2);
  const pin = showPin ? `<svg class="m5-pin-overlay${applied ? ' tracking' : ''}" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
    <line id="m5-pin-h" x1="0" y1="${cy}" x2="100" y2="${cy}" class="m5-crosshair"/>
    <line id="m5-pin-v" x1="${cx}" y1="0" x2="${cx}" y2="100" class="m5-crosshair"/>
    <circle id="m5-pin-ring" cx="${cx}" cy="${cy}" r="3.2" class="m5-ring"/>
    <circle id="m5-pin-dot" cx="${cx}" cy="${cy}" r="1.1" class="m5-dot"/>
  </svg>` : `<svg class="m5-pin-overlay hidden" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
    <line id="m5-pin-h" x1="0" y1="${cy}" x2="100" y2="${cy}" class="m5-crosshair"/>
    <line id="m5-pin-v" x1="${cx}" y1="0" x2="${cx}" y2="100" class="m5-crosshair"/>
    <circle id="m5-pin-ring" cx="${cx}" cy="${cy}" r="3.2" class="m5-ring"/>
    <circle id="m5-pin-dot" cx="${cx}" cy="${cy}" r="1.1" class="m5-dot"/>
  </svg>`;
  const chipText = !state.controlRunning
    ? 'Press Start to pick a color on the camera'
    : applied
      ? `Tracking · RGB(${state.pickedColor.slice(0, 3).join(', ')})`
      : point.picked
        ? `Point (${x.toFixed(2)}, ${y.toFixed(2)}) · press Start tracking`
        : 'Click any object on the camera to pick its color';
  return `${pin}<div class="m1-overlay"><span></span><span id="m5-camera-chip" class="m1-chip ${applied ? 'ok' : 'accent'}">${esc(chipText)}</span></div>`;
}
function mode5Stage(state) {
  return `<div class="m2-wrap">${colorTrackingStepper(state)}<div class="mode-stage">
          ${controlCamera(state, { overlay: colorTrackingOverlay(state) })}
          <div class="mode-controls">${colorTrackingPanel(state)}</div>
        </div></div>`;
}
function colorTrackingPanel(state) {
  const off = !state.controlRunning || state.busy ? 'disabled' : '';
  const point = state.visionDraft || { x: .5, y: .5, threshold: .3 };
  const xVal = Number.isFinite(Number(point.x)) ? Number(point.x) : 0.5;
  const yVal = Number.isFinite(Number(point.y)) ? Number(point.y) : 0.5;
  const thrVal = Number.isFinite(Number(point.threshold)) ? Number(point.threshold) : 0.3;
  const hasRgb = Array.isArray(state.pickedColor) && state.pickedColor.length >= 3;
  const rgbStr = hasRgb ? state.pickedColor.slice(0, 3).map(v => Math.max(0, Math.min(255, Math.round(Number(v) || 0)))).join(', ') : '';
  const swatch = hasRgb
    ? `<svg class="m5-swatch" viewBox="0 0 28 28" role="img" aria-label="Tracked color RGB ${esc(rgbStr)}"><rect x="1" y="1" width="26" height="26" rx="7" fill="rgb(${esc(rgbStr)})"/></svg>`
    : `<svg class="m5-swatch empty" viewBox="0 0 28 28" aria-hidden="true"><rect x="1.5" y="1.5" width="25" height="25" rx="7"/></svg>`;
  const pickedText = hasRgb ? `Picked color (RGB): ${rgbStr}` : state.controlRunning ? 'Click the camera on the object to pick a color' : 'Press Start first, then click a color on the camera';
  return `<section class="mode-settings m5-panel" aria-labelledby="m5-title"><h3 id="m5-title" class="sr-only">Color tracking</h3>
    <div class="m5-bar">
      <div class="m5-target-col">
        ${swatch}
        <div class="m5-target-meta">
          <div class="m5-target-top">
            <strong>Target color</strong>
            <span id="m5-coord" class="m5-coord mono">(${xVal.toFixed(2)}, ${yVal.toFixed(2)})</span>
          </div>
          <span id="mode-rgb" class="mode-hint">${esc(pickedText)}</span>
        </div>
      </div>
      <div class="m5-range-col">
        <div class="m5-range-head">
          <label for="mode-threshold">Color range</label>
          <strong id="m5-threshold-val" class="mono">${thrVal.toFixed(2)}</strong>
        </div>
        <input id="mode-threshold" class="speed-range" type="range" min="0" max="1" step="0.01" value="${thrVal.toFixed(2)}">
        <div class="m5-range-scale"><span>Strict (exact)</span><span>Wide (tolerant)</span></div>
      </div>
      <div class="m5-cta-col">
        <button class="button primary m5-track-btn" data-op="mode-target" ${off}>${hasRgb ? 'Update tracking' : 'Start tracking'}</button>
      </div>
    </div>
    <div class="m5-footer">
      <p class="m5-safety-line"><strong>Safety:</strong> The robot moves right after tracking starts. Use one solid-colored object in even light and keep <strong>■ Stop</strong> within reach.</p>
      <details class="m5-advanced">
        <summary>Coordinates (X, Y)</summary>
        <div class="mode-fields m5-xy-fields">
          <label>Target X<input id="mode-target-x" type="number" min="0" max="1" step=".01" value="${xVal.toFixed(2)}"></label>
          <label>Target Y<input id="mode-target-y" type="number" min="0" max="1" step=".01" value="${yVal.toFixed(2)}"></label>
        </div>
      </details>
    </div>
  </section>`;
}
function colorTrackingStepper(state) {
  const running = !!state.controlRunning, applied = Array.isArray(state.pickedColor) && state.pickedColor.length > 0;
  const picked = !!state.visionDraft?.picked || applied;
  const chip = (n, label, done, active) => `<li class="line-chip${done ? ' done' : ''}${active ? ' active' : ''}"><span class="line-chip-num" aria-hidden="true">${n}</span>${label}${done ? ' <span aria-hidden="true">✓</span>' : ''}</li>`;
  return `<ol class="line-stepper" aria-label="Color tracking steps">${chip(1, 'Start Mode 5', running, !running)}${chip(2, 'Click color on camera', picked, running && !picked)}${chip(3, applied ? 'Tracking' : 'Start tracking', applied, running && picked && !applied)}</ol>`;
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
  const showSidebar = mode.id !== 1;
  return `${connectionNotice(state)}<div class="mode-studio">
    <div class="mode-layout${showSidebar ? '' : ' single-mode'}">
      ${showSidebar ? modePicker(mode) : ''}
      <section class="mode-workspace">
        ${mode.id === 1 ? '' : `<div class="mode-heading"><span class="mode-heading-icon">${icon(modeIcons[mode.id] || 'chip')}</span><div><span class="mode-eyebrow">MODE ${String(mode.id).padStart(2,'0')}</span><h2>${esc(mode.name)}</h2><p>${esc(mode.description)}</p></div>
          <span class="mode-status ${state.controlRunning?'running':''}" id="mode-status">${state.controlRunning?'Started':'Ready'}</span>
          <button class="button primary" data-op="mode-start" ${!connected||busy||state.controlRunning?'disabled':''}>${icon('play')} Start</button>
          <button class="mode-stop" data-op="mode-stop" ${!connected?'disabled':''}>■ Stop</button>
        </div>`}
        ${inputUnknownNotice(state)}
        ${RECOVERY_MODES.includes(mode.id) ? recoveryStatus(state, { supported: canApprove(state) }) : ''}
        ${mode.id===1 ? mode1Stage(state) : mode.id===2 ? mode2Stage(state) : mode.id===4 ? mode4Stage(state) : mode.id===5 ? mode5Stage(state) : [3,6,7].includes(mode.id) ? cameraFirstStage(state, modeSettings(state)) : `<div class="mode-stage">
          ${controlCamera(state)}
          <div class="mode-controls">${modeSettings(state)}</div>
        </div>`}
        ${mode.id === 1 ? '' : `<p class="mode-hint">${state.demo?'Demo workspace — no physical robot commands.':'Camera shows the selected function’s output when the robot supplies frames.'} Selecting a mode stops the current task. Press Start to run it.</p>`}
      </section>
    </div>
  </div>`;
}
