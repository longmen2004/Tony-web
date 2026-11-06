// Mode 2 "Automatic" ball selection: find ONE roughly round, solid region of a chosen
// named color in a decoded camera frame. Plain color matching, not object recognition:
//
//   1. color mask   every pixel is tested against the chosen color's HSV range
//   2. components   4-connected regions of matching pixels (iterative, bounded)
//   3. shape filter size, bounding-box aspect, hole-filled fill ratio, solidity and
//                   radial compactness keep round solid blobs and drop thin noise, rings,
//                   squares, bars and large background patches
//   4. ambiguity    two similar-sized round blobs -> no answer (the user must clear one
//                   or use Manual); a clearly dominant one wins
//   5. sample point the Pi samples the ball color around SetPoint, so the returned point
//                   is a pixel near the center whose neighborhood is (almost) all the
//                   chosen color, never a white highlight or hole in the middle
//
// Input: { width, height, data } with RGBA bytes (jpeg-js output). No I/O here.

const COLORS = Object.freeze({
  // hue in degrees [0, 360); s and v in [0, 1]. Red wraps around 0.
  red: { label: 'Red', swatch: '#d93025', hue: [[0, 15], [340, 360]], minS: 0.45, minV: 0.25 },
  green: { label: 'Green', swatch: '#2e9d48', hue: [[75, 165]], minS: 0.35, minV: 0.20 },
  blue: { label: 'Blue', swatch: '#2563eb', hue: [[195, 255]], minS: 0.40, minV: 0.20 }
});

const LIMITS = Object.freeze({
  minAreaPx: 40,          // absolute floor (~ a 7 px wide disk)
  minAreaFraction: 0.0003, // relative floor: 92 px on 640 x 480
  maxAreaFraction: 0.25,  // bigger than a quarter of the frame = background, not a ball
  minAspect: 0.6,         // bounding box width / height (and inverse)
  minFill: 0.62,          // filled area / bbox area: disk 0.785, square 1.0, diamond 0.5
  maxFill: 0.9,
  minSolidity: 0.6,       // matching pixels / filled area: a thin ring is far below
  minCompact: 0.95,       // share of pixels within 1.2 x the equivalent radius of the centroid
  ambiguityRatio: 0.5,    // second round blob at least half the size of the first -> ambiguous
  sampleMatch: 0.97,      // share of matching pixels the sample neighborhood needs
  maxComponents: 4096,    // stop labelling after this many regions (noise frame)
  maxShapeChecks: 32      // only the largest regions get the shape tests
});

function isColorName(value) { return typeof value === 'string' && Object.hasOwn(COLORS, value); }

// HSV match for one RGB pixel.
function matches(range, r, g, b) {
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const v = max / 255;
  if (v < range.minV || max === 0) return false;
  const delta = max - min;
  if (delta / max < range.minS) return false;
  let h;
  if (max === r) h = 60 * (((g - b) / delta) % 6);
  else if (max === g) h = 60 * ((b - r) / delta + 2);
  else h = 60 * ((r - g) / delta + 4);
  if (h < 0) h += 360;
  return range.hue.some(([from, to]) => h >= from && h < to);
}

function colorMask({ width, height, data }, range) {
  const mask = new Uint8Array(width * height);
  for (let i = 0, p = 0; i < mask.length; i++, p += 4) mask[i] = matches(range, data[p], data[p + 1], data[p + 2]) ? 1 : 0;
  return mask;
}

// Label 4-connected regions. Returns per-region stats; labels[] holds region index + 1.
function components(mask, width, height) {
  const labels = new Int32Array(mask.length);
  const stack = new Int32Array(mask.length);
  const regions = [];
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start] || labels[start]) continue;
    if (regions.length >= LIMITS.maxComponents) return { labels, regions, truncated: true };
    const id = regions.length + 1;
    let top = 0, area = 0, sumX = 0, sumY = 0;
    let left = width, right = -1, upper = height, lower = -1;
    stack[top++] = start; labels[start] = id;
    while (top) {
      const index = stack[--top];
      const x = index % width, y = (index - x) / width;
      area++; sumX += x; sumY += y;
      if (x < left) left = x; if (x > right) right = x;
      if (y < upper) upper = y; if (y > lower) lower = y;
      if (x > 0 && mask[index - 1] && !labels[index - 1]) { labels[index - 1] = id; stack[top++] = index - 1; }
      if (x < width - 1 && mask[index + 1] && !labels[index + 1]) { labels[index + 1] = id; stack[top++] = index + 1; }
      if (y > 0 && mask[index - width] && !labels[index - width]) { labels[index - width] = id; stack[top++] = index - width; }
      if (y < height - 1 && mask[index + width] && !labels[index + width]) { labels[index + width] = id; stack[top++] = index + width; }
    }
    regions.push({ id, area, cx: sumX / area, cy: sumY / area, left, right, top: upper, bottom: lower });
  }
  return { labels, regions, truncated: false };
}

// Pixels of the bounding box that are not the region but cannot reach the box edge
// through non-region pixels are holes (e.g. a white highlight). Returns the hole count.
function holeCount(region, labels, width) {
  const w = region.right - region.left + 1, h = region.bottom - region.top + 1;
  const outside = new Uint8Array(w * h);
  const stack = new Int32Array(w * h);
  let top = 0;
  const inRegion = (x, y) => labels[(region.top + y) * width + region.left + x] === region.id;
  const seed = (x, y) => { const i = y * w + x; if (!outside[i] && !inRegion(x, y)) { outside[i] = 1; stack[top++] = i; } };
  for (let x = 0; x < w; x++) { seed(x, 0); seed(x, h - 1); }
  for (let y = 0; y < h; y++) { seed(0, y); seed(w - 1, y); }
  while (top) {
    const i = stack[--top], x = i % w, y = (i - x) / w;
    if (x > 0) seed(x - 1, y); if (x < w - 1) seed(x + 1, y);
    if (y > 0) seed(x, y - 1); if (y < h - 1) seed(x, y + 1);
  }
  let holes = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (!outside[y * w + x] && !inRegion(x, y)) holes++;
  return holes;
}

// Shape tests. Returns null when the region is a plausible ball, else the reason.
function shapeProblem(region, labels, width) {
  const w = region.right - region.left + 1, h = region.bottom - region.top + 1;
  const aspect = Math.min(w, h) / Math.max(w, h);
  if (aspect < LIMITS.minAspect) return 'elongated';
  const filled = region.area + holeCount(region, labels, width);
  const fill = filled / (w * h);
  if (fill < LIMITS.minFill || fill > LIMITS.maxFill) return 'not-round';
  if (region.area / filled < LIMITS.minSolidity) return 'hollow';
  const limit = 1.2 * Math.sqrt(filled / Math.PI), limit2 = limit * limit;
  let near = 0;
  for (let y = region.top; y <= region.bottom; y++) for (let x = region.left; x <= region.right; x++) {
    if (labels[y * width + x] !== region.id) continue;
    const dx = x - region.cx, dy = y - region.cy;
    if (dx * dx + dy * dy <= limit2) near++;
  }
  if (near / region.area < LIMITS.minCompact) return 'not-round';
  region.filledArea = filled;
  return null;
}

// Nearest pixel to the centroid whose square neighborhood is almost all this region.
function samplePoint(region, labels, width) {
  const radius = Math.sqrt(region.filledArea / Math.PI);
  const half = Math.max(1, Math.min(10, Math.round(radius * 0.25)));
  const box = (2 * half + 1) ** 2;
  const candidates = [];
  for (let y = region.top + half; y <= region.bottom - half; y++) for (let x = region.left + half; x <= region.right - half; x++) {
    if (labels[y * width + x] === region.id) candidates.push([(x - region.cx) ** 2 + (y - region.cy) ** 2, x, y]);
  }
  candidates.sort((a, b) => a[0] - b[0]);
  const maxDistance2 = (radius * 0.6) ** 2; // stay well inside the ball, not on its rim
  for (const [distance2, x, y] of candidates) {
    if (distance2 > maxDistance2) break;
    let hits = 0;
    for (let yy = y - half; yy <= y + half; yy++) for (let xx = x - half; xx <= x + half; xx++) if (labels[yy * width + xx] === region.id) hits++;
    if (hits / box >= LIMITS.sampleMatch) return { x, y, half };
  }
  return null;
}

const round = value => Math.round(value * 1000) / 1000;

// Main entry. Never throws for odd image content; throws only for programming errors
// (bad color name or malformed image object), which the caller validates first.
function findBall(image, colorName) {
  if (!isColorName(colorName)) throw new TypeError('Unknown color');
  const { width, height, data } = image || {};
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 8 || height < 8 || !data || data.length < width * height * 4) throw new TypeError('Malformed image');
  const total = width * height;
  const mask = colorMask(image, COLORS[colorName]);
  const { labels, regions, truncated } = components(mask, width, height);
  const minArea = Math.max(LIMITS.minAreaPx, Math.round(total * LIMITS.minAreaFraction));
  const sized = regions.filter(r => r.area >= minArea && r.area <= total * LIMITS.maxAreaFraction)
    .sort((a, b) => b.area - a.area).slice(0, LIMITS.maxShapeChecks);
  const round_ = sized.filter(region => !shapeProblem(region, labels, width));
  const frame = { width, height };
  const tooLarge = regions.some(r => r.area > total * LIMITS.maxAreaFraction);
  if (!round_.length) return { found: false, reason: 'none', frame, ...(tooLarge ? { note: 'large-area' } : {}), ...(truncated ? { note: 'noisy' } : {}) };
  if (round_.length > 1 && round_[1].area >= round_[0].area * LIMITS.ambiguityRatio) return { found: false, reason: 'ambiguous', count: round_.filter(r => r.area >= round_[0].area * LIMITS.ambiguityRatio).length, frame };
  const best = round_[0];
  const sample = samplePoint(best, labels, width);
  if (!sample) return { found: false, reason: 'no-solid-interior', frame };
  return {
    found: true, frame,
    candidate: {
      // The point to send with SetPoint: a verified solid-color pixel (pixel center).
      x: round((sample.x + 0.5) / width), y: round((sample.y + 0.5) / height),
      center: { x: round((best.cx + 0.5) / width), y: round((best.cy + 0.5) / height) },
      bounds: { left: round(best.left / width), top: round(best.top / height), right: round((best.right + 1) / width), bottom: round((best.bottom + 1) / height) },
      areaPx: best.area, radiusPx: Math.round(Math.sqrt(best.filledArea / Math.PI) * 10) / 10, sampleHalfPx: sample.half
    }
  };
}

const colorList = () => Object.entries(COLORS).map(([id, c]) => ({ id, label: c.label, swatch: c.swatch }));

module.exports = { findBall, isColorName, colorList, COLORS, LIMITS };
