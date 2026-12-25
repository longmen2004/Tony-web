// Custom SELECT + Button combo bindings for Control → Gamepad.
// Synced with the Pi via GetJoystickCustomActions / SetJoystickCustomAction (joystick_custom_actions.json)
// and cached in localStorage (including optional per-binding Carry mode preference).

export const GAMEPAD_BINDS_KEY = 'rcsa.studio.gamepadBinds';

export const GAMEPAD_COMBOS = Object.freeze([
  Object.freeze({ id: 'A', piSlot: 'SELECT+CROSS', symbol: 'A', name: 'A', chipLabel: 'SELECT + A', optionLabel: 'SELECT + A (Bottom)' }),
  Object.freeze({ id: 'B', piSlot: 'SELECT+CIRCLE', symbol: 'B', name: 'B', chipLabel: 'SELECT + B', optionLabel: 'SELECT + B (Right)' }),
  Object.freeze({ id: 'X', piSlot: 'SELECT+SQUARE', symbol: 'X', name: 'X', chipLabel: 'SELECT + X', optionLabel: 'SELECT + X (Left)' }),
  Object.freeze({ id: 'Y', piSlot: 'SELECT+TRIANGLE', symbol: 'Y', name: 'Y', chipLabel: 'SELECT + Y', optionLabel: 'SELECT + Y (Top)' }),
  Object.freeze({ id: 'L1', piSlot: 'SELECT+L1', symbol: 'L1', name: 'L1', chipLabel: 'SELECT + L1', optionLabel: 'SELECT + L1' }),
  Object.freeze({ id: 'L2', piSlot: 'SELECT+L2', symbol: 'L2', name: 'L2', chipLabel: 'SELECT + L2', optionLabel: 'SELECT + L2' }),
  Object.freeze({ id: 'R1', piSlot: 'SELECT+R1', symbol: 'R1', name: 'R1', chipLabel: 'SELECT + R1', optionLabel: 'SELECT + R1' }),
  Object.freeze({ id: 'R2', piSlot: 'SELECT+R2', symbol: 'R2', name: 'R2', chipLabel: 'SELECT + R2', optionLabel: 'SELECT + R2' })
]);

const LEGACY_COMBO_ALIAS = {
  CROSS: 'A', 'SELECT+CROSS': 'A', PSB_CROSS: 'A',
  CIRCLE: 'B', 'SELECT+CIRCLE': 'B', PSB_CIRCLE: 'B',
  SQUARE: 'X', 'SELECT+SQUARE': 'X', PSB_SQUARE: 'X',
  TRIANGLE: 'Y', 'SELECT+TRIANGLE': 'Y', PSB_TRIANGLE: 'Y',
  'SELECT+L1': 'L1', PSB_L1: 'L1',
  'SELECT+L2': 'L2', PSB_L2: 'L2',
  'SELECT+R1': 'R1', PSB_R1: 'R1',
  'SELECT+R2': 'R2', PSB_R2: 'R2'
};
const COMBO_BY_ID = new Map(GAMEPAD_COMBOS.map(c => [c.id, c]));
const ACTION_NAME_RE = /^[A-Za-z0-9_-]{1,64}$/;

export function comboInfo(id) {
  const key = String(id || '').trim().toUpperCase();
  return COMBO_BY_ID.get(LEGACY_COMBO_ALIAS[key] || key) || null;
}

export function availableGamepadCombos(list) {
  const used = new Set((list || []).map(b => b.combo));
  return GAMEPAD_COMBOS.filter(c => !used.has(c.id));
}

export function loadGamepadBinds() {
  try {
    const raw = JSON.parse(localStorage.getItem(GAMEPAD_BINDS_KEY) || 'null');
    if (!Array.isArray(raw)) return [];
    const seen = new Set();
    return raw
      .filter(b => b && comboInfo(b.combo) && ACTION_NAME_RE.test(b.action || ''))
      .map(b => {
        const info = comboInfo(b.combo);
        return {
          id: String(b.id || `gp_${info.id}`),
          combo: info.id,
          piSlot: info.piSlot,
          chipLabel: info.chipLabel,
          action: b.action,
          carry: ['on', 'off', 'none'].includes(b.carry) ? b.carry : 'none'
        };
      })
      .filter(b => !seen.has(b.combo) && seen.add(b.combo));
  } catch {
    return [];
  }
}

export function saveGamepadBinds(list) {
  try {
    localStorage.setItem(GAMEPAD_BINDS_KEY, JSON.stringify(list || []));
  } catch { /* storage unavailable */ }
}

export function addGamepadBind(list, { combo, action, carry = 'none' }) {
  const info = comboInfo(combo);
  if (!info) return { list, error: 'Choose a valid gamepad combo.' };
  const cleanAction = String(action ?? '').trim();
  if (!ACTION_NAME_RE.test(cleanAction)) return { list, error: 'Choose a valid custom action name.' };
  const cleanCarry = ['on', 'off', 'none'].includes(carry) ? carry : 'none';
  const entry = {
    id: `gp_${info.id}`,
    combo: info.id,
    piSlot: info.piSlot,
    chipLabel: info.chipLabel,
    action: cleanAction,
    carry: cleanCarry
  };
  const next = [...(list || []).filter(b => b.combo !== info.id), entry];
  return { list: next, entry, error: null };
}

export function removeGamepadBind(list, id) {
  return (list || []).filter(b => b.id !== id);
}

// Convert Pi GetJoystickCustomActions / SetJoystickCustomAction result ({ bindings: { "SELECT+CROSS": "chest", ... } })
// into UI chip list, keeping any locally stored carry preference for matching combo+action.
export function mergePiGamepadBindings(existingLocalBinds, piResult) {
  const bindings = piResult && typeof piResult === 'object' ? piResult.bindings : null;
  if (!bindings || typeof bindings !== 'object') return existingLocalBinds || [];
  const prevByCombo = new Map((existingLocalBinds || []).map(b => [b.combo, b]));
  const next = [];
  for (const info of GAMEPAD_COMBOS) {
    const raw = bindings[info.piSlot];
    const action = typeof raw === 'string' ? raw.trim() : '';
    if (!action || !ACTION_NAME_RE.test(action)) continue;
    const prev = prevByCombo.get(info.id);
    const carry = prev && prev.action === action && ['on', 'off', 'none'].includes(prev.carry) ? prev.carry : 'none';
    next.push({
      id: `gp_${info.id}`,
      combo: info.id,
      piSlot: info.piSlot,
      chipLabel: info.chipLabel,
      action,
      carry
    });
  }
  return next;
}
