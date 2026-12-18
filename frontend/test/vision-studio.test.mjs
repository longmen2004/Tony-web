// Vision Studio unit tests: OpenCV LAB conversion, mask computation, and redesigned Vision page layout.
import test from 'node:test';
import assert from 'node:assert/strict';
import { vision } from '../public/pages/vision.mjs';
import { createDemo } from '../public/demo.mjs';
import { freshVisionStudio, rgbToOpenCvLab, labRangeFromSample, computeLabMask } from '../public/controls/vision-studio.mjs';

function visionState(extra = {}) {
  const demo = createDemo();
  return {
    demo: true,
    robot: demo.robot,
    hardware: demo.hardware,
    catalog: [],
    preview: true,
    busy: false,
    latency: 18,
    labColor: 'red',
    labValues: { red: { min: [0, 150, 130], max: [255, 255, 255] } },
    camera: { config: null, status: null, draft: null },
    visionStudio: freshVisionStudio(),
    ...extra
  };
}

test('rgbToOpenCvLab matches OpenCV 8-bit LAB values for primary colors and gray', () => {
  const white = rgbToOpenCvLab(255, 255, 255);
  assert.deepEqual(white, [255, 128, 128]);
  const black = rgbToOpenCvLab(0, 0, 0);
  assert.deepEqual(black, [0, 128, 128]);
  const red = rgbToOpenCvLab(255, 0, 0);
  assert.ok(red[1] > 190 && red[2] > 180, 'pure red has high A and B channels');
  const blue = rgbToOpenCvLab(0, 0, 255);
  assert.ok(blue[2] < 50, 'pure blue has low B channel');
});

test('labRangeFromSample clamps min/max to 0..255 and computeLabMask isolates matching pixels', () => {
  const range = labRangeFromSample([10, 250, 128], { l: 30, a: 20, b: 20 });
  assert.deepEqual(range.min, [0, 230, 108]);
  assert.deepEqual(range.max, [40, 255, 148]);

  // 2x1 image: pixel 0 is pure red, pixel 1 is pure blue.
  const rgba = new Uint8ClampedArray([255, 0, 0, 255, 0, 0, 255, 255]);
  const redLab = rgbToOpenCvLab(255, 0, 0);
  const redRange = labRangeFromSample(redLab);
  const mask = computeLabMask(rgba, 2, 1, redRange.min, redRange.max);
  assert.deepEqual([...mask.slice(0, 4)], [255, 255, 255, 255], 'red pixel matches');
  assert.deepEqual([...mask.slice(4, 8)], [0, 0, 0, 255], 'blue pixel rejected');
});

test('Vision Studio renders Top Toolbar, 70/30 layout, overlays, and all 3 Inspector tabs with no inline styles', () => {
  const labHtml = vision(visionState({
    visionStudio: { ...freshVisionStudio(), tab: 'lab', grid: true, crosshair: true, maskMode: 'split', detectOverlay: true }
  }));
  assert.ok(!/ style="/.test(labHtml), 'strict CSP: no inline style attributes');
  assert.ok(labHtml.includes('data-op="vision-snapshot"') && labHtml.includes('data-op="vision-record"'));
  assert.ok(labHtml.includes('id="vision-split-slider"'));
  assert.ok(labHtml.includes('vs-grid-line') && labHtml.includes('vs-cross-line'));
  assert.ok(labHtml.includes('data-op="vision-lab-apply"') && labHtml.includes('data-op="vision-lab-save"'));
  assert.ok(!labHtml.includes('Vision modes'), 'redundant Vision modes link card removed');

  const camHtml = vision(visionState({ visionStudio: { ...freshVisionStudio(), tab: 'camera' } }));
  assert.ok(camHtml.includes('id="vision-cam-source"') && camHtml.includes('id="vision-cam-res"') && camHtml.includes('id="vision-cam-fps"'));
  assert.ok(camHtml.includes('data-op="vision-cam-apply"') && camHtml.includes('data-op="vision-head-center"'));
  assert.ok(camHtml.includes('id="vision-head-pan"') && camHtml.includes('id="vision-head-tilt"'));

  const capHtml = vision(visionState({
    visionStudio: {
      ...freshVisionStudio(),
      tab: 'captures',
      captures: [{ id: 'c1', kind: 'image', url: 'blob:test', name: 'snap.jpg', at: '12:00:00', width: 640, height: 480 }]
    }
  }));
  assert.ok(capHtml.includes('download="snap.jpg"') && capHtml.includes('data-op="vision-capture-delete"'));
});
