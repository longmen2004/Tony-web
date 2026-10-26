// "What we can hear": which kinds of robot feedback the current API provides.
// Moved from the old Sensors page to Settings → General, next to API coverage.
import { tag, panelHead } from '../shared/view-helpers.mjs';

export function feedbackPanel(state) {
  return `<section class="panel feedback-panel">${panelHead('What we can hear', 'Feedback from the current controller.')}<div class="support-row">
        <span>Joint positions</span>${tag(state.positions.length ? `${state.positions.length} responding` : 'Waiting', state.positions.length ? 'green' : 'neutral')}</div>
        <div class="support-row">
        <span>IMU readings</span>${tag(state.imu ? 'Available' : 'Waiting', state.imu ? 'green' : 'neutral')}</div>
        <div class="support-row">
        <span>Servo temperature</span>${tag('One isolated servo only', 'neutral')}</div>
        <div class="support-row">
        <span>Motor current / torque</span>${tag('Unavailable', 'neutral')}</div>
        <p class="inline-note">Temperature and voltage are read only by the single-servo diagnostic (Status → Set ID, exactly one servo connected, USB). Several servos at once: not supported by this board. Current and torque are not exposed by the robot API.</p>
        </section>`;
}
