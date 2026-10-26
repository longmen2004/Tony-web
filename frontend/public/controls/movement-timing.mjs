// Slow / Normal / Fast speed profiles.
//
// Each profile is a "movement duration multiplier": every servo frame of an action
// lasts (stored duration × multiplier). So LARGER values mean SLOWER movement.
//   1.00 = the original action timing
//   2.00 = every frame takes twice as long
// These are timing settings, not measured walking speeds.
// The values are saved on the Pi (GetMovementTiming / SetMovementTiming). The page no
// longer offers a profile choice: the gateway sets all three to the keyboard timing
// factor taken from Walking speed (backend/src/services/keyboardTiming.cjs). These
// rules remain for demo mode and the gateway's /movement-timing route.

export const MULTIPLIER_MIN = 0.85;
export const MULTIPLIER_MAX = 3;
export const PROFILE_NAMES = ['slow', 'normal', 'fast'];

// Returns an error message, or '' when the profiles can be saved.
export function checkProfiles(profiles) {
  if (!profiles || typeof profiles !== 'object') return 'Enter all three multipliers.';
  for (const name of PROFILE_NAMES) {
    const value = profiles[name];
    if (typeof value !== 'number' || !Number.isFinite(value)) return `Enter a number for ${name}.`;
    if (value < MULTIPLIER_MIN || value > MULTIPLIER_MAX) return `${capitalize(name)} must be from ${MULTIPLIER_MIN} to ${MULTIPLIER_MAX.toFixed(1)}.`;
  }
  if (!(profiles.slow >= profiles.normal && profiles.normal >= profiles.fast)) {
    return 'Slow must be at least Normal, and Normal at least Fast (larger = slower).';
  }
  return '';
}

// Text fields -> numbers. An empty field becomes NaN, which checkProfiles reports.
export function profilesFromInputs(read) {
  return Object.fromEntries(PROFILE_NAMES.map(name => {
    const text = String(read(name) ?? '').trim();
    return [name, text === '' ? NaN : Number(text)];
  }));
}

export const formatMultiplier = value => (Number.isFinite(value) ? `×${value.toFixed(2)}` : '');
const capitalize = text => text[0].toUpperCase() + text.slice(1);
