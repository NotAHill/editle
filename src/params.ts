// The four develop sliders, their hint thresholds, and the rules for judging a guess.
// The tiles are hints; the puzzle is won on the match score (see isWin).
// scripts/build_schedule.py mirrors `range`, `step` and `near`. Keep them in sync.

export type Key = 'exposure' | 'contrast' | 'temp' | 'sat';
export type Params = Record<Key, number>;

export interface ParamDef {
  key: Key;
  label: string;
  short: string;
  min: number;
  max: number;
  step: number;
  /** Within this distance of the answer the tile is green. */
  tol: number;
  /** Within this distance the tile is amber. */
  near: number;
  /** Magnitude range for a random scramble. */
  range: [number, number];
  hi: string;
  lo: string;
  grad: string;
  unit?: string;
}

// Calibrated on 25 Commons photos so each slider is about equally visible:
//   tol   ~ ΔE 2    (hard to see even side by side)
//   near  ~ ΔE 5
//   range ~ ΔE 6–13 (a scramble you can clearly see)
export const PARAMS: ParamDef[] = [
  { key: 'exposure', label: 'Exposure', short: 'Exp', min: -2, max: 2, step: 0.05, tol: 0.1, near: 0.3,
    range: [0.35, 0.9], hi: 'too bright', lo: 'too dark', unit: 'EV',
    grad: 'linear-gradient(90deg,#141414,#f4f4f4)' },
  { key: 'contrast', label: 'Contrast', short: 'Con', min: -60, max: 60, step: 1, tol: 6, near: 16,
    range: [18, 40], hi: 'too punchy', lo: 'too flat',
    grad: 'linear-gradient(90deg,#9c9c9c,#7c7c7c 50%,#0e0e0e 50.5%,#fafafa)' },
  { key: 'temp', label: 'Temperature', short: 'Temp', min: -100, max: 100, step: 1, tol: 10, near: 26,
    range: [30, 70], hi: 'too warm', lo: 'too cool',
    grad: 'linear-gradient(90deg,#3f7ad6,#e6e6e6 50%,#e2a935)' },
  { key: 'sat', label: 'Saturation', short: 'Sat', min: -100, max: 100, step: 1, tol: 12, near: 32,
    range: [40, 75], hi: 'too vivid', lo: 'too muted',
    grad: 'linear-gradient(90deg,#8c8c8c,#b0748a 50%,#ff2a6a 80%,#ff8a00)' },
];

export const MAX_EDITS = 5;
/** A match score at or above this solves the puzzle. */
export const WIN_MATCH = 90;

export function fmt(p: ParamDef, v: number): string {
  const sign = v > 0 ? '+' : v < 0 ? '−' : '';
  const num = p.step < 1 ? Math.abs(v).toFixed(2) : String(Math.abs(Math.round(v)));
  return sign + num + (p.unit ? ' ' + p.unit : '');
}

export const zeros = (): Params => ({ exposure: 0, contrast: 0, temp: 0, sat: 0 });

/** The edit actually applied to the original: the scramble plus the player's correction. */
export function eff(scr: Params, sl: Params): Params {
  return {
    exposure: scr.exposure + sl.exposure,
    contrast: scr.contrast + sl.contrast,
    temp: scr.temp + sl.temp,
    sat: scr.sat + sl.sat,
  };
}

export type TileState = 'hit' | 'near' | 'far';
export interface Tile { state: TileState; arrow: string; hint: string }

export function judge(scr: Params, sl: Params): Tile[] {
  const e = eff(scr, sl);
  return PARAMS.map(p => {
    const v = e[p.key];
    const a = Math.abs(v);
    const state: TileState = a <= p.tol + 1e-9 ? 'hit' : a <= p.near + 1e-9 ? 'near' : 'far';
    return {
      state,
      arrow: state === 'hit' ? '✓' : v > 0 ? '←' : '→',
      hint: state === 'hit' ? 'spot on' : v > 0 ? p.hi : p.lo,
    };
  });
}

/** Solved when the photo looks right (match score), or when every slider is spot on. */
export function isWin(tiles: Tile[], score: number): boolean {
  return score >= WIN_MATCH || tiles.every(t => t.state === 'hit');
}

/** A random scramble that never starts inside the amber zone. */
export function randomScramble(R: () => number, mult = 1): Params {
  const out = zeros();
  for (const p of PARAMS) {
    let mag = (p.range[0] + R() * (p.range[1] - p.range[0])) * mult;
    mag = Math.max(mag, p.near + p.step);
    const v = Math.round(mag / p.step) * p.step;
    out[p.key] = +(R() < 0.5 ? -v : v).toFixed(2);
  }
  return out;
}
