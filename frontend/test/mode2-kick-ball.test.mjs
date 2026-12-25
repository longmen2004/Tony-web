// Mode 2 "Kick ball" control rail: instructions, Apply warning, field/op contract and
// that Mode 5 and every other mode render exactly as before. Rendering only, plus the
// mode controller with a fake command function. No request leaves the test process.
import test from 'node:test';
import assert from 'node:assert/strict';
import { control } from '../public/pages/control.mjs';
import { modeSettings, kickBallSettings } from '../public/components/mode-settings.mjs';
import { createModeController } from '../public/controls/mode-controller.mjs';
import { createDemo } from '../public/demo.mjs';
import { freshBallSelection } from '../public/controls/ball-selection.mjs';
// A Manual selection made after Start (the only way Apply becomes available).
const picked = (x = .42, y = .61) => ({ ...freshBallSelection(), manual: { x, y, source: 'click' } });

function pageState(extra = {}) {
  const demo = createDemo();
  return { demo: true, robot: demo.robot, hardware: demo.hardware, catalog: [], positions: [], recovery: { enabled: false },
    page: 'control', robotMode: 2, controlMethod: 'pc', controlRunning: false, busy: false, ...extra };
}
const text = html => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const count = (html, needle) => html.split(needle).length - 1;

test('Mode 2 renders clean compact single bar with method toggle, ball picker, threshold slider, and safety footer', () => {
  const html = control(pageState());
  assert.match(html, /data-op="mode-start"(?![^>]*disabled)/, 'Start is the way in');
  assert.ok(html.includes('class="m2-bar"'));
  assert.ok(html.includes('name="ball-method"'));
  assert.ok(html.includes('data-op="ball-select"') && html.includes('data-op="ball-clear"'));
  assert.match(html, /id="mode-threshold"[^>]*type="range"/);
  assert.match(html, /data-op="mode-target"[^>]*aria-describedby="kick-ball-apply-warning"/);
  assert.ok(html.includes('id="kick-ball-apply-warning"'));
  assert.match(text(html), /may move right away to approach and kick after Apply/);
  assert.ok(!html.includes('id="camera-source') && !/data-op="camera-/.test(html), 'no duplicate camera settings form');
});

test('Mode 2 keeps the existing field and operation contract', () => {
  const html = control(pageState({ controlRunning: true, ballSelection: picked(.5, .5) }));
  for (const id of ['mode-target-x', 'mode-target-y', 'mode-threshold', 'mode-rgb']) assert.equal(count(html, `id="${id}"`), 1, id);
  assert.equal(count(html, 'data-op="mode-target"'), 1);
  assert.match(html, /id="mode-target-x" type="number" min="0" max="1" step=".01" value="0.50"/);
  assert.match(html, /id="mode-target-y" type="number" min="0" max="1" step=".01" value="0.50"/);
  // Without a selection the fields are empty: no silent 0.5 / 0.5 default.
  const empty = control(pageState({ controlRunning: true }));
  assert.match(empty, /id="mode-target-x" type="number" min="0" max="1" step=".01" value=""/);
  assert.match(html, /id="mode-threshold"[^>]*type="range"[^>]*value="0.3"/);
  assert.ok(html.includes('data-camera-target'), 'camera click-to-fill target still present');
});

test('Apply is disabled before Start and while busy; enabled while running', () => {
  assert.match(control(pageState()), /data-op="mode-target"[^>]*disabled/);
  assert.ok(text(kickBallSettings(pageState())).includes('Available after Start.'));
  assert.match(control(pageState({ controlRunning: true, busy: true, ballSelection: picked() })), /data-op="mode-target"[^>]*disabled/);
  // Running but nothing selected: still disabled, with the reason.
  assert.match(control(pageState({ controlRunning: true })), /data-op="mode-target"[^>]*disabled/);
  assert.ok(text(kickBallSettings(pageState({ controlRunning: true }))).includes('Select the ball first.'));
  const running = control(pageState({ controlRunning: true, ballSelection: picked() }));
  assert.match(running, /data-op="mode-target"(?![^>]*disabled)/);
  assert.ok(!text(kickBallSettings(pageState({ controlRunning: true, ballSelection: picked() }))).includes('Available after Start.'));
});

test('Mode 2 escapes values it renders', () => {
  const html = kickBallSettings(pageState({ controlRunning: true,
    ballSelection: picked(.4, .25), visionDraft: { x: .1, y: .2, threshold: '"><img src=x onerror=alert(1)><b>' }, pickedColor: ['<script>', 2, 3] }));
  assert.ok(!html.includes('<img') && !html.includes('<script>') && !html.includes('<b>'));
  assert.ok(html.includes('&quot;&gt;&lt;img') && html.includes('&lt;script&gt;'));
  assert.match(html, /value="0.25"/);
});

test('the large camera, mode sidebar, Start and Stop stay on the Mode 2 page', () => {
  const html = control(pageState({ controlRunning: true }));
  assert.ok(html.includes('class="mode-stage"') && html.includes('control-camera-view'));
  assert.ok(html.indexOf('control-camera-view') < html.indexOf('kick-ball'), 'camera before the rail');
  assert.equal(count(html, 'data-robot-mode="'), 2, 'Mode 1 + current Mode 2 when reported by robot');
  assert.match(html, /data-robot-mode="2" class="selected" aria-current="page"/);
  assert.match(html, /data-op="mode-stop"(?![^>]*disabled)/);
  assert.ok(!html.includes('data-head=') && !html.includes('data-op="walk"'), 'no Mode 1 controls');
});

test('Mode 5 keeps its generic tracking panel exactly', () => {
  const html = modeSettings({ robotMode: 5, controlRunning: true, busy: false });
  assert.equal(html, `<section class="mode-settings"><h3>Tracking target</h3>
      <p>Pick a point in the camera view, then apply.</p>
      <div class="mode-fields">
        <label>Target X<input id="mode-target-x" type="number" min="0" max="1" step=".01" value="0.5"></label>
        <label>Target Y<input id="mode-target-y" type="number" min="0" max="1" step=".01" value="0.5"></label>
        <label>Color threshold<input id="mode-threshold" type="number" min="0" max="1" step=".01" value="0.3"></label>
      </div><button class="button" data-op="mode-target" >Apply target</button>
      <span id="mode-rgb" class="mode-hint"></span>
    </section>`);
});

test('only Mode 2 gets the kick-ball rail; other modes keep their output', () => {
  for (let id = 1; id <= 18; id++) {
    const html = modeSettings({ robotMode: id, controlRunning: true });
    assert.equal(html.includes('kick-ball'), id === 2, `mode ${id}`);
  }
  assert.match(modeSettings({ robotMode: 4 }), /class="mode-settings line-guide m2-compact"/, 'Mode 4 has its own guide (mode4-line-following.test.mjs)');
  assert.equal(modeSettings({ robotMode: 10 }), '<p class="mode-hint">Use Start to run this mode. Stop and Reset robot stay available above the camera.</p>');
  assert.equal(modeSettings({ robotMode: 15 }), '<p class="mode-hint">Use Start to run this mode. Stop and Reset robot stay available above the camera. AI credentials can be updated in Settings.</p>');
  assert.ok(modeSettings({ robotMode: 9 }).includes('data-op="mode-lab-save"'));
});

test('Apply ball target sends SetPoint(2,[x,y]) then SetThreshold(2,threshold) and nothing on click alone', async () => {
  const state = { robotMode: 2, controlRunning: true, busy: false, revision: 0, ballSelection: picked(.42, .61) };
  const calls = [];
  const values = { 'mode-target-x': 0.42, 'mode-target-y': 0.61, 'mode-threshold': 0.3 };
  const controller = createModeController({
    state, render: () => {}, toast: () => {}, openEditor: () => {}, closeEditor: () => {},
    releaseBody: () => {}, stopHead: () => {}, centerHead: async () => {}, startHeartbeat: () => {}, stopHeartbeat: () => {},
    readNumber: id => values[id],
    runWrite: async (_label, task) => { await task(() => {}); },
    command: async (method, params = []) => { calls.push([method, params]); return method === 'GetRGBValue' ? [200, 30, 20] : []; },
    api: async () => { throw new Error('no gateway calls in this test'); }
  });
  assert.deepEqual(calls, [], 'rendering and filling the fields sends nothing');
  await controller.operation('mode-target');
  assert.deepEqual(calls.slice(0, 2), [['SetPoint', [2, [0.42, 0.61]]], ['SetThreshold', [2, 0.3]]]);
  assert.deepEqual(state.visionDraft, { x: 0.42, y: 0.61, threshold: 0.3 });
  // Not running: Apply sends nothing.
  calls.length = 0; state.controlRunning = false; state.ballSelection = picked();
  await controller.operation('mode-target');
  assert.deepEqual(calls, []);
});
