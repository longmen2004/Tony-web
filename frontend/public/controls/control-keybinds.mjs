// Custom keyboard shortcut bindings for the Control page (Manual PC).
// Stored in localStorage so users can bind any custom action (UserActions/*.d6a)
// to a single keyboard key (letters or digits 0-9) and trigger it by key or click.

export const CONTROL_KEYBINDS_KEY = 'rcsa.studio.controlKeybinds';

export const RESERVED_CODES = new Set([
  'KeyW', 'KeyA', 'KeyS', 'KeyD', 'Space',
  'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
  'Home', 'ShiftLeft', 'ShiftRight'
]);

export const DEFAULT_KEYBINDS = [
  { id: 'kb_keep_up', code: 'KeyI', keyLabel: 'I', label: 'Keep Up', action: 'keep_up', carry: 'on' },
  { id: 'kb_keep_down', code: 'KeyO', keyLabel: 'O', label: 'Keep Down', action: 'keep_down', carry: 'off' },
  { id: 'kb_left_shot', code: 'KeyK', keyLabel: 'K', label: 'Left Shot', action: 'left_shot', carry: 'none' },
  { id: 'kb_right_shot', code: 'KeyL', keyLabel: 'L', label: 'Right Shot', action: 'right_shot', carry: 'none' }
];

const ACTION_NAME_RE = /^[A-Za-z0-9_-]{1,64}$/;

export function keyToCode(raw) {
  const s = String(raw ?? '').trim().toUpperCase();
  if (/^[A-Z]$/.test(s)) return `Key${s}`;
  if (/^[0-9]$/.test(s)) return `Digit${s}`;
  if (/^KEY[A-Z]$/.test(s)) return `Key${s.slice(3)}`;
  if (/^DIGIT[0-9]$/.test(s)) return `Digit${s.slice(5)}`;
  return '';
}

export function codeToLabel(code) {
  if (typeof code !== 'string') return '';
  if (code.startsWith('Key') && code.length === 4) return code.slice(3).toUpperCase();
  if (code.startsWith('Digit') && code.length === 6) return code.slice(5);
  return '';
}

export function loadKeybinds() {
  try {
    const raw = JSON.parse(localStorage.getItem(CONTROL_KEYBINDS_KEY) || 'null');
    if (!Array.isArray(raw)) return DEFAULT_KEYBINDS.map(b => ({ ...b }));
    const cleaned = raw
      .filter(b => b && typeof b.code === 'string' && codeToLabel(b.code) && !RESERVED_CODES.has(b.code) && ACTION_NAME_RE.test(b.action || ''))
      .map(b => ({
        id: String(b.id || `kb_${b.code}`),
        code: b.code,
        keyLabel: codeToLabel(b.code),
        label: String(b.label || b.action).trim().slice(0, 40) || b.action,
        action: b.action,
        carry: ['on', 'off', 'none'].includes(b.carry) ? b.carry : 'none'
      }));
    return cleaned;
  } catch {
    return DEFAULT_KEYBINDS.map(b => ({ ...b }));
  }
}

export function saveKeybinds(list) {
  try {
    localStorage.setItem(CONTROL_KEYBINDS_KEY, JSON.stringify(list || []));
  } catch { /* storage unavailable */ }
}

export function addKeybind(list, { key, action, label, carry = 'none' }) {
  const code = keyToCode(key);
  if (!code) return { list, error: 'Press a single letter (A–Z) or number (0–9).' };
  if (RESERVED_CODES.has(code)) return { list, error: `Key "${codeToLabel(code)}" is reserved for robot movement.` };
  const cleanAction = String(action ?? '').trim();
  if (!ACTION_NAME_RE.test(cleanAction)) return { list, error: 'Choose a valid custom action name.' };
  const cleanLabel = String(label ?? '').trim().slice(0, 40) || cleanAction;
  const cleanCarry = ['on', 'off', 'none'].includes(carry) ? carry : 'none';
  const entry = {
    id: `kb_${code}_${Date.now().toString(36)}`,
    code,
    keyLabel: codeToLabel(code),
    label: cleanLabel,
    action: cleanAction,
    carry: cleanCarry
  };
  // Replace any existing binding on the same key so keys stay unique.
  const next = [...(list || []).filter(b => b.code !== code), entry];
  return { list: next, entry, error: null };
}

export function removeKeybind(list, id) {
  return (list || []).filter(b => b.id !== id);
}

export function findKeybindByCode(list, code) {
  return (list || []).find(b => b.code === code) || null;
}
