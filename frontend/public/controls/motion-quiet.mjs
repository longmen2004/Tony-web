// "Quiet while the body moves": background reads the page can postpone.
//
// While the robot walks from this page, the page stops its periodic robot reads
// (joint positions, IMU, Walking speed table, Status positions). Two reasons:
//   * Reading joint positions (GetBusServosPulse) asks all servos one by one over the
//     SAME servo bus the walking gait writes its frames to, so every read can delay
//     the next gait frame (a visible pause). The physical joystick has no such reads.
//   * The browser sends only a few requests to the gateway at once. Slow background
//     reads must not leave the 400 ms movement renewal waiting in line.
// The renewals, the mode Heartbeat and the fall-recovery status keep running.
//
// The quiet time lasts while a key is held or a movement button action runs, and a
// little longer after release, while the robot finishes the gait and stands up.

export const SETTLE_MS = 4000; // after release: gait end + stand_slow (~1-2 s) and some margin

export function createMotionQuiet({ now = () => Date.now(), settleMs = SETTLE_MS } = {}) {
  let moving = false, until = 0;
  return {
    // Call with "is the body moving right now?"; returns true while reads should wait.
    quiet(active) {
      if (active) moving = true;
      else if (moving) { moving = false; until = now() + settleMs; }
      return active || now() < until;
    }
  };
}
