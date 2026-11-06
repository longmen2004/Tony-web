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

test('Mode 2 shows preparation guidance before Start', () => {
  const html = control(pageState());
  assert.match(html, /data-op="mode-start"(?![^>]*disabled)/, 'Start is the way in');
  const prep = html.slice(html.indexOf('kick-ball-prep'), html.indexOf('How to run it'));
  for (const item of [/flat, non-slip floor/i, /clear space/i, /even lighting/i, /solid-color ball/i, /contrasting background/i, /visible in the camera/i, /Stop/])
    assert.match(text(prep), item);
  // Red is a suggestion, the distance is approximate, camera config stays in Settings.
  assert.match(text(prep), /Red works well, but it is only a suggestion/);
  assert.match(text(prep), /40–60 cm[^.]*rough starting point; seeing the ball matters more/);
  assert.match(text(prep), /640 × 480 \(Settings → Camera\)/);
  assert.ok(!html.includes('id="camera-source') && !/data-op="camera-/.test(html), 'no duplicate camera settings form');
});

test('Mode 2 steps are numbered and in the safe order', () => {
  const html = kickBallSettings(pageState());
  const steps = html.slice(html.indexOf('<ol class="kick-ball-steps">'), html.indexOf('</ol>'));
  const items = [...steps.matchAll(/<li>(.*?)<\/li>/g)].map(match => text(match[1]));
  assert.equal(items.length, 6);
  const order = [/Prepare/, /Choose Manual or Automatic[^.]*then press Start/, /Select ball and click the center of the ball[^.]*\. Automatic: press Find ball/, /threshold at 0\.3/, /Apply ball target/, /press ■ Stop/];
  order.forEach((pattern, i) => assert.match(items[i], pattern, `step ${i + 1}`));
  assert.match(items[1], /may move its head or body/, 'Start is not promised to be motion-free');
  assert.match(items[2], /only picks a point; nothing is sent yet/, 'selecting alone is not described as sending');
});

test('a prominent autonomous-movement warning sits next to Apply', () => {
  const html = kickBallSettings(pageState({ controlRunning: true }));
  const block = html.slice(html.indexOf('<div class="kick-ball-apply">'), html.indexOf('</div>', html.indexOf('<div class="kick-ball-apply">')));
  assert.ok(block.includes('data-op="mode-target"'), 'Apply is inside the warning block');
  assert.ok(block.indexOf('kick-ball-warning') < block.indexOf('data-op="mode-target"'), 'warning comes before the button');
  assert.match(text(block), /may move right away[^.]*\. Applying the target can immediately start the approach, turning, side-stepping and kick/);
  assert.match(block, /data-op="mode-target" aria-describedby="kick-ball-apply-warning"/);
  assert.ok(block.includes('id="kick-ball-apply-warning"'));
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
  assert.match(html, /id="mode-threshold" type="number" min="0" max="1" step=".01" value="0.3"/);
  assert.ok(html.includes('data-camera-target'), 'camera click-to-fill target still present');
  // Coordinates stay visible: no collapsed section wraps the essential inputs.
  const details = html.slice(html.indexOf('<details'), html.indexOf('</details>'));
  assert.ok(!details.includes('<input') && !details.includes('data-op='));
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

test('Mode 2 copy is accurate about threshold, timing, recovery, Stop and status', () => {
  const words = text(kickBallSettings(pageState()));
  assert.match(words, /Color threshold sets how wide a range of colors[^.]*\. Start at 0\.3/);
  assert.match(words, /too high can include the background/);
  assert.match(words, /not a speed or confidence setting/);
  assert.match(words, /own action timing\. Walking speed \(Mode 1\) does not change it/);
  assert.match(words, /AUTO stand up covers Mode 2 when the robot reports Mode 2 support[^.]*\. After a fall it stands up, then waits[^.]*Apply ball target\. The old target is never reused/);
  assert.ok(!/covers Mode 1 only/.test(words), 'obsolete Mode 1-only wording is gone');
  assert.match(words, /software stop request\. It is not a guaranteed instant emergency stop/);
  assert.match(words, /yellow circle and crosshair sit on the ball, not on the background/);
  assert.match(words, /does not report detection or kick progress/);
  assert.ok(!/\bReset\b/.test(words), 'Reset is not advertised');
  assert.ok(!/ball detected|approaching…|kicking…|kick complete|success/i.test(words), 'no invented status badges');
  assert.ok(!/<input[^>]*type="checkbox"|<dialog/.test(kickBallSettings(pageState())), 'no forced confirmation');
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
  assert.equal(count(html, 'data-robot-mode="'), 18);
  assert.match(html, /data-robot-mode="2" class="selected" aria-current="page"/);
  assert.match(html, /data-op="mode-stop"(?![^>]*disabled)/);
  assert.ok(html.includes('data-op="confirm-auto"') && html.includes('data-op="confirm-reboot"'));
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
  assert.equal(modeSettings({ robotMode: 4 }), '<p class="mode-hint">Start and Stop are available. Target adjustments need a robot software update before changes can be confirmed reliably.</p>');
  assert.equal(modeSettings({ robotMode: 6 }), '<p class="mode-hint">Use Start to run this mode. Stop and Reset robot stay available above the camera.</p>');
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
