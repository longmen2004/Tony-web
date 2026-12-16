// Status -> Positions: Servo Workspace (direct servo manipulation).
//
// Selection, pulse drafts and per-ID results for four robot commands, each sent
// as ONE V2 command through the gateway (bridge.servoWorkspace):
//   pulses    SetServoPulses       one call for every selected ID (same pulse or per-ID)
//   torque    ReleaseServoTorque   selected IDs, after an explicit confirmation
//   initial   ResetServoPose       body stand_slow + calibrated head centers, confirmed
//   assembly  MoveToAssemblyPose   all bus servos 500 + head raw 1500 us, confirmed
// Nothing here polls: measured positions are read by the Status page's own
// readback (Refresh). A write is never retried or repeated automatically.

export const PULSE = Object.freeze({ min: 0, max: 1000 });
export const DURATION = Object.freeze({ min: 20, max: 30000, default: 500 });
export const ASSEMBLY_DURATION = Object.freeze({ min: 100, max: 5000, default: 1500 });

export const RESULT_STATES = Object.freeze({
  sending: 'Sending…', sent: 'Sent', released: 'Torque release sent', not_sent: 'Not sent',
  unknown: 'Outcome unknown', failed: 'Not applied'
});

export const freshWorkspace = () => ({
  selected: [], mode: 'same', pulse: 500, perId: {}, durationMs: DURATION.default,
  assemblyDurationMs: ASSEMBLY_DURATION.default,
  phase: 'idle', action: null, message: '', results: {}, at: null
});

const inRange = (value, { min, max }) => Number.isInteger(value) && value >= min && value <= max;
const configured = count => Number.isInteger(count) && count >= 1 && count <= 253 ? count : 0;

export function toggleSelection(ws, id, servoCount) {
  if (!Number.isInteger(id) || id < 1 || id > configured(servoCount)) return ws.selected;
  ws.selected = ws.selected.includes(id) ? ws.selected.filter(other => other !== id) : [...ws.selected, id].sort((a, b) => a - b);
  return ws.selected;
}
export function selectAll(ws, servoCount) {
  ws.selected = Array.from({ length: configured(servoCount) }, (_, index) => index + 1);
  return ws.selected;
}
export function clearSelection(ws) { ws.selected = []; return ws.selected; }
// A new robot or servo count: drop IDs that no longer exist.
export function pruneSelection(ws, servoCount) {
  ws.selected = ws.selected.filter(id => id >= 1 && id <= configured(servoCount));
  return ws.selected;
}

// Draft fields from the page. Numbers are kept as typed (validated on send).
export function setField(ws, name, value) {
  if (name === 'mode') { if (['same', 'per-id'].includes(value)) ws.mode = value; return; }
  if (['pulse', 'durationMs', 'assemblyDurationMs'].includes(name)) ws[name] = value === '' ? null : Number(value);
}
export function setPerIdPulse(ws, id, value) {
  if (Number.isInteger(id)) ws.perId = { ...ws.perId, [id]: value === '' ? null : Number(value) };
}

// Start value of a per-ID input: the typed draft, else the last measured position, else 500.
export function perIdValue(ws, id, measured) {
  if (Object.hasOwn(ws.perId, id)) return ws.perId[id];
  const entry = measured?.[id];
  return entry?.state === 'ok' && Number.isInteger(entry.position) ? entry.position : 500;
}

// -> { changes: [{ id, pulse }], durationMs } or throws a human-readable Error.
export function buildPulseRequest(ws, servoCount, measured = {}) {
  const count = configured(servoCount);
  const ids = ws.selected.filter(id => id >= 1 && id <= count);
  if (!ids.length) throw new Error('Select at least one servo ID first.');
  if (!inRange(ws.durationMs, DURATION)) throw new Error(`Transition duration must be a whole number from ${DURATION.min} to ${DURATION.max} ms.`);
  const changes = ids.map(id => ({ id, pulse: ws.mode === 'per-id' ? perIdValue(ws, id, measured) : ws.pulse }));
  const bad = changes.find(change => !inRange(change.pulse, PULSE));
  if (bad) throw new Error(`Pulse for ID ${bad.id} must be a whole number from ${PULSE.min} to ${PULSE.max} ticks.`);
  return { changes, durationMs: ws.durationMs };
}

// Robot reply -> per-ID result rows for the IDs this request was about.
export function perIdResults(action, ids, result, requested = {}) {
  const sent = new Set(Array.isArray(result?.sent_ids) ? result.sent_ids : []);
  const accepted = new Map((Array.isArray(result?.accepted) ? result.accepted : []).map(entry => [entry?.id, entry?.pulse]));
  if (action === 'assembly') {
    for (const target of Array.isArray(result?.body_targets) ? result.body_targets : []) {
      if (Number.isInteger(target?.id)) { sent.add(target.id); accepted.set(target.id, target.pulse); }
    }
  }
  const out = {};
  for (const id of ids) {
    if (!sent.has(id)) { out[id] = { state: 'not_sent' }; continue; }
    out[id] = action === 'torque' ? { state: 'released' } : { state: 'sent', pulse: accepted.get(id) ?? requested[id] ?? null };
  }
  return out;
}

const pad = id => String(id).padStart(2, '0');
function summary(action, result, ids) {
  if (action === 'pulses') {
    const sent = (result?.sent_ids || []).length;
    return `Pulse command sent to ${sent} of ${ids.length} servo(s) over ${result?.duration_ms ?? '?'} ms. Press Refresh to read the measured positions.`;
  }
  if (action === 'torque') {
    return `Torque release sent to ${(result?.sent_ids || []).map(pad).join(', ') || 'no IDs'}. ${result?.note || 'The controller does not report torque state.'}`;
  }
  if (action === 'initial') {
    const head = result?.head?.targets;
    return `Initial pose started (body ${result?.body?.action || 'stand_slow'}${result?.body?.accepted === false ? ' not accepted' : ''}${head ? `; head to ${head.servo1} / ${head.servo2} us` : ''}). Press Refresh to read positions.`;
  }
  return `Assembly pose sent: ${(result?.body_targets || []).length} bus servo(s) to 500 and ${(result?.head_targets || []).length} head servo(s) to 1500 us over ${result?.duration_ms ?? '?'} ms.`;
}

export const ASSEMBLY_WARNING = 'Every body bus servo moves to pulse 500 and BOTH head servos move to raw 1500 us at the same time. The robot can drop or fold: hold or support it first, keep hands clear of the joints, and use this only for assembly or calibration.';

// ctx: { state, send(request) -> { result }, confirm({ title, body, checkbox, confirmLabel }) -> bool, changed() }
// Each method resolves to true when the command executed, false when cancelled,
// and throws (after recording the error on the page) when it failed.
export function createServoWorkspace({ state, send, confirm, changed = () => {} }) {
  if (!state.servoWorkspace) state.servoWorkspace = freshWorkspace();
  const ws = () => state.servoWorkspace;
  const count = () => state.hardware?.servo_count;

  async function run(action, ids, request, requested = {}) {
    const view = ws();
    if (view.phase === 'sending') throw new Error('Another servo workspace command is still running.');
    Object.assign(view, { phase: 'sending', action, message: 'Sending…', at: null,
      results: Object.fromEntries(ids.map(id => [id, { state: 'sending' }])) });
    changed();
    try {
      const reply = await send(request);
      const result = reply?.result ?? null;
      Object.assign(view, { phase: 'done', message: summary(action, result, ids), results: perIdResults(action, ids, result, requested), at: Date.now() });
      return true;
    } catch (error) {
      const unknown = error?.details?.outcomeUnknown === true;
      Object.assign(view, {
        phase: unknown ? 'unknown' : 'error',
        message: error?.details?.reason || error?.message || 'The servo command failed.',
        results: Object.fromEntries(ids.map(id => [id, { state: unknown ? 'unknown' : 'failed' }])),
        at: Date.now()
      });
      throw error;
    } finally { changed(); }
  }

  return {
    toggle(id) { toggleSelection(ws(), id, count()); changed(); },
    selectAll() { selectAll(ws(), count()); changed(); },
    clear() { clearSelection(ws()); changed(); },
    reset() { state.servoWorkspace = freshWorkspace(); },

    async applyPulses() {
      const request = buildPulseRequest(ws(), count(), state.servoStatus?.byId);
      const ids = request.changes.map(change => change.id);
      const requested = Object.fromEntries(request.changes.map(change => [change.id, change.pulse]));
      return run('pulses', ids, { action: 'pulses', ...request }, requested);
    },

    async releaseTorque() {
      const ids = ws().selected.filter(id => id >= 1 && id <= configured(count()));
      if (!ids.length) throw new Error('Select at least one servo ID first.');
      const ok = await confirm({
        title: 'Release torque?',
        body: `Servo ID${ids.length > 1 ? 's' : ''} ${ids.map(pad).join(', ')} will go limp and can no longer hold their joints. A loaded joint will drop. The controller does not report torque state afterwards.`,
        checkbox: 'The robot is supported and nothing is loaded on these joints.',
        confirmLabel: 'Release torque'
      });
      if (!ok) return false;
      return run('torque', ids, { action: 'torque', ids });
    },

    async resetPose() {
      const ok = await confirm({
        title: 'Move to the initial pose?',
        body: 'The body runs the stand_slow action and both head servos move to their saved calibrated centers.',
        checkbox: 'The robot is upright or supported and its path is clear.',
        confirmLabel: 'Reset initial pose'
      });
      if (!ok) return false;
      return run('initial', [], { action: 'initial' });
    },

    async assemblyPose() {
      const durationMs = ws().assemblyDurationMs;
      if (!inRange(durationMs, ASSEMBLY_DURATION)) throw new Error(`Assembly duration must be a whole number from ${ASSEMBLY_DURATION.min} to ${ASSEMBLY_DURATION.max} ms.`);
      const ok = await confirm({
        title: 'Move to the assembly pose?',
        body: ASSEMBLY_WARNING,
        checkbox: 'The robot is held or supported. All body servos to 500 and both head servos to raw 1500 us.',
        confirmLabel: 'Move to assembly pose'
      });
      if (!ok) return false;
      const ids = Array.from({ length: configured(count()) }, (_, index) => index + 1);
      return run('assembly', ids, { action: 'assembly', durationMs });
    }
  };
}
