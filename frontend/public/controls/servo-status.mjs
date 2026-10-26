// Status page: measured servo positions (read-only).
//
// The gateway route POST /api/robots/:id/servo-status reads the configured IDs with
// the Pi's GetBusServosStatus in small batches and re-reads skipped IDs. This file:
//   * decides which IDs to ask for (1 .. configured servo count),
//   * polls one request at a time (the next one starts after the previous answer),
//   * stops when the page is hidden, Status/Positions is not open, the robot is
//     disconnected, or the robot reports that the method is unsupported,
//   * turns errors into page states that look different on screen.
// It never sends a movement or a write.

export const POLL_MS = 1500;          // pause between two reads
export const REJECTED_POLL_MS = 5000; // slower while the robot refuses (e.g. a mode is running)

// Page-level states (one per request) and per-ID states (one per servo).
export const PAGE_STATES = {
  idle: 'Not read yet', loading: 'Reading…', ok: 'Live', rejected: 'Robot refused',
  busy: 'Waiting for another read', no_response: 'No response', disconnected: 'Disconnected',
  unsupported: 'Unsupported', error: 'Error'
};
export const ID_STATES = {
  ok: 'Position', loading: 'Loading', no_response: 'No response', skipped: 'Skipped (time budget)',
  error: 'Error', not_read: 'Not read', disconnected: 'Disconnected', unsupported: 'Unsupported',
  not_configured: 'Not configured'
};

// IDs 1..count from the robot's configured servo count (not physical discovery).
export function configuredIds(count) {
  return Number.isInteger(count) && count >= 1 && count <= 253 ? Array.from({ length: count }, (_, i) => i + 1) : [];
}

// A failed request -> page state. One missing servo is never a failed request:
// those arrive as per-ID states inside a successful reply.
export function classifyError(error) {
  const code = error?.code || '';
  if (code === 'ROBOT_METHOD_MISSING' || code === 'UNSUPPORTED_HARDWARE' || code === 'GATEWAY_UNSUPPORTED') return 'unsupported';
  if (code === 'ROBOT_REJECTED') return 'rejected';
  if (code === 'ROBOT_BUSY') return 'busy';
  if (['ROBOT_STALE', 'ROBOT_NOT_FOUND', 'IDENTITY_CONFLICT', 'ROBOT_ADDRESS_CHANGED', 'NOT_CONNECTED'].includes(code)) return 'disconnected';
  if (['ROBOT_TIMEOUT', 'ROBOT_UNREACHABLE', 'ROBOT_HTTP_ERROR'].includes(code) || error?.name === 'TimeoutError') return 'no_response';
  return 'error';
}

export const freshServoStatus = () => ({ phase: 'idle', byId: {}, ids: [], error: '', readAt: null, live: true, retried: 0 });

// Short summary for the toolbar: "15 of 16 responding · 1 no response".
export function summarize(view) {
  const values = view.ids.map(id => view.byId[id]).filter(Boolean);
  const ok = values.filter(v => v.state === 'ok').length;
  const counts = {};
  for (const v of values) if (v.state !== 'ok') counts[v.state] = (counts[v.state] || 0) + 1;
  const extra = Object.entries(counts).map(([state, n]) => `${n} ${(ID_STATES[state] || state).toLowerCase()}`);
  return values.length ? [`${ok} of ${view.ids.length} responding`, ...extra].join(' · ') : '';
}

// What one card/row shows for an ID.
export function idView(view, id, configured = true) {
  if (!configured) return { state: 'not_configured', position: null, error: null };
  const entry = view.byId[id];
  if (entry) return entry;
  if (['unsupported', 'disconnected', 'no_response', 'rejected', 'error', 'busy'].includes(view.phase) && !view.readAt) {
    return { state: view.phase === 'rejected' || view.phase === 'busy' ? 'not_read' : view.phase, position: null, error: view.error };
  }
  return { state: view.phase === 'loading' || view.phase === 'idle' ? 'loading' : 'not_read', position: null, error: null };
}

// ctx: { state, read(ids) -> {servos}, wanted() -> bool, changed(), schedule, unschedule }
export function createServoStatusPoller(ctx) {
  const { state, read, wanted, changed = () => {}, schedule = setTimeout, unschedule = clearTimeout } = ctx;
  let timer = null, inFlight = false, generation = 0;
  if (!state.servoStatus) state.servoStatus = freshServoStatus();
  const view = () => state.servoStatus;

  // force: one read for the Refresh button, even while live readback is off.
  async function poll(force = false) {
    timer = null;
    if (inFlight || !wanted() || (!force && !view().live)) return;
    const ids = configuredIds(state.hardware?.servo_count);
    if (!ids.length) { Object.assign(view(), { phase: 'error', error: 'The robot did not report a configured servo count.' }); changed(); return; }
    inFlight = true;
    const mine = generation, current = view();
    current.ids = ids;
    if (!current.readAt) current.phase = 'loading';
    changed();
    let delay = POLL_MS;
    try {
      const result = await read(ids);
      if (mine !== generation || current !== view()) return; // robot/count changed meanwhile
      current.byId = Object.fromEntries((result?.servos || []).filter(s => ids.includes(s?.id)).map(s => [s.id, s]));
      Object.assign(current, { phase: 'ok', error: '', readAt: Date.now(), retried: result?.retried || 0 });
    } catch (error) {
      if (mine !== generation || current !== view()) return;
      const phase = classifyError(error);
      // Busy: another read is running (another tab). Keep the values and try again soon.
      if (phase !== 'busy') { current.byId = {}; current.readAt = null; }
      Object.assign(current, { phase, error: error.details?.reason || error.message || 'The request failed.' });
      if (phase === 'rejected') delay = REJECTED_POLL_MS;
      if (phase === 'unsupported' || phase === 'disconnected') current.live = false; // no point asking again
    } finally {
      inFlight = false;
      if (mine === generation) { changed(); sync(delay); }
    }
  }

  // Start or stop polling to match what the page shows now.
  function sync(delay = 0) {
    if (wanted() && view().live) { if (!timer && !inFlight) timer = schedule(poll, delay); }
    else if (timer) { unschedule(timer); timer = null; }
  }

  return {
    sync: () => sync(0),
    // Manual Refresh: one read now, even when live readback is off.
    async refresh() { if (timer) { unschedule(timer); timer = null; } await poll(true); },
    setLive(on) { view().live = !!on; sync(0); changed(); },
    // New robot, new count, disconnect: forget the readings (a running answer is ignored).
    reset() { generation++; if (timer) { unschedule(timer); timer = null; } state.servoStatus = freshServoStatus(); },
    get inFlight() { return inFlight; }
  };
}
