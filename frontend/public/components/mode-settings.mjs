import { esc } from '../ui-core.mjs';

// Settings shown under the camera for modes 2-18 (mode 1 uses the Manual PC / Gamepad tabs).
// Only settings the robot API acknowledges reliably are offered:
//   modes 2 and 5 -> tracking point + threshold (SetPoint / SetThreshold)
//   mode 9        -> LAB colour profiles (GetLABValue / SetLABValue / SaveLABValue)
//   mode 4        -> none: its setters can time out after applying, so success cannot be confirmed

export function modeSettings(state) {
  const id = state.robotMode || 1;
  const disabled = !state.controlRunning || state.busy ? 'disabled' : '';
  if ([2,5].includes(id)) {
    const point = state.visionDraft || { x:.5, y:.5, threshold:.3 };
    return `<section class="mode-settings"><h3>Tracking target</h3>
      <p>Pick a point in the camera view, then apply.</p>
      <div class="mode-fields">
        <label>Target X<input id="mode-target-x" type="number" min="0" max="1" step=".01" value="${point.x}"></label>
        <label>Target Y<input id="mode-target-y" type="number" min="0" max="1" step=".01" value="${point.y}"></label>
        <label>Color threshold<input id="mode-threshold" type="number" min="0" max="1" step=".01" value="${point.threshold}"></label>
      </div><button class="button" data-op="mode-target" ${disabled}>Apply target</button>
      <span id="mode-rgb" class="mode-hint">${esc(Array.isArray(state.pickedColor) && state.pickedColor.length ? `Picked color (RGB): ${state.pickedColor.join(', ')}` : '')}</span>
    </section>`;
  }
  if (id === 9) {
    const colors = Object.keys(state.labValues || {});
    const color = state.labColor || colors[0] || 'red';
    const profile = state.labValues?.[color] || { min:[0,0,0], max:[255,255,255] };
    return `<section class="mode-settings"><h3>LAB color profile</h3>
      <div class="mode-fields"><label>Color<select id="mode-lab-color">${[...new Set([...colors,color])].map(name => `<option ${name===color?'selected':''}>${esc(name)}</option>`).join('')}</select></label>
      ${['L','A','B'].map((axis,i)=>`<label>${axis} minimum<input id="lab-min-${i}" type="number" min="0" max="255" value="${profile.min[i]}"></label><label>${axis} maximum<input id="lab-max-${i}" type="number" min="0" max="255" value="${profile.max[i]}"></label>`).join('')}</div>
      <div class="mode-button-row"><button class="button" data-op="mode-lab-load" ${state.busy?'disabled':''}>Read profiles</button><button class="button" data-op="mode-lab-apply" ${disabled}>Apply preview</button><button class="button" data-op="mode-lab-save" ${disabled}>Save all color profiles</button></div>
    </section>`;
  }
  if (id === 4) return '<p class="mode-hint">Start and Stop are available. Target adjustments need a robot software update before changes can be confirmed reliably.</p>';
  return `<p class="mode-hint">Use Start to run this mode. Stop and Reset robot stay available above the camera.${id>=13?' AI credentials can be updated in Settings.':''}</p>`;
}
