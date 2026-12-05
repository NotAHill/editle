// The colour pipeline in plain JS. It must match the shader in renderer.ts exactly,
// because the match score is computed here on a small sample of the photo.
import type { Params } from './params';

export interface Op { rg: number; gg: number; bg: number; k: number; s: number }

export function makeOp(e: Params): Op {
  const ex = Math.pow(2, e.exposure);
  const t = (e.temp / 100) * 0.45;
  return {
    rg: ex * (1 + t),
    gg: ex * (1 + t * 0.08),
    bg: ex * (1 - t),
    k: Math.pow(2, e.contrast / 60),
    s: Math.max(0, 1 + e.sat / 100),
  };
}

const DEC = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const c = i / 255;
  DEC[i] = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}
const enc = (l: number) => {
  l = l < 0 ? 0 : l > 1 ? 1 : l;
  return l <= 0.0031308 ? 12.92 * l : 1.055 * Math.pow(l, 1 / 2.4) - 0.055;
};
const toLin = (v: number) => {
  v = v < 0 ? 0 : v > 1 ? 1 : v;
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
};

/** Applies the edit to one 8-bit sRGB pixel. Returns sRGB values in 0..1 (clamped). */
export function applyPx(op: Op, R: number, G: number, B: number, out: number[]): void {
  let r = enc(DEC[R] * op.rg), g = enc(DEC[G] * op.gg), b = enc(DEC[B] * op.bg);
  r = (r - 0.5) * op.k + 0.5; g = (g - 0.5) * op.k + 0.5; b = (b - 0.5) * op.k + 0.5;
  const L = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  out[0] = clamp01(L + (r - L) * op.s);
  out[1] = clamp01(L + (g - L) * op.s);
  out[2] = clamp01(L + (b - L) * op.s);
}
const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

const f3 = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
function lab(r: number, g: number, b: number): [number, number, number] {
  const fx = f3((0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047);
  const fy = f3(0.2126 * r + 0.7152 * g + 0.0722 * b);
  const fz = f3((0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

/** Draws the photo small so the score can be computed quickly on the CPU. */
export function sampleImage(src: CanvasImageSource, w: number, h: number, maxW = 256): ImageData {
  const scale = Math.min(1, maxW / w);
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w * scale));
  c.height = Math.max(1, Math.round(h * scale));
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(src, 0, 0, c.width, c.height);
  return ctx.getImageData(0, 0, c.width, c.height);
}

/** Mean CIE76 ΔE between the edited sample and the original: how different the two look. */
export function meanDeltaE(sample: ImageData, e: Params): number {
  const op = makeOp(e), o = [0, 0, 0], s = sample.data;
  let sum = 0, n = 0;
  for (let i = 0; i < s.length; i += 4) {
    applyPx(op, s[i], s[i + 1], s[i + 2], o);
    const a = lab(toLin(o[0]), toLin(o[1]), toLin(o[2]));
    const b = lab(DEC[s[i]], DEC[s[i + 1]], DEC[s[i + 2]]);
    sum += Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
    n++;
  }
  return sum / n;
}

/**
 * Maps a mean ΔE to the 0–100 match score. The curve is forgiving near the top, where
 * differences are hard to see without a reference, and falls away quickly below it:
 * ΔE 2 ≈ 99, ΔE 5.5 ≈ 90 (the win line), ΔE 10 ≈ 71, ΔE 15 ≈ 46, ΔE 20 ≈ 25.
 */
export function scoreFromDeltaE(dE: number): number {
  return Math.max(0, Math.min(100, Math.round(100 * Math.exp(-Math.pow(dE / 17, 2)))));
}

export function matchScore(sample: ImageData, e: Params): number {
  return scoreFromDeltaE(meanDeltaE(sample, e));
}
