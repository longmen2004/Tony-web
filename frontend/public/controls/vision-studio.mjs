// Pure helpers for Vision Studio: state defaults, sRGB -> OpenCV 8-bit LAB conversion,
// automatic min/max range derivation from eyedropper samples, and client-side LAB mask rendering.

export const DEFAULT_LAB_RANGES = {
  red: { min: [0, 150, 130], max: [255, 255, 255] },
  green: { min: [0, 0, 110], max: [255, 115, 255] },
  blue: { min: [0, 100, 0], max: [255, 170, 115] }
};

export const RESOLUTION_PRESETS = [
  { id: '320x240', label: '320 × 240', width: 320, height: 240 },
  { id: '640x480', label: '640 × 480', width: 640, height: 480 },
  { id: '1280x720', label: '1280 × 720 (HD)', width: 1280, height: 720 }
];

export const FPS_PRESETS = [15, 20, 30, 60];

export function freshVisionStudio() {
  return {
    tab: 'lab',           // 'lab' | 'camera' | 'captures'
    grid: false,
    crosshair: false,
    flipH: false,
    flipV: false,
    eyedropper: false,
    maskMode: 'single',   // 'single' | 'split' | 'mask'
    splitPos: 50,         // 0..100
    detectOverlay: false,
    detectColor: 'red',
    detection: null,      // { found, color, center, bounds, capturedAt }
    cursor: null,         // { x, y } normalized 0..1
    sampled: null,        // { rgb: [r,g,b], lab: [l,a,b], x, y }
    labEpoch: null,
    labLoading: false,
    fps: null,
    recording: false,
    recordSec: 0,
    captures: []          // [{ id, kind: 'image'|'video', url, name, at, width, height }]
  };
}

const clamp255 = value => Math.max(0, Math.min(255, Math.round(value)));

// Convert sRGB (0..255) to OpenCV 8-bit CIE LAB (L: 0..255, A: 0..255, B: 0..255).
// Matches cv2.cvtColor(bgr, cv2.COLOR_BGR2LAB) D65 reference white.
export function rgbToOpenCvLab(r, g, b) {
  const lin = c => {
    const v = Math.max(0, Math.min(255, c)) / 255;
    return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  };
  const R = lin(r), G = lin(g), B = lin(b);
  const X = (R * 0.4124564 + G * 0.3575761 + B * 0.1804375) / 0.95047;
  const Y = (R * 0.2126729 + G * 0.7151522 + B * 0.0721750);
  const Z = (R * 0.0193339 + G * 0.1191920 + B * 0.9503041) / 1.08883;
  const f = t => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const fx = f(X), fy = f(Y), fz = f(Z);
  const Lstar = 116 * fy - 16;
  const astar = 500 * (fx - fy);
  const bstar = 200 * (fy - fz);
  return [
    clamp255((Lstar * 255) / 100),
    clamp255(astar + 128),
    clamp255(bstar + 128)
  ];
}

// Build a clean OpenCV LAB [min, max] range around a sampled [L, A, B] point.
export function labRangeFromSample(lab, tolerance = { l: 40, a: 22, b: 22 }) {
  const [L, A, B] = lab;
  return {
    min: [clamp255(L - tolerance.l), clamp255(A - tolerance.a), clamp255(B - tolerance.b)],
    max: [clamp255(L + tolerance.l), clamp255(A + tolerance.a), clamp255(B + tolerance.b)]
  };
}

// Compute a white-on-black binary mask (RGBA Uint8ClampedArray) for a source RGBA ImageData
// using OpenCV 8-bit LAB [min, max] thresholds.
export function computeLabMask(rgba, width, height, min, max) {
  const out = new Uint8ClampedArray(width * height * 4);
  const [lMin, aMin, bMin] = min;
  const [lMax, aMax, bMax] = max;
  for (let i = 0; i < rgba.length; i += 4) {
    const [L, A, B] = rgbToOpenCvLab(rgba[i], rgba[i + 1], rgba[i + 2]);
    const match = L >= lMin && L <= lMax && A >= aMin && A <= aMax && B >= bMin && B <= bMax;
    const v = match ? 255 : 0;
    out[i] = v;
    out[i + 1] = v;
    out[i + 2] = v;
    out[i + 3] = 255;
  }
  return out;
}

// Current LAB profile for the selected color, with safe defaults.
export function currentLabRange(state) {
  const color = state.labColor || 'red';
  const stored = state.labValues?.[color];
  if (stored && Array.isArray(stored.min) && Array.isArray(stored.max)) {
    return {
      color,
      min: stored.min.map(v => clamp255(Number(v) || 0)),
      max: stored.max.map(v => clamp255(Number(v) || 0))
    };
  }
  const fallback = DEFAULT_LAB_RANGES[color] || DEFAULT_LAB_RANGES.red;
  return { color, min: [...fallback.min], max: [...fallback.max] };
}
