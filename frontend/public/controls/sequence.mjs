// Actions → Sequence: a short list of action shortcuts played one after another
// (redesign 2026-11). Pure functions only; app.js plays the list and stores it.
//
// - Only action shortcuts (files already installed on the robot) can be added; saved
//   poses are joint targets, not actions, and stay single-run.
// - Each step is played the way the library already plays one action: the gateway
//   plays it, then stand_slow (playThenStand in app.js). The next step starts only
//   after the previous request returned.
// - STOP (or any newer request) cancels the remaining steps; nothing is retried.
// - The list is kept in this browser only (localStorage), like saved poses.
export const SEQUENCE_KEY = 'rcsa.studio.sequence';
export const MAX_STEPS = 12;
export const MAX_TIMES = 5;

const NAME = /^[A-Za-z0-9_-]+$/;
export function validStep(step) {
  return !!step && typeof step.id === 'string' && step.id.length > 0 && step.id.length <= 80
    && Number.isInteger(step.times) && step.times >= 1 && step.times <= MAX_TIMES;
}
// Keep only valid steps that still point at a known action record.
export function cleanSequence(list, records) {
  if (!Array.isArray(list)) return [];
  return list.filter(validStep).filter(step => records.some(r => r.id === step.id && isAction(r))).slice(0, MAX_STEPS);
}
export function isAction(record) {
  return !!record && record.kind !== 'pose' && NAME.test(record.action || '') && NAME.test(record.library || '');
}
export function addStep(list, id) {
  if (list.length >= MAX_STEPS) return list;
  return [...list, { id, times: 1 }];
}
export function insertStep(list, id, at = list.length) {
  if (list.length >= MAX_STEPS) return list;
  const index = Math.max(0, Math.min(at, list.length));
  return [...list.slice(0, index), { id, times: 1 }, ...list.slice(index)];
}
export function removeStep(list, index) { return list.filter((_, i) => i !== index); }
export function moveStep(list, index, delta) {
  const to = index + delta;
  if (index < 0 || index >= list.length || to < 0 || to >= list.length) return list;
  const next = [...list]; [next[index], next[to]] = [next[to], next[index]];
  return next;
}
export function reorderStep(list, from, to) {
  if (from === to || from < 0 || from >= list.length || to < 0 || to >= list.length) return list;
  const next = [...list];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
}
export function setTimes(list, index, times) {
  const value = Math.max(1, Math.min(MAX_TIMES, Math.round(Number(times)) || 1));
  return list.map((step, i) => (i === index ? { ...step, times: value } : step));
}
export function adjustTimes(list, index, delta) {
  if (!list[index]) return list;
  return setTimes(list, index, list[index].times + delta);
}
// The steps to play, resolved to { name, library, action, times }.
export function resolveSteps(list, records) {
  return list.map(step => {
    const record = records.find(r => r.id === step.id);
    if (!isAction(record)) return null;
    const resolved = { name: record.name, library: record.library, action: record.action, times: step.times };
    if (record.kind === 'user-action') resolved.userAction = true;
    return resolved;
  }).filter(Boolean);
}
