import test from 'node:test';
import assert from 'node:assert/strict';
import { settingsTabs, routeFromPath, pathFor } from '../public/ui-core.mjs';
import { renderers } from '../public/views.mjs';
import { freshStandPitchCalibration, parseStandPitchMeasure } from '../public/components/stand-pitch-calibration.mjs';
import { createDemo } from '../public/demo.mjs';

function makeState(extra = {}) {
  const demo = createDemo();
  return {
    demo: true,
    robot: demo.robot,
    hardware: demo.hardware,
    catalog: [],
    page: 'settings',
    settingsTab: 'stand-pitch',
    busy: false,
    standPitch: freshStandPitchCalibration(),
    ...extra
  };
}

test('Settings includes Stand Pitch Calibration tab right after Joint Calibration with addressable route', () => {
  const ids = settingsTabs.map(t => t.id);
  assert.equal(ids.indexOf('stand-pitch'), ids.indexOf('joint-calibration') + 1);
  assert.deepEqual(routeFromPath('/settings/stand-pitch-calibration'), { page: 'settings', tab: 'stand-pitch' });
  assert.equal(pathFor('settings', 'stand-pitch'), '/settings/stand-pitch-calibration');
});

test('Stand Pitch Calibration renders Steps 1–4, top-right Cancel, and default 3000 ms duration with zero inline styles', () => {
  const idleHtml = renderers.settings(makeState());
  assert.match(idleHtml, /Stand Pitch Calibration/);
  for (const op of ['sp-start', 'sp-measure', 'sp-preview', 'sp-save', 'sp-cancel']) {
    assert.match(idleHtml, new RegExp(`data-op="${op}"`), op);
  }
  assert.match(idleHtml, /id="sp-duration-input"[^>]*value="3000"/);
  assert.match(idleHtml, /data-op="sp-measure" disabled/, 'Measure disabled before session starts');
  assert.match(idleHtml, /data-op="sp-preview" disabled/, 'Preview disabled before Measure');
  assert.match(idleHtml, /data-op="sp-save" disabled/, 'Save disabled before Measure');
  assert.match(idleHtml, /data-op="sp-cancel" disabled/, 'Cancel disabled while idle');
  assert.match(idleHtml, /data-op="sp-save" disabled>Save<\/button>\s*<button[^>]*data-op="sp-cancel" disabled>Cancel<\/button>/, 'Cancel sits to the right of Save');
  assert.doesNotMatch(idleHtml, /style="/, 'strict CSP: no inline styles');

  // Active + measured session unlocks Preview, Save, Cancel and shows pitch & correction metrics.
  const measured = parseStandPitchMeasure({ pitch_deg: -2.4, target_pitch_deg: 0, correction_deg: 2.4, correction_pulse: 10 });
  const activeHtml = renderers.settings(makeState({
    standPitch: { ...freshStandPitchCalibration(), active: true, measured: true, measurement: measured }
  }));
  assert.doesNotMatch(activeHtml, /data-op="sp-measure" disabled/);
  assert.doesNotMatch(activeHtml, /data-op="sp-preview" disabled/);
  assert.doesNotMatch(activeHtml, /data-op="sp-save" disabled/);
  assert.doesNotMatch(activeHtml, /data-op="sp-cancel" disabled/);
  assert.match(activeHtml, /-2\.4°/);
  assert.match(activeHtml, /\+2\.4°/);
  assert.match(activeHtml, /10 ticks/);
});

test('parseStandPitchMeasure extracts nested joint corrections and falls back gracefully', () => {
  const parsed = parseStandPitchMeasure({
    measured_pitch_deg: 1.75,
    corrections: { left_ankle_pitch: -8, right_ankle_pitch: 8 }
  });
  assert.equal(parsed.pitchDeg, 1.75);
  assert.deepEqual(parsed.details, [['left_ankle_pitch', '-8'], ['right_ankle_pitch', '8']]);
});
