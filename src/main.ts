import '@fontsource/barlow/latin-400.css';
import '@fontsource/barlow/latin-500.css';
import '@fontsource/barlow/latin-600.css';
import '@fontsource/barlow-condensed/latin-600.css';
import '@fontsource/barlow-condensed/latin-700.css';
import '@fontsource/ibm-plex-mono/latin-400.css';
import '@fontsource/ibm-plex-mono/latin-500.css';
import './styles.css';
import { PARAMS, MAX_EDITS, WIN_MATCH, type Key, type Params, type Tile, zeros, eff, judge, isWin, fmt, randomScramble } from './params';
import { Renderer } from './renderer';
import { Zoom } from './zoom';
import { matchScore, sampleImage } from './pipeline';
import { loadProgress, saveProgress, loadStats, recordResult, getFlag, setFlag } from './storage';

/* ---------- data ---------- */
interface Photo {
  id: string;
  src: string;
  title: string;
  author: string;
  license: string;
  licenseUrl?: string;
  sourceUrl?: string;
  /** Camera, lens and settings from the file's EXIF. Any field can be missing. */
  /** A larger version for zooming, served by Wikimedia Commons. */
  hires?: string;
  exif?: { camera?: string; lens?: string; focal?: string; aperture?: string; shutter?: string; iso?: string };
}
interface Puzzle { no: number; date: string; photo: Photo; scramble: Params }
interface Schedule { launch: string; puzzles: Puzzle[] }
interface Guess { sl: Params; tiles: Tile[]; score: number }
type Mode = 'daily' | 'practice';

interface State {
  mode: Mode;
  no: number;
  photo: Photo;
  sample: ImageData;
  scr: Params;
  sl: Params;
  guesses: Guess[];
  done: boolean;
  won: boolean;
  fresh: boolean;
  /** Direction hints were on screen while the puzzle was still open. Shared results then carry a 💡. */
  hinted: boolean;
}

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const view = $<HTMLCanvasElement>('view');
let renderer: Renderer;
let zoom: Zoom;
/** Whether the larger version of the current photo has been fetched for zooming. */
let detail: 'none' | 'loading' | 'ready' = 'none';
let S: State | null = null;
let schedule: Schedule | null = null;
let pool: Photo[] = [];
/** Hints are off unless the player turns them on. The choice is remembered. */
let hintsOn = getFlag('hints');
let showRef = false;
let holding = false;
let raf = 0;
let loadToken = 0;

async function getJSON<T>(url: string): Promise<T> {
  const r = await fetch(url, { cache: 'no-cache' });
  if (!r.ok) throw new Error(`${url} returned ${r.status}`);
  return r.json() as Promise<T>;
}

function localDate(iso: string): Date {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d);
}
function todayNo(launch: string): number {
  const t = new Date();
  t.setHours(0, 0, 0, 0);
  return Math.max(1, Math.round((t.getTime() - localDate(launch).getTime()) / 864e5) + 1);
}

function loadImage(src: string, crossOrigin = false): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';
    if (crossOrigin) img.crossOrigin = 'anonymous'; // needed to use another site's image as a texture
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Could not load ${src}`));
    img.src = src;
  });
}

/* ---------- starting a puzzle ---------- */
async function begin(mode: Mode, no: number, photo: Photo, scr: Params): Promise<void> {
  const token = ++loadToken;
  $('loading').hidden = false;
  $('loading').textContent = 'Loading photo…';
  const img = await loadImage(photo.src);
  if (token !== loadToken) return; // a newer puzzle was requested meanwhile
  const w = img.naturalWidth, h = img.naturalHeight;
  renderer.setImage(img, w, h);
  zoom.reset();
  detail = 'none';
  $<HTMLImageElement>('refImg').src = photo.src;
  S = { mode, no, photo, sample: sampleImage(img, w, h), scr, sl: zeros(), guesses: [], done: false, won: false, fresh: false, hinted: false };
  if (mode === 'daily') restoreDaily();
  $('loading').hidden = true;
  renderAll();
}

async function startDaily(): Promise<void> {
  if (!schedule) schedule = await getJSON<Schedule>('/puzzles/schedule.json');
  if (!schedule.puzzles.length) throw new Error('The schedule has no puzzles. Run npm run schedule.');
  const no = todayNo(schedule.launch);
  const pz = schedule.puzzles[(no - 1) % schedule.puzzles.length];
  await begin('daily', no, pz.photo, pz.scramble);
}

async function startPractice(photo?: Photo): Promise<void> {
  if (!photo) {
    if (!pool.length) pool = await getJSON<Photo[]>('/puzzles/pool.json');
    const choices = pool.filter(p => p.id !== S?.photo.id);
    photo = choices[Math.floor(Math.random() * choices.length)] ?? pool[0];
  }
  await begin('practice', 0, photo, randomScramble(Math.random));
}

function setMode(m: Mode): void {
  if (S?.mode === m) return;
  (m === 'daily' ? startDaily() : startPractice()).catch(showError);
}

/* ---------- daily persistence ---------- */
function restoreDaily(): void {
  if (!S) return;
  const p = loadProgress(S.no);
  if (!p) return;
  for (const sl of p.guesses) {
    const tiles = judge(S.scr, sl);
    const score = matchScore(S.sample, eff(S.scr, sl));
    S.guesses.push({ sl, tiles, score });
    S.won = isWin(tiles, score);
    S.done = S.won || S.guesses.length >= MAX_EDITS;
  }
  if (p.sl) S.sl = { ...zeros(), ...p.sl };
  // Saves from before hints became optional: hints were always shown after each edit that left the puzzle open.
  S.hinted = p.hinted ?? p.guesses.length > (S.done ? 1 : 0);
}
function saveDaily(recorded?: boolean): void {
  if (!S || S.mode !== 'daily') return;
  const prev = loadProgress(S.no);
  saveProgress(S.no, { sl: S.sl, guesses: S.guesses.map(g => g.sl), recorded: recorded ?? prev?.recorded, hinted: S.hinted });
}

/* ---------- sliders ---------- */
function buildSliders(): void {
  $('sliders').innerHTML = PARAMS.map(p => `
    <div class="srow">
      <label for="s-${p.key}">${p.label}</label>
      <output id="o-${p.key}" for="s-${p.key}">0</output>
      <div class="track"><input class="dev" type="range" id="s-${p.key}" min="${p.min}" max="${p.max}" step="${p.step}" value="0" style="--grad:${p.grad}"></div>
      <div class="scale" aria-hidden="true"><span>−${Math.abs(p.min)}</span><span>0</span><span>+${p.max}</span></div>
      <span class="chip" id="c-${p.key}" hidden></span>
    </div>`).join('');
  for (const p of PARAMS) {
    const el = $<HTMLInputElement>('s-' + p.key);
    el.addEventListener('input', () => {
      if (!S) return;
      S.sl[p.key] = +el.value;
      $('o-' + p.key).textContent = fmt(p, S.sl[p.key]);
      schedule_draw();
      saveDaily();
    });
    el.addEventListener('dblclick', () => { el.value = '0'; el.dispatchEvent(new Event('input')); });
  }
}
function syncSliders(): void {
  if (!S) return;
  for (const p of PARAMS) {
    const el = $<HTMLInputElement>('s-' + p.key);
    el.value = String(S.sl[p.key]);
    el.disabled = S.done;
    $('o-' + p.key).textContent = fmt(p, S.sl[p.key]);
  }
}

/* ---------- drawing ---------- */
function schedule_draw(): void { if (!raf) raf = requestAnimationFrame(draw); }
function draw(): void {
  raf = 0;
  if (!S) return;
  if (S.done) {
    const split = +$<HTMLInputElement>('compare').value / 100;
    const last = S.guesses[S.guesses.length - 1];
    renderer.draw(eff(S.scr, last.sl), split);
    positionDivider(split);
  } else {
    renderer.draw(holding ? S.scr : eff(S.scr, S.sl));
  }
}
function positionDivider(split: number): void {
  const d = $('divider');
  d.style.setProperty('--split', String(split));
}

/* ---------- rendering the UI ---------- */
const cap = (s: string) => s[0].toUpperCase() + s.slice(1);

const CLOSENESS = { hit: 'spot on', near: 'close', far: 'far off' } as const;

/** A slider value as shown on a tile: signed, no unit. */
const tileValue = (p: (typeof PARAMS)[number], v: number): string => fmt(p, v).replace(/ [A-Za-z]+$/, '');

function renderBoard(): void {
  if (!S) return;
  let html = `<div class="brow">${PARAMS.map(p => `<span class="bhead">${p.short}</span>`).join('')}<span class="bhead" style="text-align:right">Match</span></div>`;
  for (let r = 0; r < MAX_EDITS; r++) {
    const g = S.guesses[r];
    if (!g) {
      html += `<div class="brow">${PARAMS.map(() => '<span class="tile" aria-hidden="true"></span>').join('')}<span class="bscore"></span></div>`;
      continue;
    }
    const pop = S.fresh && r === S.guesses.length - 1;
    const tiles = PARAMS.map((p, i) => {
      const t = g.tiles[i];
      if (!hintsShown()) {
        // Hints off: the colour says how close the slider is, but not which way to move it.
        const plain = `${p.label} ${fmt(p, g.sl[p.key])}: ${CLOSENESS[t.state]}`;
        return `<span class="tile ${t.state} plain${pop ? ' pop' : ''}" style="animation-delay:${i * 90}ms" title="${plain}" aria-label="${plain}"><small>${tileValue(p, g.sl[p.key])}</small></span>`;
      }
      const label = `${p.label} ${fmt(p, g.sl[p.key])}: ${t.hint}`;
      return `<span class="tile ${t.state}${pop ? ' pop' : ''}" style="animation-delay:${i * 90}ms" title="${label}" aria-label="${label}"><b>${t.arrow}</b><small>${tileValue(p, g.sl[p.key])}</small></span>`;
    }).join('');
    const score = `<span class="bscore">${g.score}%</span>`;
    // While playing, a past edit can be loaded back into the sliders.
    html += S.done
      ? `<div class="brow">${tiles}${score}</div>`
      : `<button type="button" class="brow pick" data-row="${r}" title="Load edit ${r + 1} back into the sliders">${tiles}${score}</button>`;
  }
  $('board').innerHTML = html;
  S.fresh = false;
}

/** Put an earlier edit's slider values back, so the photo shows how that edit looked. */
function loadEdit(row: number): void {
  if (!S || S.done) return;
  const g = S.guesses[row];
  if (!g) return;
  S.sl = { ...g.sl };
  syncSliders();
  schedule_draw();
  saveDaily();
  toast(`Edit ${row + 1} loaded into the sliders`);
}

function renderChips(): void {
  if (!S) return;
  const last = S.guesses[S.guesses.length - 1];
  PARAMS.forEach((p, i) => {
    const c = $('c-' + p.key);
    if (!last || S!.done || !hintsOn) { c.hidden = true; return; }
    const t = last.tiles[i];
    c.hidden = false;
    c.className = 'chip ' + t.state;
    c.textContent = t.state === 'hit' ? 'Spot on' : `${cap(t.hint)}  ${t.arrow}`;
  });
}

function renderCredit(): void {
  const el = $('credit');
  el.textContent = '';
  if (!S) return;
  const p = S.photo;
  if (!p.sourceUrl) { el.textContent = p.title; return; }
  const link = (text: string, href?: string) => {
    if (!href) return document.createTextNode(text);
    const a = document.createElement('a');
    a.href = href; a.textContent = text; a.target = '_blank'; a.rel = 'noopener';
    return a;
  };
  // The source page shows the original, so today's photo only links to it once the puzzle is over.
  const reveal = S.done || S.mode === 'practice';
  el.append('Photo: ', link(p.title, reveal ? p.sourceUrl : undefined), ` by ${p.author} · `, link(p.license, p.licenseUrl), ' · via Wikimedia Commons');
  const x = p.exif;
  if (!x) return;
  const parts = [x.camera, x.lens, x.focal, x.aperture, x.shutter, x.iso].filter(Boolean);
  if (!parts.length) return;
  const gear = document.createElement('span');
  gear.className = 'gear';
  gear.textContent = (x.camera ? 'Shot on ' : '') + parts.join(' · ');
  el.append(gear);
}

/** Whether the tiles show which way each slider is off. Once the round is over they always do. */
const hintsShown = (): boolean => !!S && (S.done || hintsOn);

function renderAll(): void {
  if (!S) return;
  const daily = S.mode === 'daily';
  // Direction hints on screen with the puzzle still open: this result counts as played with hints from here on.
  if (hintsOn && !S.done && S.guesses.length > 0 && !S.hinted) { S.hinted = true; saveDaily(); }
  const hb = $('hintsBtn');
  hb.setAttribute('aria-checked', String(hintsOn));
  $('hintsNote').textContent = hintsOn
    ? 'Arrows and notes say which way to move each slider. Your result gets a 💡.'
    : 'Tiles show how close each slider is, not which way to move it.';
  $('arrowHint').hidden = !hintsShown();
  $('modeDaily').setAttribute('aria-pressed', String(daily));
  $('modePractice').setAttribute('aria-pressed', String(!daily));
  // The header reads like the edge of a film strip: frame number, then the date.
  $('meta').innerHTML = daily
    ? `<b class="frame">${S.no}</b><span>${new Date().toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })}</span>`
    : '<b class="frame">∞</b><span>Practice roll</span>';
  $('count').textContent = S.done ? (S.won ? `Solved in ${S.guesses.length}${S.hinted ? ' with hints' : ''}` : 'Out of edits') : `Edit ${S.guesses.length + 1} of ${MAX_EDITS} · ${WIN_MATCH}% solves it`;
  $<HTMLButtonElement>('submitBtn').disabled = S.done;
  $<HTMLButtonElement>('resetBtn').disabled = S.done;
  $('holdBtn').hidden = S.done;
  $('loadHint').hidden = S.done || S.guesses.length === 0;
  for (const id of ['compareWrap', 'labL', 'labR', 'divider']) $(id).hidden = !S.done;
  $('tools').hidden = daily;
  $('ref').hidden = !(S.mode === 'practice' && showRef && !S.done);
  $<HTMLInputElement>('showRef').checked = showRef;
  syncSliders();
  renderBoard();
  renderChips();
  renderCredit();
  renderResult();
  schedule_draw();
}

function renderResult(): void {
  const el = $('result');
  if (!S || !S.done) { el.hidden = true; return; }
  const last = S.guesses[S.guesses.length - 1];
  const rows = PARAMS.map(p => `<li><span class="k">${p.label}</span><span class="v">you ${fmt(p, last.sl[p.key])}</span><span class="v">fix ${fmt(p, -S!.scr[p.key])}</span></li>`).join('');
  const st = loadStats();
  const stats = S.mode === 'daily' ? `
    <div class="stats">
      <div><b>${st.played}</b><span>Played</span></div>
      <div><b>${st.played ? Math.round((st.wins / st.played) * 100) : 0}%</b><span>Solved</span></div>
      <div><b>${st.streak}</b><span>Streak</span></div>
      <div><b>${st.maxStreak}</b><span>Best</span></div>
    </div>` : '';
  const heading = S.won ? (S.guesses.length === 1 ? 'First try. Sharp eye.' : `Developed in ${S.guesses.length}.`) : 'Out of edits.';
  el.hidden = false;
  el.innerHTML = `
    <h3>${heading}</h3>
    <div class="bigscore"><b>${last.score}%</b> match to the original</div>
    <ul class="breakdown">${rows}</ul>
    ${stats}
    <textarea class="share" id="shareText" rows="${PARAMS.length + 3}" readonly aria-label="Your result to share"></textarea>
    <div class="actions">
      <button type="button" class="btn primary" id="copyBtn">Copy result</button>
      <button type="button" class="btn" id="nextBtn">${S.mode === 'practice' ? 'New photo' : 'Practice'}</button>
    </div>`;
  const ta = $<HTMLTextAreaElement>('shareText');
  ta.value = shareText();
  ta.style.height = `${ta.scrollHeight + 2}px`; // emoji rows are taller than text rows
  $('copyBtn').onclick = copyShare;
  $('nextBtn').onclick = () => (S!.mode === 'practice' ? startPractice() : Promise.resolve(setMode('practice'))).catch(showError);
}

/** Where shared results point people. */
const SITE_URL = 'https://edit-le.vercel.app';

// The shared result reads like a contact sheet: a histogram of the match score per edit,
// then one row per slider with a dot per edit. It never shows which way a slider was off.
// A 💡 after the score means the player had hints on while playing.
const SHARE_BARS = '▁▂▃▄▅▆▇█';
const SHARE_ICON: Record<Key, string> = { exposure: '☀️', contrast: '🌗', temp: '🌡️', sat: '🎨' };
const SHARE_DOT = { hit: '🟢', near: '🟡', far: '⚪' } as const;

/** A full bar means the edit reached the win line. */
function shareBar(score: number): string {
  if (score >= WIN_MATCH) return SHARE_BARS[7];
  return SHARE_BARS[Math.max(0, Math.min(6, Math.floor((score / WIN_MATCH) * 7)))];
}

function shareText(): string {
  if (!S) return '';
  const guesses = S.guesses;
  const last = guesses[guesses.length - 1];
  const head = S.mode === 'daily' ? `edit.le #${S.no}` : 'edit.le practice';
  const rows = PARAMS.map((p, i) => `${SHARE_ICON[p.key]} ${guesses.map(g => SHARE_DOT[g.tiles[i].state]).join('')}`);
  return [
    `📷 ${head} · ${S.won ? guesses.length : 'X'}/${MAX_EDITS}${S.hinted ? ' 💡' : ''}`,
    `${guesses.map(g => shareBar(g.score)).join('')} ${last.score}% match`,
    ...rows,
    SITE_URL,
  ].join('\n');
}

function copyShare(): void {
  const text = shareText();
  const fallback = () => {
    const ta = $<HTMLTextAreaElement>('shareText');
    ta.focus(); ta.select();
    toast('Selected. Press Copy to copy it.');
  };
  try { navigator.clipboard.writeText(text).then(() => toast('Result copied'), fallback); } catch { fallback(); }
}

let toastTimer = 0;
function toast(msg: string): void {
  const t = $('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (t.hidden = true), 1800);
}

function showError(err: unknown): void {
  console.error(err);
  $('loading').hidden = false;
  $('loading').innerHTML = '';
  const p = document.createElement('p');
  p.className = 'error';
  p.textContent = err instanceof Error ? err.message : String(err);
  $('loading').append(p);
}

/* ---------- submitting ---------- */
function submit(): void {
  if (!S || S.done) return;
  const sl = { ...S.sl };
  const tiles = judge(S.scr, sl);
  const score = matchScore(S.sample, eff(S.scr, sl));
  S.guesses.push({ sl, tiles, score });
  S.fresh = true;
  S.won = isWin(tiles, score);
  S.done = S.won || S.guesses.length >= MAX_EDITS;
  closeHowto();
  if (S.done) {
    $<HTMLInputElement>('compare').value = '50';
    toast(S.won ? `Solved with a ${score}% match` : `Out of edits. Final match ${score}%.`);
    if (S.mode === 'daily' && !loadProgress(S.no)?.recorded) {
      recordResult(S.no, S.won, S.guesses.length);
      saveDaily(true);
    } else saveDaily();
  } else {
    saveDaily();
    const left = MAX_EDITS - S.guesses.length;
    toast(`${score}% match. You need ${WIN_MATCH}%. ${left} ${left === 1 ? 'edit' : 'edits'} left.`);
  }
  renderAll();
}

/* ---------- your own photo ---------- */
function useUpload(file: File): void {
  const url = URL.createObjectURL(file);
  loadImage(url).then(img => {
    let w = img.naturalWidth, h = img.naturalHeight;
    const scale = Math.min(1, 1600 / Math.max(w, h));
    w = Math.round(w * scale); h = Math.round(h * scale);
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    c.getContext('2d')!.drawImage(img, 0, 0, w, h);
    URL.revokeObjectURL(url);
    const title = file.name.replace(/\.[^.]+$/, '').slice(0, 40) || 'Your photo';
    return startPractice({ id: 'upload-' + Date.now(), src: c.toDataURL('image/jpeg', 0.92), title, author: 'you', license: '' });
  }).then(() => toast('Your photo is scrambled. Fix it.'), () => {
    URL.revokeObjectURL(url);
    toast('That file could not be opened as an image. Try a JPEG or PNG.');
  });
}

/* ---------- wiring ---------- */
function wire(): void {
  buildSliders();
  $('submitBtn').onclick = submit;
  $('resetBtn').onclick = () => { if (!S) return; S.sl = zeros(); syncSliders(); schedule_draw(); saveDaily(); };
  $('modeDaily').onclick = () => setMode('daily');
  $('modePractice').onclick = () => setMode('practice');
  $('newBtn').onclick = () => startPractice().catch(showError);
  $<HTMLInputElement>('showRef').onchange = e => { showRef = (e.target as HTMLInputElement).checked; renderAll(); };
  $('hintsBtn').onclick = () => {
    hintsOn = !hintsOn;
    setFlag('hints', hintsOn);
    const marks = hintsOn && !!S && !S.done && S.guesses.length > 0 && !S.hinted;
    renderAll();
    toast(hintsOn ? (marks ? 'Hints on. This result now carries a 💡.' : 'Hints on') : 'Hints off');
  };
  $('compare').addEventListener('input', schedule_draw);
  $('board').addEventListener('click', ev => {
    const row = (ev.target as HTMLElement).closest<HTMLElement>('[data-row]');
    if (row) loadEdit(Number(row.dataset.row));
  });
  $<HTMLInputElement>('upload').addEventListener('change', e => {
    const input = e.target as HTMLInputElement;
    const f = input.files?.[0];
    if (f) useUpload(f);
    input.value = '';
  });

  const hold = (on: boolean) => { if (S && !S.done) { holding = on; schedule_draw(); } };
  const hb = $('holdBtn');
  hb.addEventListener('pointerdown', e => { e.preventDefault(); hold(true); });
  for (const t of ['pointerup', 'pointerleave', 'pointercancel']) hb.addEventListener(t, () => hold(false));
  hb.addEventListener('keydown', e => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); hold(true); } });
  hb.addEventListener('keyup', () => hold(false));

  // Click or tap the photo to zoom in on that spot; drag to pan; the button does the same for keyboards.
  const zoomBtn = $('zoomBtn');
  zoom = new Zoom(view, v => {
    renderer.setView(v.x, v.y, v.zoom);
    if (v.zoom > 1) loadDetail();
    zoomBtn.textContent = zoom.zoomed ? `Zoom out (${v.zoom.toFixed(1)}×)` : 'Zoom in';
    zoomBtn.setAttribute('aria-pressed', String(zoom.zoomed));
    schedule_draw();
  });
  zoomBtn.addEventListener('click', () => zoom.toggle());

  // After the round, drag across the photo to move the comparison divider (while zoomed, drag pans instead).
  const moveSplit = (e: PointerEvent) => {
    const r = view.getBoundingClientRect();
    $<HTMLInputElement>('compare').value = String(Math.round(Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * 100));
    schedule_draw();
  };
  view.addEventListener('pointerdown', e => { if (S?.done && !zoom.zoomed) view.setPointerCapture(e.pointerId); });
  view.addEventListener('pointermove', e => { if (S?.done && !zoom.zoomed && e.buttons & 1) moveSplit(e); });

  // Instructions start open on a first visit and stay collapsed once the player has seen them.
  const howto = $<HTMLDetailsElement>('howto');
  $('goalPct').textContent = String(WIN_MATCH);
  howto.open = !getFlag('seenHowto');
  howto.addEventListener('toggle', () => { if (!howto.open) setFlag('seenHowto'); });
}

/**
 * Swaps in the larger version of the photo the first time the player zooms. The match score
 * keeps using the standard version, so this only changes how sharp the zoom looks.
 */
function loadDetail(): void {
  const url = S?.photo.hires;
  if (!url || detail !== 'none') return;
  detail = 'loading';
  const token = loadToken;
  loadImage(url, true).then(img => {
    if (token !== loadToken) return; // the player has moved on to another photo
    if (Math.max(img.naturalWidth, img.naturalHeight) > renderer.maxTextureSize) return;
    renderer.setImage(img, img.naturalWidth, img.naturalHeight);
    detail = 'ready';
    draw(); // straight away: resizing the canvas cleared it
  }).catch(() => { /* no larger version reachable: the standard one stays */ });
}

function closeHowto(): void {
  $<HTMLDetailsElement>('howto').open = false;
  setFlag('seenHowto');
}

try {
  renderer = new Renderer(view);
  wire();
  startDaily().catch(showError);
} catch (err) {
  showError(err);
}

// Handy in the browser console while tuning.
Object.assign(window, { __editle: { state: () => S, view: () => zoom.get(), detail: () => detail, hints: () => hintsOn } });
