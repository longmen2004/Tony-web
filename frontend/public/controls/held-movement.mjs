// Held-key walking for Manual PC, using the Pi's PC movement API.
//
//   key down  -> start(direction, NEW token)
//   held      -> renew(token) every 400 ms (the Pi stops by itself 1800 ms after the last one)
//   Shift change while held -> start again with the SAME token (Pi changes gait)
//   key up    -> stop(token) right away, even if the start is still on its way
//
// The speed is not chosen here: the gateway uses the shared "Walking speed" durations
// for each new key press (backend/src/services/keyboardTiming.cjs).
// The Pi plays the gait transitions and finishes with stand_slow, so this file never
// sends actions or a stand. A failed or uncertain start/stop is never retried here.
//
// Renewals (the keepalive) are handled so a slow request cannot stall them:
//   * only one renewal is in flight; the page gives it a short timeout (app.js), so a
//     stuck request frees the slot instead of blocking renewals for many seconds;
//   * a renewal that got NO answer (timeout / network) is just a missed keepalive: the
//     next tick sends a fresh one. A renewal can only extend the robot's existing lease;
//     it can never start movement, and the Pi refuses it once the lease has expired.
//   * if no renewal has been confirmed for a whole lease (1.8 s), the robot has stopped
//     by itself: the page stops the press and reports it. A clear refusal stops at once.
// Each press records how many renewals were confirmed and the longest gap between
// confirmations (`lastHold`), so a stall is visible on the page after release.

// A renewal that never reached / was never answered by the robot (as opposed to a refusal).
export function unansweredRenewal(error) {
  return ['TimeoutError', 'AbortError', 'TypeError'].includes(error?.name)
    || ['ROBOT_TIMEOUT', 'ROBOT_UNREACHABLE', 'ROBOT_HTTP_ERROR', 'ROBOT_BUSY'].includes(error?.code);
}

// Keyboard code -> direction name used by the Pi.
export function movementDirection(code, shift = false) {
  const directions = {
    KeyW: 'forward',
    KeyS: 'backward',
    KeyA: shift ? 'shift_left' : 'rotate_left',
    KeyD: shift ? 'shift_right' : 'rotate_right'
  };
  return directions[code] || null;
}

export function createHeldMovement({
  request,                         // async (action, token, direction) -> gateway reply
  newToken = () => crypto.randomUUID(),
  changed = () => {}, failed = () => {},
  schedule = setInterval, unschedule = clearInterval, renewMs = 400,
  leaseMs = 1800,                  // the Pi stops by itself this long after the last renewal
  now = () => Date.now()
}) {
  let desired = null;  // direction the user is holding now; null = released
  let session = null;  // { token, direction, stopSent, confirmedAt, renewals, maxGapMs }
  let timer = null;    // renewal timer
  let working = false; // true while reconcile() is sending start/stop requests
  let lastHold = null; // { renewals, maxGapMs, missed } of the previous press

  // Remember when the robot last confirmed this press (start or renewal).
  function confirmed(current) {
    const at = now();
    if (current.confirmedAt !== undefined) current.maxGapMs = Math.max(current.maxGapMs, at - current.confirmedAt);
    current.confirmedAt = at;
  }
  function record(current) {
    if (current && current.confirmedAt !== undefined) lastHold = { renewals: current.renewals, maxGapMs: current.maxGapMs, missed: current.missed };
  }

  function clearRenewal() { unschedule(timer); timer = null; }

  function startRenewal() {
    if (timer) return;
    timer = schedule(async () => {
      const current = session;
      if (!current || current.renewing || current.stopSent) return;
      current.renewing = true;
      try {
        await request('renew', current.token, current.direction);
        current.renewals++; confirmed(current);
      } catch (error) {
        if (session !== current || !desired) return;
        // No answer: a missed keepalive. Keep renewing while the lease can still be alive.
        if (unansweredRenewal(error) && now() - current.confirmedAt < leaseMs) { current.missed++; return; }
        // Refused, or no confirmation for a whole lease: the robot stops by itself.
        // Stop the press and report. The key must be pressed again to move.
        desired = null;
        failed(unansweredRenewal(error)
          ? Object.assign(new Error(`No renewal reached the robot for ${leaseMs} ms, so it stopped by itself. Press the key again to move.`), { code: 'RENEWAL_LAPSED', cause: error })
          : error);
        reconcile();
      } finally { current.renewing = false; }
    }, renewMs);
  }

  // Send stop for the current session (once) and forget it.
  async function endSession() {
    const ending = session;
    record(ending);
    session = null;
    clearRenewal();
    if (ending && !ending.stopSent) { ending.stopSent = true; await request('stop', ending.token).catch(failed); }
  }

  // Bring the robot in line with what the user is holding, one request at a time.
  async function reconcile() {
    if (working) return; // the running loop will notice the new `desired` value
    working = true;
    try {
      for (;;) {
        // A released session already has its stop on the way; a new press needs a new token.
        if (session?.stopSent) { record(session); session = null; clearRenewal(); }
        if (!desired) { if (!session) break; await endSession(); continue; }
        const want = desired;
        if (session && session.direction === want) break;
        if (!session) session = { token: newToken(), stopSent: false, renewals: 0, maxGapMs: 0, missed: 0 };
        const current = session;
        current.direction = want;
        const reply = await request('start', current.token, want);
        if (reply?.stopped && !current.stopSent) {
          // The gateway says this press was already released, but we did not release it.
          // Treat it as released and never start again by itself.
          desired = null;
          if (session === current) { session = null; clearRenewal(); }
          continue;
        }
        if (session === current && !current.stopSent) { confirmed(current); startRenewal(); }
      }
    } catch (error) {
      const ending = session;
      desired = null;
      clearRenewal();
      session = null;
      // A request for a key that was already released is expected to be refused.
      if (ending && !ending.stopSent) { ending.stopSent = true; await request('stop', ending.token).catch(() => {}); failed(error); }
    } finally {
      working = false;
      changed();
    }
  }

  return {
    // Called on key down / Shift change. null means released.
    setDirection(direction) { desired = direction; return reconcile(); },
    stop() {
      desired = null;
      // Release must not wait behind a slow start reply: ask for stop now.
      if (session && !session.stopSent) {
        session.stopSent = true;
        clearRenewal();
        request('stop', session.token).catch(failed);
      }
      return reconcile();
    },
    get active() { return !!desired || !!session || working; },
    // Renewal record of the previous press: { renewals, maxGapMs, missed }.
    get lastHold() { return lastHold; },
    get direction() { return desired; },
    get token() { return session?.token; }
  };
}
