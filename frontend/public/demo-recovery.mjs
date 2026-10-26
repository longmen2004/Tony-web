// Demo only: a simulated Mode 1 fall recovery that follows the Pi's contract in
// pi_pc_movement/MODE1_RECOVERY_APPROVAL.md. It runs in the browser and never talks
// to a robot.
//
// Timeline: pausing → preparing → standing_up → verifying
//             → (attempt failed) retrying → preparing → standing_up → verifying → ...
//             → awaiting_approval (recovering:true for one more step, then false)
//             or failed after max_attempts (3)
// ApproveRecovery(id) → monitoring, controls_held:false, last_decision "approved"
// DeclineRecovery(id) → cancelled, controls held, last_decision "declined", Control stopped
// Stop / Unload / AUTO off → last_decision "cancelled"; controls held until a new Start.

const WORKING = ['pausing', 'preparing', 'standing_up', 'verifying', 'retrying'];
const MAX_ATTEMPTS = 3;

// 32 lowercase hex characters, like the Pi's uuid4().hex.
const newId = () => Array.from({ length: 32 }, () => '0123456789abcdef'[Math.floor(Math.random() * 16)]).join('');

// An error shaped like the gateway's answer when the Pi rejects a request.
function rejected(reason) {
  const error = new Error(`Robot rejected the request: ${reason}`);
  error.code = 'ROBOT_REJECTED'; error.details = { reason };
  return error;
}

export function createDemoRecovery({ autoEnabled, mode1Running, onDeclined = () => {} }) {
  let phase = 'monitoring', recoveryId = null, attempt = 0, lastError = null, pose = null;
  let held = false, finishing = false, lastDecision = null, timer = null;
  // Test knobs: 'ok' | 'lost' (robot applies it, the reply never arrives) |
  // 'dropped' (request fails, not applied) | 'rejected' (robot says no, not applied).
  let replies = { approve: 'ok', decline: 'ok' };

  function status() {
    const enabled = autoEnabled();
    // Like the Pi: AUTO off shows "disabled"; AUTO back on while controls are held shows "cancelled".
    const shown = phase !== 'monitoring' ? phase : !enabled ? 'disabled' : held ? 'cancelled' : 'monitoring';
    return {
      enabled, armed: true, phase: shown, recovering: WORKING.includes(phase) || finishing,
      pending: phase === 'pausing', detected_pose: pose, last_error: lastError, supported_modes: [1],
      recovery_id: recoveryId, attempt, max_attempts: MAX_ATTEMPTS,
      awaiting_approval: phase === 'awaiting_approval', controls_held: held,
      requires_fresh_input: true, last_decision: lastDecision ? { ...lastDecision } : null
    };
  }

  // Run the timeline. outcome "recover": attempt 1 fails, attempt 2 succeeds.
  // outcome "fail": every attempt fails.
  function simulateFall({ outcome = 'recover', stepMs = 700, fallPose = 'front' } = {}) {
    if (!autoEnabled()) throw new Error('Demo: turn AUTO stand up on first.');
    if (!mode1Running()) throw new Error('Demo: start Mode 1 Control first.');
    if (WORKING.includes(phase) || phase === 'awaiting_approval') throw new Error('Demo: a recovery is already in progress.');
    // Like the Pi: a failed or cancelled session holds until a new Control Start.
    if (['failed', 'cancelled'].includes(phase) || held) throw new Error('Demo: press Stop, then Start, first.');
    clearTimeout(timer);
    const failAttempts = outcome === 'fail' ? MAX_ATTEMPTS : 1;
    phase = 'pausing'; recoveryId = newId(); attempt = 0; lastError = null; pose = fallPose; held = true;
    const steps = [];
    for (let n = 1; n <= MAX_ATTEMPTS; n++) {
      steps.push(['preparing', n], ['standing_up', n], ['verifying', n]);
      if (n > failAttempts) break;                       // this attempt succeeded
      if (n < MAX_ATTEMPTS) steps.push(['retrying', n]); // attempt n failed
    }
    steps.push(failAttempts >= MAX_ATTEMPTS ? ['failed'] : ['awaiting_approval'], ['finished']);
    const next = () => {
      const [step, n] = steps.shift();
      if (step === 'finished') { finishing = false; return; }
      phase = step;
      if (n) attempt = n;
      if (step === 'retrying') lastError = `Attempt ${n}: robot did not become upright`;
      if (step === 'preparing') lastError = null;
      if (step === 'failed') { lastError = `Robot did not become upright after ${MAX_ATTEMPTS} attempts; controls remain stopped`; finishing = false; return; }
      if (step === 'awaiting_approval') { lastError = null; finishing = true; } // worker still finishing
      timer = setTimeout(next, stepMs);
    };
    timer = setTimeout(next, stepMs);
    return status();
  }

  function check(id) {
    if (typeof id !== 'string' || !id) throw rejected('A recovery_id is required');
    if (phase !== 'awaiting_approval' || id !== recoveryId) throw rejected('Stale recovery_id or recovery is not awaiting approval');
    if (finishing) throw rejected('Recovery is still finishing; wait for the next status update');
  }

  // Shared by approve / decline: applies the reply knob, then the change.
  function answer(kind, apply) {
    const reply = replies[kind];
    if (reply === 'rejected') throw rejected(kind === 'approve' ? 'Robot is no longer upright; continuation remains blocked' : 'Demo: decline refused');
    if (reply === 'dropped') throw new Error('Demo: request timed out (not applied)');
    apply();
    if (reply === 'lost') throw new Error('Demo: reply lost (the robot did apply it)');
    return status();
  }

  function approve(id) {
    check(id);
    if (!autoEnabled() || !mode1Running()) throw rejected('Control mode is no longer eligible for continuation');
    return answer('approve', () => {
      held = false; lastDecision = { recovery_id: id, decision: 'approved', time: Date.now() / 1000 };
      recoveryId = null; lastError = null; phase = 'monitoring';
    });
  }

  function decline(id) {
    check(id);
    return answer('decline', () => {
      cancel();
      lastDecision = { recovery_id: id, decision: 'declined', time: Date.now() / 1000 };
      onDeclined(); // the robot marks Control stopped
    });
  }

  // Stop / Unload / AUTO off / mode exit: a recovery or pending question is cancelled.
  function cancel() {
    clearTimeout(timer); finishing = false;
    if (recoveryId) lastDecision = { recovery_id: recoveryId, decision: 'cancelled', time: Date.now() / 1000 };
    recoveryId = null;
    if (phase !== 'monitoring' && phase !== 'disabled') { held = true; phase = 'cancelled'; }
  }
  // AUTO stand up off: cancel, then report "disabled" (controls stay held if they were).
  function disable() { cancel(); if (phase === 'cancelled') phase = 'monitoring'; }

  // Explicit Control Start: releases a failed / cancelled session. Cannot skip approval.
  function newSession() {
    if (phase === 'awaiting_approval') throw rejected('Explicit recovery approval is required before continuing');
    if (WORKING.includes(phase)) throw rejected('Recovery is still stopping; wait before starting Control');
    held = false; lastError = null; recoveryId = null; phase = 'monitoring';
  }

  return {
    status, simulateFall, approve, decline, cancel, disable, newSession,
    setReplies(next) { replies = { ...replies, ...next }; return { ...replies }; }
  };
}
