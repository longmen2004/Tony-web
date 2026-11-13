// The robot's existing function IDs. Control has two input methods, not two modes.
export const robotModes = [
  [1, 'Control', 'Drive from your PC or a physical gamepad.'],
  [2, 'Kick ball', 'Detect a ball and run the kicking behavior.'],
  [3, 'Gesture control', 'Camera-based gesture control.'],
  [4, 'Line following', 'Follow a line using the robot camera.'],
  [5, 'Color tracking', 'Track a selected color with the camera.'],
  [6, 'Face detection', 'The robot looks for a face and waves when it finds one.'],
  [7, 'AprilTag detection', 'The robot reads AprilTags and does an action for tag ID 1, 2 or 3.'],
  [8, 'Transport', 'The robot carries red, green and blue blocks to AprilTag 1, 2 and 3 by itself.'],
  [9, 'LAB adjustment', 'Preview and save color profiles.'],
  [10, 'Hurdles', 'Run hurdle navigation.'],
  [11, 'Stairway', 'Run stair navigation.'],
  [12, 'Color classification', 'Run color classification.'],
  [13, 'AI chat', 'Run the robot conversation function.'],
  [14, 'AI actions', 'Run the robot AI action function.'],
  [15, 'AI kick ball', 'Run AI-assisted ball kicking.'],
  [16, 'AI tracking', 'Run the robot AI tracking function.'],
  [17, 'AI scene description', 'Run camera scene description.'],
  [18, 'AI weather', 'Run the robot weather function.']
].map(([id, name, description]) => ({ id, name, description }));

// Modes the website offers. Mode 8 remains experimental because its Pi workflow
// may not finish delivery and it has no fall recovery.
export const ACTIVE_MODE_IDS = [1, 2, 3, 4, 5, 6, 7, 8];
export const modeGroups = [
  { label: 'Manual', ids: [1] },
  { label: 'Pick target', ids: [2, 4, 5] },
  { label: 'Camera guide', ids: [3, 6, 7] },
  { label: 'Experimental', ids: [8] }
];
export const modeIcons = { 1: 'gamepad', 2: 'ball', 3: 'hand', 4: 'route', 5: 'palette', 6: 'face', 7: 'qr', 8: 'servo' };
export const activeModes = robotModes.filter(mode => ACTIVE_MODE_IDS.includes(mode.id));

export function selectedMode(state) { return robotModes.find(mode => mode.id === state.robotMode) || robotModes[0]; }
// Manual PC inputs are live: Control page, mode 1, PC tab, started, and NOT paused by
// a fall recovery (controls/recovery-monitor.mjs sets state.recoveryLock), and the
// input method is known (state.modeInputUnknown: Mode 1 found running on the robot
// without the page knowing whether it is Manual PC or Gamepad).
export function manualPC(state) { return state.page === 'control' && (state.robotMode || 1) === 1 && (state.controlMethod || 'pc') === 'pc' && !!state.controlRunning && !state.recoveryLock && !state.modeInputUnknown; }
// Mode 1 runs on the robot, but the page does not know with which input method.
export function mode1InputUnknown(state) { return (state.robotMode || 1) === 1 && !!state.controlRunning && !!state.modeInputUnknown; }
