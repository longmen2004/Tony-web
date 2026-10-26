// Head pan/tilt while an arrow (button or keyboard) is held.
// One small PWM step per acknowledged request, so steps never pile up.
// Servo 1 is tilt, servo 2 is pan; targets are raw calibrated pulses (set_pwm_servo).
// Targets are clamped to the PWM limits 500..2500 µs.

const STEP = 20;        // µs per step
const INTERVAL = 90;    // ms between steps while held

// Keyboard key -> head direction. Home (center) is handled separately in app.js.
export function headDirection(key) {
  return { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right' }[key] || null;
}

export function createHeadControl({ enabled, read, write, updated = () => {}, failed = () => {}, schedule = setTimeout, unschedule = clearTimeout }) {
  let direction = null, timer = null, busy = false;
  const waiters = [];
  const limit = value => Math.max(500, Math.min(2500, value));

  // Stop sending steps. Resolves after any step already on its way has been answered.
  function stop() {
    direction = null; unschedule(timer); timer = null;
    return busy ? new Promise(resolve => waiters.push(resolve)) : Promise.resolve();
  }

  async function tick() {
    if (!direction || busy || !enabled()) { if (!enabled()) stop(); return; }
    busy = true;
    const axis = ['left', 'right'].includes(direction) ? 'pan' : 'tilt';
    const delta = ['left', 'up'].includes(direction) ? STEP : -STEP;
    const target = limit(read()[axis] + delta);
    try {
      // write() returns false when the step was skipped (gateway busy); try again next tick.
      if (await write(axis, target) !== false) updated(axis, target);
    } catch (error) { stop(); failed(error); }
    finally { busy = false; waiters.splice(0).forEach(resolve => resolve()); if (direction && enabled()) timer = schedule(tick, INTERVAL); }
  }

  return {
    start(next) { if (!['left', 'right', 'up', 'down'].includes(next) || !enabled()) return; stop(); direction = next; tick(); },
    stop,
    get direction() { return direction; },
    get active() { return !!direction || busy; }
  };
}
