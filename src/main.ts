import './styles.css';
import { PARAMS, MAX_EDITS, WIN_MATCH, type Params, type Tile, zeros, eff, judge, isWin, fmt, randomScramble } from './params';
import { Renderer } from './renderer';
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
}

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const view = $<HTMLCanvasElement>('view');
let renderer: Renderer;
let S: State | null = null;
let schedule: Schedule | null = null;
let pool: Photo[] = [];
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

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';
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
  $<HTMLImageElement>('refImg').src = photo.src;
  S = { mode, no, photo, sample: sampleImage(img, w, h), scr, sl: zeros(), guesses: [], done: false, won: false, fresh: false };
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
}
function saveDaily(recorded?: boolean): void {
  if (!S || S.mode !== 'daily') return;
  const prev = loadProgress(S.no);
  saveProgress(S.no, { sl: S.sl, guesses: S.guesses.map(g => g.sl), recorded: recorded ?? prev?.recorded });
}

/* ---------- sliders ---------- */
function buildSliders(): void {
  $('sliders').innerHTML = PARAMS.map(p => `
    <div class="srow">
      <label for="s-${p.key}">${p.label}</label>
      <output id="o-${p.key}" for="s-${p.key}">0</output>
      <div class="track"><input class="dev" type="range" id="s-${p.key}" min="${p.min}" max="${p.max}" step="${p.step}" value="0" style="--grad:${p.grad}"></div>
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

function renderBoard(): void {
  if (!S) return;
  let html = `<div class="brow">${PARAMS.map(p => `<span class="bhead">${p.short}</span>`).join('')}<span class="bhead" style="text-align:right">Match</span></div>`;
  for (let r = 0; r < MAX_EDITS; r++) {
    const g = S.guesses[r];
    const pop = g && S.fresh && r === S.guesses.length - 1;
    html += `<div class="brow">${PARAMS.map((p, i) => g
      ? `<span class="tile ${g.tiles[i].state}${pop ? ' pop' : ''}" style="animation-delay:${i * 90}ms" title="${p.label}: ${g.tiles[i].hint}" aria-label="${p.label}: ${g.tiles[i].hint}">${g.tiles[i].arrow}</span>`
      : '<span class="tile" aria-hidden="true"></span>').join('')}<span class="bscore">${g ? g.score + '%' : ''}</span></div>`;
  }
  $('board').innerHTML = html;
  S.fresh = false;
}

function renderChips(): void {
  if (!S) return;
  const last = S.guesses[S.guesses.length - 1];
  PARAMS.forEach((p, i) => {
    const c = $('c-' + p.key);
    if (!last || S!.done) { c.hidden = true; return; }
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
  el.append('Photo: ', link(p.title, p.sourceUrl), ` by ${p.author} · `, link(p.license, p.licenseUrl), ' · via Wikimedia Commons');
}

function renderAll(): void {
  if (!S) return;
  const daily = S.mode === 'daily';
  $('modeDaily').setAttribute('aria-pressed', String(daily));
  $('modePractice').setAttribute('aria-pressed', String(!daily));
  $('meta').textContent = daily
    ? `Daily #${S.no} · ${new Date().toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })}`
    : 'Practice · unlimited';
  $('count').textContent = S.done ? (S.won ? `Solved in ${S.guesses.length}` : 'Out of edits') : `Edit ${S.guesses.length + 1} of ${MAX_EDITS} · ${WIN_MATCH}% solves it`;
  $<HTMLButtonElement>('submitBtn').disabled = S.done;
  $<HTMLButtonElement>('resetBtn').disabled = S.done;
  $('holdBtn').hidden = S.done;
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
    <textarea class="share" id="shareText" rows="${S.guesses.length + 1}" readonly aria-label="Your result to share"></textarea>
    <div class="actions">
      <button type="button" class="btn primary" id="copyBtn">Copy result</button>
      <button type="button" class="btn" id="nextBtn">${S.mode === 'practice' ? 'New photo' : 'Practice'}</button>
    </div>`;
  $<HTMLTextAreaElement>('shareText').value = shareText();
  $('copyBtn').onclick = copyShare;
  $('nextBtn').onclick = () => (S!.mode === 'practice' ? startPractice() : Promise.resolve(setMode('practice'))).catch(showError);
}

function shareText(): string {
  if (!S) return '';
  const last = S.guesses[S.guesses.length - 1];
  const head = S.mode === 'daily' ? `edit.le #${S.no}` : 'edit.le practice';
  const em = { hit: '🟩', near: '🟨', far: '⬜' } as const;
  return `${head}  ${S.won ? S.guesses.length : 'X'}/${MAX_EDITS} · ${last.score}% match\n`
    + S.guesses.map(g => g.tiles.map(t => em[t.state]).join('')).join('\n');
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
  $('compare').addEventListener('input', schedule_draw);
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

  // Drag across the photo to move the comparison divider after the round.
  const moveSplit = (e: PointerEvent) => {
    const r = view.getBoundingClientRect();
    $<HTMLInputElement>('compare').value = String(Math.round(Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * 100));
    schedule_draw();
  };
  view.addEventListener('pointerdown', e => { if (S?.done) { view.setPointerCapture(e.pointerId); moveSplit(e); } });
  view.addEventListener('pointermove', e => { if (S?.done && e.buttons & 1) moveSplit(e); });

  // Instructions start open on a first visit and stay collapsed once the player has seen them.
  const howto = $<HTMLDetailsElement>('howto');
  $('goalPct').textContent = String(WIN_MATCH);
  howto.open = !getFlag('seenHowto');
  howto.addEventListener('toggle', () => { if (!howto.open) setFlag('seenHowto'); });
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
Object.assign(window, { __editle: { state: () => S } });
