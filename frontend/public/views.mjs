// Page registry: app.js selects a function here when navigation changes.
// To edit a page, open its matching file in pages/.
import { overview } from './pages/overview.mjs';
import { control } from './pages/control.mjs';
import { actions } from './pages/actions.mjs';
import { vision } from './pages/vision.mjs';
import { settings } from './pages/settings.mjs';
import { status } from './pages/status.mjs';

// Sensors moved into Settings → IMU Calibration (components/imu-calibration.mjs).
export const renderers = { overview, control, actions, vision, status, settings };

// Keep existing imports working while the shared components live in their own files.
export { activityList } from './components/activity-list.mjs';
export { robotStage } from './components/robot-stage.mjs';
