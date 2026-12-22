// Servo ID -> joint name / body group, shared by Status → Positions and Pose Designer.
//
// There is ONE mapping in this website: ui-core.mjs `servoNames` (index = bus ID - 1).
// Status → Positions labels its cards and diagram with it (components/servo-diagram.mjs).
// This file only reads that list; it adds no numbers of its own, so the two pages can
// never disagree. The physical mapping was verified from the rear-view robot layout;
// Pose Designer still prefers the names/groups the robot reports in
// GetActionDesignerConfig so the Pi remains authoritative.
import { servoNames } from '../ui-core.mjs';

// Body groups in the order the Pose Designer selector shows them.
export const BODY_GROUPS = [
  { id: 'left_arm', label: 'Left arm', leg: false },
  { id: 'right_arm', label: 'Right arm', leg: false },
  { id: 'left_leg', label: 'Left leg', leg: true },
  { id: 'right_leg', label: 'Right leg', leg: true }
];
export const GROUP_IDS = BODY_GROUPS.map(group => group.id);

// Status page name for a bus ID, or null when the website has none.
export function statusJointName(id) {
  return Number.isInteger(id) && id >= 1 ? servoNames[id - 1] || null : null;
}

// Body group derived from the Status name ("Right elbow" -> right_arm), or null.
export function statusJointGroup(id) {
  const name = statusJointName(id);
  const match = /^(left|right)\s+(.+)$/i.exec(name || '');
  if (!match) return null;
  const side = match[1].toLowerCase();
  return `${side}_${/shoulder|arm|elbow|hand|wrist/i.test(match[2]) ? 'arm' : 'leg'}`;
}

// Left ↔ Right physical twin servo IDs on TonyPi (16-servo humanoid).
export const SERVO_PAIR_MAP = Object.freeze({
  1: 9, 9: 1,     // Ankle roll
  2: 10, 10: 2,   // Ankle pitch
  3: 11, 11: 3,   // Knee
  4: 12, 12: 4,   // Hip pitch
  5: 13, 13: 5,   // Hip roll
  6: 14, 14: 6,   // Elbow
  7: 15, 15: 7,   // Shoulder outer
  8: 16, 16: 8    // Shoulder inner
});

export function pairPartnerOf(id) {
  return SERVO_PAIR_MAP[Number(id)] ?? null;
}
