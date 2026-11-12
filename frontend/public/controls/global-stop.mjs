// Global safety Stop (header STOP button and Space) outside the Control page.
// Phase 2 step 5, contracts/phase2-frontend.md.
//
// The Control page keeps its own V1 Stop Task (reset -> stand_slow) through the
// mode controller; that is not migrated. Here, one user action sends exactly
// one Stop:
//   - API V2 `hold` when the bridge is on V2 and the page state is eligible, or
//   - the unchanged V1 Stop requests otherwise.
// If V2 may have received the Stop, the V1 Stop is NOT sent afterwards, even
// when V2 failed or its outcome is unknown. Pressing Stop again is a new action.

// V2 `hold` runs the gateway's stop-everything (mode function, action group,
// gamepad service, manual movement sessions, unload). It does not include
// StopUserAction, so a running Pose Designer preview keeps the V1 Stop, and it
// is never used for demo mode.
export function v2StopEligibility(state) {
  if (state.demo) return { eligible: false, ineligibleReason: 'demo' };
  if (state.page === 'control') return { eligible: false, ineligibleReason: 'control_stop_task' };
  if (state.poseDesigner?.running) return { eligible: false, ineligibleReason: 'pose_designer_running' };
  if (!state.robot?.id) return { eligible: false, ineligibleReason: 'no_robot' };
  return { eligible: true, ineligibleReason: null };
}

export function createGlobalStop({ v2, v1Stop, afterV2Stop = () => {} }) {
  if (typeof v1Stop !== 'function') throw new TypeError('v1Stop must be a function');
  return async function globalStop({ state, v1Args } = {}) {
    const { eligible, ineligibleReason } = v2StopEligibility(state);
    let result;
    try {
      result = await v2.stop({ robotId: state.robot?.id, eligible, ineligibleReason });
    } catch (error) {
      // V2 owned this press (sent, failed or unknown). No V1 second Stop.
      afterV2Stop();
      throw error;
    }
    if (result?.handled) {
      afterV2Stop();
      return { route: 'v2', phase: result.phase, commandId: result.commandId };
    }
    await v1Stop(v1Args);
    return { route: 'v1', reason: result?.reason ?? null };
  };
}
