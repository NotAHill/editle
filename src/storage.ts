// Per-browser progress and stats. Storage can be missing or blocked, so every access is guarded.
import type { Params } from './params';
import { MAX_EDITS } from './params';

function read<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}
function write(key: string, value: unknown): void {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* storage unavailable */ }
}

export interface Progress {
  sl: Params;
  guesses: Params[];
  recorded?: boolean;
  /** The player saw direction hints while this puzzle was still open. Missing in saves from before hints became optional. */
  hinted?: boolean;
}

export const loadProgress = (no: number) => read<Progress>(`editle:daily:${no}`);
export const saveProgress = (no: number, p: Progress) => write(`editle:daily:${no}`, p);

export interface Stats {
  played: number;
  wins: number;
  streak: number;
  maxStreak: number;
  lastWinNo: number;
  /** dist[i] = puzzles solved in i + 1 edits */
  dist: number[];
}

const emptyStats = (): Stats => ({ played: 0, wins: 0, streak: 0, maxStreak: 0, lastWinNo: 0, dist: Array(MAX_EDITS).fill(0) });

export function loadStats(): Stats {
  const s = read<Stats>('editle:stats');
  return s ? { ...emptyStats(), ...s } : emptyStats();
}

export function recordResult(no: number, won: boolean, edits: number): Stats {
  const s = loadStats();
  s.played++;
  if (won) {
    s.wins++;
    s.dist[edits - 1] = (s.dist[edits - 1] || 0) + 1;
    s.streak = s.lastWinNo === no - 1 ? s.streak + 1 : 1;
    s.lastWinNo = no;
    s.maxStreak = Math.max(s.maxStreak, s.streak);
  } else {
    s.streak = 0;
  }
  write('editle:stats', s);
  return s;
}

/** Simple on/off settings, such as having seen the instructions or playing with hints. */
export const getFlag = (name: string): boolean => read<boolean>(`editle:flag:${name}`) === true;
export const setFlag = (name: string, on = true): void => write(`editle:flag:${name}`, on);
