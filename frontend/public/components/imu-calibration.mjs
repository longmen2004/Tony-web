// Settings → IMU Calibration tab: a guided, step-by-step calibration flow.
// HTML only. The buttons' data-op values are handled in app.js:
//   calibration-open (gyro draft), start-calibration, capture-pose, calibration-step,
//   calibration-next, calibration-redo, save-calibration, cancel-calibration, calibration-close
// app.js also polls GetIMUData / GetIMUCalibrationStatus while the flow is open and
// updates the [data-cal-*] elements of the live check (see liveCheck below).
// Robot API used (unchanged): StartIMUCalibration(kind, samples),
// CaptureIMUCalibrationPose(jobId, pose), GetIMUCalibrationStatus(jobId),
// SaveIMUCalibration(jobId), CancelIMUCalibration(jobId).
import { icon, esc, format, imuAxes } from '../ui-core.mjs';
import { ready, disabled, label, tag, panelHead } from '../shared/view-helpers.mjs';
import { sixPoseCheck, canSaveCalibration } from './imu-validation.mjs';

const IMAGES = '/imag/';

// The six accelerometer positions, in the order the user is asked to do them.
// `id` is the pose name the Pi expects: the RAW SENSOR axis that should read +1 g
// ("_pos") or -1 g ("_neg"). These follow how the IMU is mounted in this robot:
//   z_pos face down · x_pos standing upright · x_neg upside down
//   y_pos right side down · y_neg left side down · z_neg lying on its back
// Left/right is the robot's own left/right. Side poses mean fully on its side.
// `image` + `rotate` (degrees clockwise) draw the robot in that position, table below:
//   robot_front.jpg = front view, robot_left.jpg / robot_right.jpg = its left / right side.
export const CALIBRATION_POSES = [
  { id: 'z_pos', name: 'Face down', title: 'Lay the robot face down', image: 'robot_right.jpg', rotate: 90, facing: 'Chest on the table, back up',
    steps: ['Lay it flat on its chest on a flat table.', 'Keep the arms along the body so it doesn’t rock.', 'Let go and wait until the live check turns green.'],
    tip: 'A folded towel under the head keeps the body level.' },
  { id: 'x_pos', name: 'Standing upright', title: 'Stand the robot upright', image: 'robot_front.jpg', rotate: 0, facing: 'Head points to the ceiling',
    steps: ['Stand it on both feet on a flat table.', 'Straighten the legs so the body is vertical.', 'Let go and wait until the live check turns green.'],
    tip: 'If it wobbles, rest its back lightly against a wall — keep it vertical.' },
  { id: 'x_neg', name: 'Upside down', title: 'Turn the robot upside down', image: 'robot_front.jpg', rotate: 180, facing: 'Head down, feet point to the ceiling',
    steps: ['Turn it over so the head points straight down.', 'Support the shoulders on a box or a stack of books, feet up.', 'Let go and wait until the live check turns green.'],
    tip: 'Keep the body vertical, not tilted.' },
  { id: 'y_pos', name: 'Right side down', title: 'Lay it fully on its right side', image: 'robot_front.jpg', rotate: -90, facing: 'Its right side on the table',
    steps: ['Lay it fully on its own right side (right arm on the table).', 'Prop the back with a towel or a book so it doesn’t roll.', 'Let go and wait until the live check turns green.'],
    tip: 'Fully on its side — not just leaning. Right means the robot’s own right.' },
  { id: 'y_neg', name: 'Left side down', title: 'Lay it fully on its left side', image: 'robot_front.jpg', rotate: 90, facing: 'Its left side on the table',
    steps: ['Lay it fully on its own left side (left arm on the table).', 'Prop the back with a towel or a book so it doesn’t roll.', 'Let go and wait until the live check turns green.'],
    tip: 'Fully on its side — not just leaning. Left means the robot’s own left.' },
  { id: 'z_neg', name: 'Lying on its back', title: 'Lay the robot on its back', image: 'robot_left.jpg', rotate: 90, facing: 'Back on the table, chest up',
    steps: ['Lay it flat on its back on a flat table, chest facing up.', 'Keep the arms along the body so it doesn’t roll.', 'Let go and wait until the live check turns green.'],
    tip: 'A folded towel under the head keeps the body level.' }
];

// Legacy fallback only. Active jobs/settings provide the Pi's actual tolerance.
export const POSE_TOLERANCE_G = { target: 0.2, other: 0.2 };
// The active job snapshots its tolerance; use it before the current robot setting.
export function poseTolerance(state) {
  const value = state.calibrationJob?.orientation_tolerance_g ?? state.calibrationSettings?.orientation_tolerance_g;
  return Number.isFinite(value) && value >= .05 && value <= .35 ? value : .2;
}

// Three fresh readings spanning one second work even at slower network rates.
// A gap over 1.5 seconds starts a new window; old data cannot prove stillness.
export function recordCalibrationStillness(state, now = Date.now()) {
  const a = calibrationAccel(state.imu);
  if (a.length !== 3 || !a.every(Number.isFinite)) {
    state.calibrationAccelLog = []; state.calibrationStillSince = null; return;
  }
  let samples = state.calibrationAccelLog || [];
  if (samples.length && now - samples.at(-1).t > 1500) samples = [];
  samples = [...samples.filter(s => now - s.t <= 3000), { t: now, a: [...a] }];
  const moving = [0, 1, 2].some(i => Math.max(...samples.map(s => s.a[i])) - Math.min(...samples.map(s => s.a[i])) >= .04);
  if (moving) samples = [samples.at(-1)];
  state.calibrationAccelLog = samples;
  state.calibrationMotionDetected = moving;
  const steady = samples.length >= 3 && now - samples[0].t >= 1000;
  state.calibrationStillSince = steady ? (state.calibrationStillSince ?? samples[0].t) : null;
}
const AXES = ['X', 'Y', 'Z'];
const SAMPLING = ['collecting', 'capturing', 'sampling', 'running', 'in_progress', 'busy'];
// Pi states that mean a session still exists and must be cancelled before starting another.
export const ACTIVE_STATES = ['awaiting_pose', 'sampling', 'ready', 'cancelling'];

// ---- Job helpers (tolerant of small differences in the Pi's status object) ----
export const jobState = job => String(job?.state || job?.status || 'idle');
export const isSampling = job => SAMPLING.includes(jobState(job));
export const poseById = id => CALIBRATION_POSES.find(p => p.id === id);
// Captured pose ids, or null when the job does not report them.
export function capturedPoses(job) {
  const poses = job?.poses ?? job?.captured_poses ?? job?.captured;
  if (Array.isArray(poses)) return poses.map(p => typeof p === 'string' ? p : p?.pose).filter(Boolean);
  if (poses && typeof poses === 'object') return Object.keys(poses);
  return null;
}
// Sampling progress 0..1 when the job reports it, otherwise null.
export function jobProgress(job) {
  const p = job?.progress;
  if (typeof p === 'number' && Number.isFinite(p)) return Math.max(0, Math.min(1, p > 1 ? p / 100 : p));
  // The Pi reports collected_samples / samples_per_capture.
  const done = job?.collected_samples ?? job?.samples_collected ?? job?.collected ?? job?.sample_index;
  const total = job?.samples_per_capture ?? job?.samples ?? job?.sample_count ?? job?.target_samples;
  return Number.isFinite(done) && Number.isFinite(total) && total > 0 ? Math.max(0, Math.min(1, done / total)) : null;
}
// The pose shown in the accelerometer flow: the chosen one, else the first not captured.
export function currentStep(state) {
  if (state.calibrationStep) return state.calibrationStep;
  const done = capturedPoses(state.calibrationJob) || [];
  return CALIBRATION_POSES.find(p => !done.includes(p.id))?.id || 'review';
}
export function nextStep(state, after) {
  const done = capturedPoses(state.calibrationJob) || [];
  const start = CALIBRATION_POSES.findIndex(p => p.id === after) + 1;
  const ordered = [...CALIBRATION_POSES.slice(start), ...CALIBRATION_POSES.slice(0, start)];
  return ordered.find(p => !done.includes(p.id))?.id || 'review';
}

// ---- Live check (pure; app.js applies it to the [data-cal-*] elements) ----
// Calibration poses refer to the SENSOR axes, so only the raw sensor reading is used.
// Corrected robot-frame values are deliberately ignored (they are axis-mapped).
export function calibrationAccel(imu) { return Array.isArray(imu?.raw_sensor_accel_g) ? imu.raw_sensor_accel_g : []; }
// Samples per capture as the Pi reports it.
export const jobSamples = (job, fallback) => job?.samples_per_capture ?? job?.samples ?? fallback;
// The Pi's last error for this session (for example a rejected pose), or ''.
export const jobError = job => String(job?.last_error || job?.error || '');
export const dotPercent = v => Number.isFinite(v) ? (Math.max(-1.2, Math.min(1.2, v)) + 1.2) / 2.4 * 100 : 50;
function target(id) { const t = [0, 0, 0]; t['xyz'.indexOf(id[0])] = id.endsWith('_pos') ? 1 : -1; return t; }
export function liveCheck(state, poseId, now = Date.now()) {
  const values = calibrationAccel(state.imu).map(Number);
  const has = values.length === 3 && values.every(Number.isFinite);
  const goal = poseId ? target(poseId) : null;
  // Same orientation test as the Pi, using the active job's captured tolerance.
  const tolerance = poseTolerance(state);
  const axisOk = [0, 1, 2].map(i => has && !!goal && Math.abs(values[i] - goal[i]) <= tolerance);
  const aligned = !!goal && axisOk.every(Boolean);
  const upIndex = has ? [0, 1, 2].reduce((m, i) => Math.abs(values[i]) > Math.abs(values[m]) ? i : m, 0) : -1;
  const up = has ? `${values[upIndex] >= 0 ? '+' : '−'}${AXES[upIndex]}` : '—';
  const last = state.calibrationAccelLog?.at(-1);
  const fresh = !!last && now - last.t >= 0 && now - last.t <= 1500;
  const still = has && fresh && state.calibrationStillSince != null ? (now - state.calibrationStillSince) / 1000 : 0;
  const steady = still >= 1;
  let chip = 'Waiting for raw IMU reading', tone = 'neutral';
  if (has && !fresh) [chip, tone] = ['Waiting for fresh readings', 'neutral'];
  else if (has && !goal) [chip, tone] = steady ? ['Still', 'green'] : [state.calibrationMotionDetected ? 'Movement detected' : 'Checking stillness', 'amber'];
  else if (has && !aligned) [chip, tone] = [`Not yet · ${up} is up`, 'amber'];
  else if (has && !steady) [chip, tone] = ['Hold still', 'amber'];
  else if (has) [chip, tone] = ['Placed right', 'green'];
  return { has, values, goal, axisOk, aligned, up, still, steady, tolerance, ready: has && (goal ? aligned : true) && steady, chip, tone };
}

// ---- Small pieces ----
const check = (cls = '') => `<svg class="cal-check ${cls}" viewBox="0 0 14 14" aria-hidden="true"><path d="M3 7.5 L6 10 L11 4"/></svg>`;
const rotation = deg => ({ 0: 'rot-0', 90: 'rot-90', '-90': 'rot-n90', 180: 'rot-180' })[deg] || 'rot-0';
function figure(pose, size, alt = '') {
  const sideways = Math.abs(pose.rotate) === 90;
  return `<span class="cal-figure ${size} ${sideways ? 'sideways' : ''}"><img src="${IMAGES}${pose.image}" class="${rotation(pose.rotate)}" alt="${esc(alt)}" loading="lazy"></span>`;
}
const signed = id => `${id.endsWith('_pos') ? '+' : '−'}${id[0].toUpperCase()}`;
// The Pi's last_error, shown in full. Empty when there is none.
function errorBanner(job, intro = 'The robot reported an error') {
  const text = jobError(job);
  return text ? `<div class="cal-error" role="alert"><strong>${esc(intro)}</strong><span class="mono">${esc(text)}</span></div>` : '';
}

// Live accelerometer and gyroscope values. app.js updates the data-accel /
// data-gyro / data-spark elements on every telemetry poll.
function imuReadings(state) {
  const a = imuAxes(state.imu);
  return `<section class="panel imu-panel">${panelHead('A sense of balance', label(state), tag(state.imu ? 'Receiving' : 'Waiting', state.imu ? 'green' : 'neutral'))}<div class="imu-headline">
        <span class="imu-illustration">${icon('imu')}</span>
        <div>
        <strong>6<span>axis</span>
        </strong>
        <p>Accelerometer + gyroscope</p>
        </div>
        <span class="mono muted">${esc(state.hardware?.hardware?.imu?.backend === 'mpu6050_i2c' ? 'MPU6050 / I²C' : 'IMU SENSOR')}</span>
        </div>
        <div class="imu-axis-grid">
        <div>
        <h3>Acceleration <small>g</small>
        </h3>${AXES.map((v, i) => `<div class="axis-reading">
        <span class="axis-name axis-${i}">${v}</span>
        <strong data-accel="${i}">${format(a.accel[i], 3)}</strong>
        <svg viewBox="0 0 180 30" class="sparkline" data-spark="${i}">
        <path d="M0 15h180"/>
        </svg>
        </div>`).join('')}</div>
        <div>
        <h3>Angular velocity <small>°/s</small>
        </h3>${AXES.map((v, i) => `<div class="axis-reading">
        <span class="axis-name axis-${i}">${v}</span>
        <strong data-gyro="${i}">${format(a.gyro[i], 3)}</strong>
        <span class="axis-description">GYROSCOPE</span>
        </div>`).join('')}</div>
        </div>
        </section>`;
}

// ---- Step 0: choose what to calibrate ----
function chooser(state) {
  const thumbs = CALIBRATION_POSES.map((p, i) => `<span class="cal-thumb">${figure(p, 'tiny', p.name)}<small>${i + 1}. ${esc(p.name)}</small></span>`).join('');
  return `<section class="cal-intro"><h2>What would you like to calibrate?</h2><p>Each calibration walks you through it step by step. Recommended order: gyroscope first, then accelerometer.</p></section>
        <div class="cal-choices">
        <article class="cal-card">
        <div class="cal-card-media">${figure(poseById('x_pos'), 'medium', 'Robot standing upright on a flat table')}<span class="cal-floor"></span><span class="cal-chip green">Start here</span></div>
        <div class="cal-card-body">
        <div class="cal-card-title"><h3>Gyroscope</h3><span class="mono muted">gyro</span></div>
        <p>Removes drift, so the robot knows when it is really not turning.</p>
        <div class="cal-meta"><span><strong>1</strong> position</span><span>About <strong>10 seconds</strong></span></div>
        <ol><li>Stand the robot on a flat table</li><li>Let go and keep everything still</li><li>Save the result</li></ol>
        <button class="button primary cal-cta" data-op="calibration-open" data-kind="gyro" ${disabled(state, 'StartIMUCalibration')}>${icon('target')} Start gyroscope calibration</button>
        </div>
        </article>
        <article class="cal-card">
        <div class="cal-card-media cal-thumbs">${thumbs}</div>
        <div class="cal-card-body">
        <div class="cal-card-title"><h3>Accelerometer</h3><span class="mono muted">accel6</span></div>
        <p>Corrects tilt, so balance and auto stand-up read “level” correctly.</p>
        <div class="cal-meta"><span><strong>6</strong> positions</span><span>About <strong>3 minutes</strong></span></div>
        <ol><li>A photo shows you each position</li><li>A live check turns green when the robot is placed right</li><li>Capture, confirm, move on — then save</li></ol>
        <button class="button cal-cta outline" data-op="start-calibration" data-kind="accel6" ${disabled(state, 'StartIMUCalibration')}>${icon('target')} Start accelerometer calibration</button>
        </div>
        </article>
        </div>
        <section class="panel cal-before">
        <div><strong>Before you start</strong><p>A flat, stable table · a folded towel to support the robot on its side · nobody bumping the table while it captures.</p></div>
        <label class="field">Samples per capture<input id="calibration-samples" type="number" min="100" max="1000" step="10" value="${esc(state.calibrationSamples || 200)}"></label>
        <span class="mono muted">100–1000 · more samples = steadier, slower</span>
        ${state.demo ? `<label class="cal-demo-option"><input type="checkbox" id="demo-tilt-capture" ${state.calibrationDemoTilt ? 'checked' : ''}> Demo only: make the capture that completes the six slightly tilted, to try the “needs correction” and redo flow.</label>` : ''}
        </section>`;
}

// ---- Wizard frame: top bar (title, job, progress segments, cancel) ----
function frame(state, { title, segments, caption, body, cancelOp = 'cancel-calibration', cancelDisabled = false }) {
  const job = state.calibrationJob;
  return `<section class="panel cal-wizard" aria-label="Calibration wizard">
        <div class="cal-bar">
        <div><strong>${esc(title)}</strong><small class="mono">${job ? `JOB ${esc(state.calibrationJobId || '—')} · ${esc(jobState(job))}` : 'NOT STARTED'}</small></div>
        <div class="cal-overall"><div class="cal-segments cols-${segments.length}">${segments.map(s => `<span class="${s}"></span>`).join('')}</div><span>${esc(caption)}</span></div>
        <button class="button" data-op="${cancelOp}" ${cancelDisabled || state.busy ? 'disabled' : ''}>Cancel calibration</button>
        </div>${jobState(job) === 'cancelling' ? '<div class="cal-error neutral" role="status"><strong>Cancelling on the robot…</strong><span>Waiting for the robot to confirm.</span></div>' : ''}${body}</section>`;
}
function railItem({ op, pose, num, name, sub, status, disabledAttr }) {
  const mark = status === 'done' ? `<span class="cal-num done">${check()}</span>` : status === 'busy' ? '<span class="cal-num spinner" aria-hidden="true"></span>' : `<span class="cal-num ${status}">${num}</span>`;
  return `<li><button class="cal-step ${status}" ${op ? `data-op="${op}"` : ''} ${pose ? `data-pose="${pose}"` : ''} ${status === 'current' || status === 'busy' ? 'aria-current="step"' : ''} ${disabledAttr ? 'disabled' : ''}>${mark}<span><strong>${esc(name)}</strong><small>${esc(sub)}</small></span></button></li>`;
}

// Live check panel. data-cal-live carries the pose id ('' = stillness only).
function livePanel(state, poseId) {
  const c = liveCheck(state, poseId);
  const rows = AXES.map((axis, i) => {
    const goal = c.goal ? c.goal[i] : null;
    return `<div class="cal-axis"><div><strong>${axis}</strong><span><span data-cal-value="${i}">${format(c.values[i], 2)}</span> g${goal === null ? '' : ` <small>/ target ${goal ? (goal > 0 ? '+1.00' : '−1.00') : '0.00'}</small>`}</span></div>
        <div class="cal-track">${goal === null ? '' : `<span class="cal-target ${goal > 0 ? 't-pos' : goal < 0 ? 't-neg' : 't-zero'}"></span>`}<span class="cal-dot ${c.axisOk[i] ? 'ok' : ''}" data-cal-dot="${i}"></span></div></div>`;
  }).join('');
  return `<div class="cal-live" data-cal-live="${poseId || ''}">
        <div class="cal-aside-head"><strong>Live check</strong><span class="cal-chip ${c.tone}" data-cal-chip>${esc(c.chip)}</span></div>
        <p data-cal-tolerance>${poseId ? `Raw sensor reading: ${signed(poseId)} should read ${poseId.endsWith('_pos') ? '+' : '−'}1 g (±${c.tolerance.toFixed(2)}) and the other axes 0 g (±${c.tolerance.toFixed(2)}). The Pi checks stability during capture.` : 'The robot must not move while sampling. Any still position works.'}</p>
        ${rows}
        <div class="cal-facts"><span>Currently up</span><strong class="mono" data-cal-up>${esc(c.up)}</strong><span>Still for</span><strong class="mono" data-cal-still>${c.still.toFixed(1)} s</strong></div>
        </div>`;
}
function progressBlock(job, samples, label) {
  const p = jobProgress(job);
  return `<div class="cal-sampling">${p === null
    ? `<div class="cal-big mono">${esc(samples)}<small> samples</small></div><progress class="indeterminate" aria-label="${esc(label)}"></progress><span>${esc(label)}…</span>`
    : `<div class="cal-big mono">${Math.round(p * samples)}<small> / ${esc(samples)} samples</small></div><progress max="100" value="${Math.round(p * 100)}" aria-label="${esc(label)}"></progress><span>${Math.round(p * 100)}% · keep still</span>`}</div>`;
}

// ---- Failed six-pose check: what to redo, and why ----
const grams = value => (Number.isFinite(value) ? `${value.toFixed(3)} g` : 'not reported');
const poseLabel = id => `${poseById(id)?.name || id} (${signed(id)})`;
function correctionList(verdict) {
  const items = [
    ...verdict.failing.map(f => `<li><div><strong>Redo ${esc(poseLabel(f.pose))}.</strong><span>Error: ${grams(f.error)}. Allowed: ${grams(f.limit)}.</span></div><button class="button primary" data-op="calibration-step" data-pose="${f.pose}">Redo ${esc(poseById(f.pose)?.name || f.pose)}</button></li>`),
    ...verdict.biasAxes.map(b => `<li><div><strong>Redo ${b.poses.map(id => esc(poseLabel(id))).join(' and ')}.</strong><span>Bias on ${b.axis.toUpperCase()}: ${grams(b.bias === null ? null : Math.abs(b.bias))}. Allowed: ${grams(b.limit)}.</span></div><span class="cal-fix-buttons">${b.poses.map(id => `<button class="button primary" data-op="calibration-step" data-pose="${id}">Redo ${esc(poseById(id)?.name || id)}</button>`).join('')}</span></li>`)
  ];
  const robotSaid = verdict.message ? `The robot’s message: “${esc(verdict.message)}”` : 'The robot did not send a message.';
  if (verdict.source === 'none' || !items.length) {
    return `<div class="cal-error" role="alert"><strong>The robot did not report which position caused this.</strong><span>${robotSaid}</span><span>Redo any position that may have moved or been tilted, one at a time (Redo buttons below). Each redo re-checks the result; the other captures are kept.</span></div>`;
  }
  const source = verdict.source === 'robot'
    ? 'Reported by the robot.'
    : `Calculated by this page from the six averages the robot reported, using the robot’s formula and its limit. ${robotSaid}`;
  return `<div class="cal-fix" role="alert"><ul class="cal-fix-list">${items.join('')}</ul><p class="cal-fix-source">${source}</p></div>`;
}

// ---- Accelerometer: six positions ----
function accelWizard(state) {
  const job = state.calibrationJob, done = capturedPoses(job) || [], samples = jobSamples(job, state.calibrationSamples || 200);
  const capturing = state.calibrationCapturing, just = state.calibrationJustCaptured;
  const step = capturing || just || currentStep(state);
  const allDone = CALIBRATION_POSES.every(p => done.includes(p.id));
  const index = CALIBRATION_POSES.findIndex(p => p.id === step);
  // Final six-pose check (components/imu-validation.mjs). "Ready" only when the robot accepted it.
  const verdict = sixPoseCheck(job, state.calibrationSettings);
  const needsRedo = new Set(verdict.status === 'invalid' ? [...verdict.failing.map(f => f.pose), ...verdict.biasAxes.flatMap(b => b.poses)] : []);
  const segments = CALIBRATION_POSES.map(p => needsRedo.has(p.id) ? 'redo' : done.includes(p.id) ? 'done' : p.id === step ? 'current' : '');
  const rail = `<nav class="cal-rail" aria-label="Steps"><ol>${CALIBRATION_POSES.map((p, i) => railItem({
    op: 'calibration-step', pose: p.id, num: i + 1, name: p.name,
    sub: capturing === p.id ? `Capturing… · ${p.id}` : just === p.id ? `Just captured · ${p.id}` : needsRedo.has(p.id) ? `Redo · ${p.id}` : done.includes(p.id) ? `Captured · ${p.id}` : step === p.id ? `Now · ${p.id}` : p.id,
    status: capturing === p.id ? 'busy' : needsRedo.has(p.id) && step !== p.id ? 'redo' : done.includes(p.id) && step !== p.id ? 'done' : step === p.id ? 'current' : '',
    disabledAttr: !!capturing || state.busy
  })).join('')}${railItem({ op: 'calibration-step', pose: 'review', num: '✓', name: 'Review & save',
    sub: verdict.status === 'valid' ? 'Ready' : verdict.status === 'invalid' ? 'Needs correction' : allDone ? 'Checking…' : 'After all six',
    status: step === 'review' ? 'current' : verdict.status === 'invalid' ? 'redo' : 'last', disabledAttr: !allDone || !!capturing || state.busy })}</ol></nav>`;
  const caption = verdict.status === 'invalid' ? 'All 6 captured · needs correction' : allDone ? 'All 6 positions captured' : `${done.length} of 6 positions captured`;

  if (step === 'review') {
    const invalid = verdict.status === 'invalid';
    const cards = CALIBRATION_POSES.map(p => {
      const redo = needsRedo.has(p.id);
      return `<article class="cal-review-card ${redo ? 'needs-redo' : ''}"><div class="cal-review-media">${figure(p, 'small', p.name)}${redo ? '<span class="cal-badge redo" aria-label="Needs redo">!</span>' : done.includes(p.id) ? `<span class="cal-badge">${check()}</span>` : ''}</div>
        <div><span><strong>${esc(p.name)}</strong><small class="mono">${p.id} · ${signed(p.id)}${redo ? ' · needs redo' : ''}</small></span><button class="button ${redo ? 'primary' : ''}" data-op="calibration-step" data-pose="${p.id}">Redo</button></div></article>`;
    }).join('');
    const heading = invalid
      ? `<div class="cal-copy"><h2>Needs correction — calibration is not valid yet.</h2><p>All six positions are captured, but the robot did not accept the combined result. Redo the position${verdict.failing.length + verdict.biasAxes.length === 1 ? '' : 's'} below. The other captures are kept, and every redo re-checks the result.</p></div>${correctionList(verdict)}`
      : verdict.status === 'valid'
        ? `<div class="cal-copy"><h2>Everything is captured</h2><p>The robot accepted the six-position result. Check the list, redo any position that looked shaky, then save the result to the robot.</p></div>`
        : verdict.status === 'no-result'
          ? `<div class="cal-error" role="alert"><strong>The robot reports “ready” but sent no valid result.</strong><span>Save stays locked. Refresh the page or redo a position to let the robot check again.</span></div><div class="cal-copy"><h2>Waiting for a valid result from the robot</h2></div>`
          : `${errorBanner(job)}<div class="cal-copy"><h2>Waiting for the robot’s result</h2><p>Save unlocks when the robot reports the calibration as ready with a valid result.</p></div>`;
    const canSave = canSaveCalibration(job);
    return frame(state, { title: 'Review & save', segments, caption, body: `<div class="cal-body">${rail}<div class="cal-main wide">
        ${heading}
        <div class="cal-review-grid">${cards}</div>
        <div class="cal-save"><div><strong>Save to the robot</strong><p>${canSave ? 'Writes the new accelerometer offsets to the Pi. Nothing changes on the robot until you save.' : 'Save unlocks only when the robot reports the calibration as ready with a valid result. Six captured positions alone are not enough.'}</p></div>
        <div class="cal-actions"><button class="button" data-op="cancel-calibration">Discard</button><button class="button primary" data-op="save-calibration" ${canSave ? disabled(state, 'SaveIMUCalibration') : 'disabled'}>Save calibration</button></div></div>
        </div></div>` });
  }

  const pose = poseById(step);
  const stageClass = capturing ? 'capturing' : just ? 'captured' : '';
  const overlay = capturing ? '<span class="cal-stage-pill dark">Hold still — capturing</span>'
    : just ? `<span class="cal-stage-done"><span class="cal-done-icon">${check()}</span><span class="cal-stage-pill green">${esc(pose.name)} captured</span></span>`
    : `<span class="cal-stage-pill">${esc(pose.facing)}</span>`;
  const stage = `<div class="cal-stage ${stageClass}">${figure(pose, 'large', `Robot ${pose.name.toLowerCase()}: ${pose.facing.toLowerCase()}`)}<span class="cal-floor"></span><span class="cal-floor-label mono">TABLE</span>
        <span class="cal-up"><svg viewBox="0 0 28 96" aria-hidden="true"><path d="M14 92 L14 8 M4 20 L14 6 L24 20"/></svg><span class="mono">${signed(pose.id)} up</span></span>${overlay}</div>`;
  const copy = capturing
    ? `<div class="cal-copy"><h2>Keep it ${esc(pose.name.toLowerCase())}</h2><p>Don’t touch the robot or the table until the capture finishes.</p></div>`
    : just
      ? `<div class="cal-copy"><h2>Nice — that position is done</h2><p>The samples are stored in this calibration job. You can pick the robot up now. Nothing is saved to the robot until the last step.</p></div>`
      : `${errorBanner(job, 'The robot rejected the last capture')}<div class="cal-copy"><h2>Step ${index + 1}: ${esc(pose.title)}</h2><ol>${pose.steps.map(s => `<li>${esc(s)}</li>`).join('')}</ol><p class="cal-tip">Tip: ${esc(pose.tip)}</p></div>`;

  let aside;
  if (capturing) {
    aside = `<div class="cal-aside-head"><strong>Capturing</strong><span class="cal-chip accent">In progress</span></div>${progressBlock(job, samples, 'Capturing samples')}
        <div class="cal-facts"><span>Position</span><strong class="mono">${signed(pose.id)} up</strong></div><div class="cal-grow"></div>
        <button class="button cal-big-button" disabled>Capturing…</button><span class="cal-hint">Progress updates automatically</span>`;
  } else if (just) {
    const nextId = nextStep(state, pose.id), next = poseById(nextId);
    aside = `<div class="cal-result" role="status">${check('filled')}<div><strong>Step ${index + 1} complete</strong><span>${esc(caption)}</span></div></div>
        <span class="cal-eyebrow mono">UP NEXT</span>
        ${next ? `<div class="cal-next">${figure(next, 'tiny')}<div><strong>${esc(next.name)}</strong><span>${esc(next.title)}. ${signed(next.id)} points to the ceiling.</span></div></div>` : `<div class="cal-next"><div><strong>Review &amp; save</strong><span>All six positions are captured.</span></div></div>`}
        <div class="cal-grow"></div>
        <button class="button primary cal-big-button" data-op="calibration-next">${next ? `Next: ${esc(next.name)}` : 'Review &amp; save'} →</button>
        <button class="button" data-op="calibration-redo" data-pose="${pose.id}">Redo this position</button>`;
  } else {
    const c = liveCheck(state, pose.id);
    aside = `${livePanel(state, pose.id)}<div class="cal-grow"></div>
        <button class="button cal-big-button ${c.ready ? 'primary' : ''}" data-op="capture-pose" data-pose="${pose.id}" data-cal-capture ${disabled(state, 'CaptureIMUCalibrationPose')}>${c.ready ? 'Capture this position' : 'Capture anyway'}</button>
        <span class="cal-hint">Takes ${esc(samples)} samples · hold still</span>`;
  }
  return frame(state, { title: `Six positions · step ${index + 1} of 6`, segments, caption, cancelDisabled: !!capturing,
    body: `<div class="cal-body">${rail}<div class="cal-main">${stage}${copy}</div><aside class="cal-aside">${aside}</aside></div>` });
}

// ---- Gyroscope: place → sample → save ----
function gyroWizard(state) {
  const job = state.calibrationJob, status = jobState(job), samples = jobSamples(job, state.calibrationSamples || 200);
  const phase = !job ? 'place' : isSampling(job) ? 'sampling' : 'review';
  const steps = [['Place on a table', 'place'], ['Keep still', 'sampling'], ['Review & save', 'review']];
  const at = steps.findIndex(s => s[1] === phase);
  const rail = `<nav class="cal-rail" aria-label="Steps"><ol>${steps.map(([name], i) => railItem({ num: i + 1, name,
    sub: i < at ? 'Done' : i === at ? (phase === 'sampling' ? 'Sampling…' : 'Now') : i === 2 ? 'Writes offsets to the Pi' : '',
    status: i < at ? 'done' : i === at ? (phase === 'sampling' ? 'busy' : 'current') : '', disabledAttr: true })).join('')}</ol></nav>`;
  const segments = steps.map((s, i) => i < at ? 'done' : i === at ? 'current' : '');
  const stage = `<div class="cal-stage ${phase === 'sampling' ? 'capturing' : ''}">${figure(poseById('x_pos'), 'large', 'Robot standing upright on a flat table')}<span class="cal-floor"></span><span class="cal-floor-label mono">TABLE</span>${phase === 'sampling' ? '<span class="cal-stage-pill dark">Hands off — sampling</span>' : phase === 'review' ? `<span class="cal-stage-done"><span class="cal-done-icon">${check()}</span><span class="cal-stage-pill green">Sampling finished</span></span>` : '<span class="cal-stage-pill">Any still position works</span>'}</div>`;
  let copy, aside;
  if (phase === 'place') {
    copy = `${errorBanner(job)}<div class="cal-copy"><h2>Leave the robot completely still</h2><ol><li>Stand it upright on a flat, stable table.</li><li>Take your hands away and don’t bump the table.</li><li>Press Start sampling and wait for the bar to fill — about 10 seconds.</li></ol></div>`;
    const c = liveCheck(state, null);
    aside = `${livePanel(state, null)}<div class="cal-grow"></div><button class="button cal-big-button ${c.ready ? 'primary' : ''}" data-op="start-calibration" data-kind="gyro" data-cal-capture ${disabled(state, 'StartIMUCalibration')}>${c.ready ? 'Start sampling' : 'Start anyway'}</button><span class="cal-hint">Takes ${esc(samples)} samples · hold still</span>`;
  } else if (phase === 'sampling') {
    copy = `<div class="cal-copy"><h2>Keep everything still</h2><p>Don’t touch the robot or the table until the bar fills.</p></div>`;
    aside = `<div class="cal-aside-head"><strong>Sampling</strong><span class="cal-chip accent">In progress</span></div>${progressBlock(job, samples, 'Sampling the gyroscope')}<div class="cal-grow"></div><button class="button cal-big-button" disabled>Save calibration</button><span class="cal-hint">Unlocks when sampling finishes</span>`;
  } else {
    copy = `<div class="cal-copy"><h2>Sampling finished</h2><p>The gyroscope offsets are measured. Save them to the robot, or cancel to keep the current ones.</p></div>`;
    aside = `${canSaveCalibration(job) ? `<div class="cal-result" role="status">${check('filled')}<div><strong>Ready to save</strong><span>Job state: ${esc(status)}</span></div></div>` : `${errorBanner(job)}<div class="cal-result" role="status"><div><strong>Not ready to save</strong><span>Job state: ${esc(status)} · waiting for a valid result from the robot</span></div></div>`}<div class="cal-grow"></div><button class="button primary cal-big-button" data-op="save-calibration" ${canSaveCalibration(job) ? disabled(state, 'SaveIMUCalibration') : 'disabled'}>Save calibration</button><button class="button" data-op="cancel-calibration">Discard</button>`;
  }
  return frame(state, { title: `Gyroscope · step ${at + 1} of 3`, segments, caption: ['Place the robot', 'Sampling', 'Ready to save'][at],
    cancelOp: job ? 'cancel-calibration' : 'calibration-close', body: `<div class="cal-body">${rail}<div class="cal-main">${stage}${copy}</div><aside class="cal-aside">${aside}</aside></div>` });
}

// ---- Finished / failed ----
function finished(state) {
  const kind = (state.calibrationJob?.kind || state.calibrationKind) === 'accel6' ? 'Accelerometer' : 'Gyroscope';
  return `<section class="panel cal-wizard cal-finished" role="status"><span class="cal-done-icon large">${check()}</span><h2>${kind} calibration saved</h2><p>The new offsets are stored on the robot.</p>
        <div class="cal-actions"><button class="button primary" data-op="calibration-close">Done</button></div></section>`;
}
function failed(state) {
  const job = state.calibrationJob;
  const reason = jobError(job) || job?.message || `The robot reported “${jobState(job)}”.`;
  return `<section class="panel cal-wizard cal-finished" role="alert"><h2>${jobState(job) === 'cancelled' ? 'The calibration was cancelled' : 'The calibration stopped'}</h2><p class="cal-error-text"><strong>Robot message:</strong> <span class="mono">${esc(reason)}</span></p>
        <div class="cal-actions"><button class="button primary" data-op="calibration-close">Start over</button></div></section>`;
}

export function imuCalibration(state) {
  const job = state.calibrationJob, status = jobState(job);
  let content;
  if (job && (status === 'saved' || state.calibrationSaved)) content = finished(state);
  else if (job && ['failed', 'error', 'cancelled'].includes(status)) content = failed(state);
  else if ((job?.kind || state.calibrationKind) === 'accel6') content = accelWizard(state);
  else if (job || state.calibrationDraft === 'gyro') content = gyroWizard(state);
  else content = `${imuReadings(state)}${chooser(state)}`;
  return `<div class="imu-calibration-tab">${content}</div>`;
}
