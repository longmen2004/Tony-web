// Vision Studio unit tests: OpenCV LAB conversion, mask computation, and redesigned Vision page layout.
import test from 'node:test';
import assert from 'node:assert/strict';
import { vision } from '../public/pages/vision.mjs';
import { cameraPanel } from '../public/components/camera-settings.mjs';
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

test('Vision Studio renders Top Toolbar, 70/30 layout, overlays, countdown, and all 3 Inspector tabs with no inline styles', () => {
  const labHtml = vision(visionState({
    labColor: 'blue',
    labValues: { blue: { min: [0, 100, 0], max: [255, 170, 115] } },
    visionStudio: {
      ...freshVisionStudio(),
      tab: 'lab',
      grid: true,
      crosshair: true,
      detectOverlay: true,
      countdown: 2,
      sampled: { rgb: [220, 40, 50], lab: [120, 190, 160], x: 0.4, y: 0.6, viewX: 0.4, viewY: 0.6 }
    }
  }));
  assert.ok(!/ style="/.test(labHtml), 'strict CSP: no inline style attributes');
  assert.ok(labHtml.includes('data-op="vision-snapshot"'));
  assert.ok(!labHtml.includes('data-op="vision-record"') && !labHtml.includes('data-op="vision-mask-cycle"'), 'Record and Mask removed');
  assert.ok(labHtml.includes('id="vision-countdown"') && labHtml.includes('<span>2</span>'), 'countdown shown on screen');
  assert.ok(labHtml.includes('vs-grid-line') && labHtml.includes('vs-cross-line'));
  assert.ok(labHtml.includes('vs-sample-pin') && labHtml.includes('fill="rgb(220,40,50)"'), 'eyedropper pin shows sampled color on stage');
  assert.ok(labHtml.includes('id="vision-sampled-color"') && labHtml.includes('Picked: RGB(220, 40, 50)'), 'sampled color swatch shown in Color / LAB panel');
  assert.ok(labHtml.includes('data-color="red"') && labHtml.includes('data-color="green"') && labHtml.includes('data-color="blue"'), 'all 3 colors stay visible when one is edited');
  assert.ok(labHtml.includes('data-op="vision-lab-apply"') && labHtml.includes('data-op="vision-lab-save"'));
  assert.ok(!labHtml.includes('data-op="vision-lab-exit"'), 'Exit LAB Mask hidden when Apply has not been pressed');
  const mode9OnlyHtml = vision(visionState({ robotMode: 9, controlRunning: true, visionStudio: { ...freshVisionStudio(), tab: 'lab', labMask: false } }));
  assert.ok(!mode9OnlyHtml.includes('data-op="vision-lab-exit"'), 'Exit LAB Mask stays hidden unless Apply activated LAB Mask');
  const maskHtml = vision(visionState({ robotMode: 9, controlRunning: true, visionStudio: { ...freshVisionStudio(), tab: 'lab', labMask: true } }));
  assert.ok(maskHtml.includes('data-op="vision-lab-exit"') && maskHtml.includes('sliders auto-apply'), 'Exit LAB Mask and auto-apply note shown after Apply');
  assert.ok(!labHtml.includes('Vision modes'), 'redundant Vision modes link card removed');
  assert.ok(!labHtml.includes('Dry-run Detection'), 'Dry-run Detection removed');

  assert.ok(!labHtml.includes('data-tab="camera"'), 'Camera tab removed from Vision Studio');
  const camHtml = cameraPanel(visionState());
  assert.ok(!/ style="/.test(camHtml), 'strict CSP: no inline style attributes on Settings Camera');
  assert.ok(camHtml.includes('data-op="vision-head-center"') && camHtml.includes('data-op="vision-head-set-center"'));
  assert.ok(camHtml.includes('id="vision-head-pan"') && camHtml.includes('id="vision-head-tilt"'));
  assert.ok(camHtml.includes('data-op="vision-head-step" data-axis="pan" data-delta="-10"') && camHtml.includes('data-op="vision-head-step" data-axis="pan" data-delta="10"'));
  assert.ok(camHtml.includes('data-op="vision-head-step" data-axis="tilt" data-delta="-10"') && camHtml.includes('data-op="vision-head-step" data-axis="tilt" data-delta="10"'));
  assert.ok(camHtml.includes('id="vision-head-center-ref"'));
  assert.equal((labHtml.match(/data-op="stop-preview"/g) || []).length, 1, 'only the main stage Stop preview button remains');

  const capHtml = vision(visionState({
    visionStudio: {
      ...freshVisionStudio(),
      tab: 'captures',
      captures: [{ id: 'c1', kind: 'image', url: 'blob:test', name: 'snap.jpg', at: '12:00:00', width: 640, height: 480 }]
    }
  }));
  assert.ok(capHtml.includes('data-op="vision-capture-preview"') && capHtml.includes('download="snap.jpg"') && capHtml.includes('data-op="vision-capture-delete"'));
});

test('SetHeadCalibration updates saved head centers and CenterHead returns them', async () => {
  const demo = createDemo();
  const saved = await demo.command('SetHeadCalibration', [1480, 1520]);
  assert.deepEqual(saved.centers, { servo1: 1480, servo2: 1520 });
  const centered = await demo.command('CenterHead', [500]);
  assert.deepEqual(centered.targets, { servo1: 1480, servo2: 1520 });
  const readBack = await demo.command('GetHeadCalibration', []);
  assert.deepEqual(readBack.centers, { servo1: 1480, servo2: 1520 });
  await assert.rejects(() => demo.command('SetHeadCalibration', [400, 1500]));
});
