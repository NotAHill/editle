// Zoom and pan for the photo. The view is a window onto the image, so zooming never
// changes the edit or the score, only which part of the photo is on screen.
//   click or tap      zoom in on that spot, or back out
//   drag              pan while zoomed
//   pinch, or wheel   zoom in and out (wheel only while zoomed, or with a trackpad pinch)

export interface View {
  /** Left and top edge of the visible window, as a fraction of the image (0–1). */
  x: number;
  y: number;
  /** Magnification; 1 shows the whole photo. */
  zoom: number;
}

export const MAX_ZOOM = 4;
const TAP_ZOOM = 2.5;
const TAP_SLOP = 6;      // px a pointer can move and still count as a tap
const TAP_MS = 400;

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

export class Zoom {
  private view: View = { x: 0, y: 0, zoom: 1 };
  private pointers = new Map<number, { x: number; y: number }>();
  private start: { x: number; y: number; t: number; view: View; moved: boolean } | null = null;
  private pinch: { dist: number; zoom: number } | null = null;

  constructor(private el: HTMLElement, private onChange: (v: View) => void) {
    el.addEventListener('pointerdown', e => this.down(e));
    el.addEventListener('pointermove', e => this.move(e));
    el.addEventListener('pointerup', e => this.up(e, true));
    el.addEventListener('pointercancel', e => this.up(e, false));
    el.addEventListener('wheel', e => this.wheel(e), { passive: false });
  }

  get(): View { return { ...this.view }; }
  get zoomed(): boolean { return this.view.zoom > 1.001; }

  reset(): void { this.set({ x: 0, y: 0, zoom: 1 }); }

  /** Zooms in on the middle of the photo, or back out. For the button and the keyboard. */
  toggle(): void {
    if (this.zoomed) this.reset(); else this.zoomAt(0.5, 0.5, TAP_ZOOM);
  }

  /** Sets the magnification, keeping the image point under (fx, fy) of the frame where it is. */
  private zoomAt(fx: number, fy: number, zoom: number): void {
    const v = this.view, z = clamp(zoom, 1, MAX_ZOOM);
    const ix = v.x + fx / v.zoom, iy = v.y + fy / v.zoom;
    this.set({ x: ix - fx / z, y: iy - fy / z, zoom: z });
  }

  private set(v: View): void {
    const zoom = clamp(v.zoom, 1, MAX_ZOOM), span = 1 / zoom;
    this.view = { zoom, x: clamp(v.x, 0, 1 - span), y: clamp(v.y, 0, 1 - span) };
    this.el.classList.toggle('zoomed', this.zoomed);
    this.onChange(this.get());
  }

  /** Pointer position as a fraction of the frame. */
  private frac(p: { x: number; y: number }): { fx: number; fy: number; w: number; h: number } {
    const r = this.el.getBoundingClientRect();
    return { fx: clamp((p.x - r.left) / r.width, 0, 1), fy: clamp((p.y - r.top) / r.height, 0, 1), w: r.width, h: r.height };
  }

  private down(e: PointerEvent): void {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (this.pointers.size === 1) {
      this.start = { x: e.clientX, y: e.clientY, t: performance.now(), view: this.get(), moved: false };
      // Capture so a pan keeps going when the pointer leaves the photo.
      if (this.zoomed) { try { this.el.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ } }
    } else if (this.pointers.size === 2) {
      this.pinch = { dist: this.spread(), zoom: this.view.zoom };
      if (this.start) this.start.moved = true; // a pinch is never a tap
    }
  }

  private spread(): number {
    const [a, b] = [...this.pointers.values()];
    return Math.hypot(a.x - b.x, a.y - b.y) || 1;
  }

  private move(e: PointerEvent): void {
    if (!this.pointers.has(e.pointerId)) return;
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (this.pointers.size >= 2 && this.pinch) {
      const [a, b] = [...this.pointers.values()];
      const mid = this.frac({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
      this.zoomAt(mid.fx, mid.fy, this.pinch.zoom * (this.spread() / this.pinch.dist));
      return;
    }
    const s = this.start;
    if (!s) return;
    const dx = e.clientX - s.x, dy = e.clientY - s.y;
    if (Math.hypot(dx, dy) > TAP_SLOP) s.moved = true;
    if (!s.moved || !this.zoomed) return;
    const { w, h } = this.frac({ x: e.clientX, y: e.clientY });
    this.el.classList.add('panning');
    this.set({ zoom: s.view.zoom, x: s.view.x - dx / (w * s.view.zoom), y: s.view.y - dy / (h * s.view.zoom) });
  }

  private up(e: PointerEvent, completed: boolean): void {
    if (!this.pointers.delete(e.pointerId)) return;
    this.el.classList.remove('panning');
    if (this.pointers.size < 2) this.pinch = null;
    const s = this.start;
    if (this.pointers.size > 0) {
      // One finger left after a pinch: carry on as a pan from here.
      const [p] = [...this.pointers.values()];
      this.start = { x: p.x, y: p.y, t: 0, view: this.get(), moved: true };
      return;
    }
    this.start = null;
    if (!completed || !s || s.moved || performance.now() - s.t > TAP_MS) return;
    if (this.zoomed) { this.reset(); return; }
    const { fx, fy } = this.frac({ x: e.clientX, y: e.clientY });
    this.zoomAt(fx, fy, TAP_ZOOM);
  }

  private wheel(e: WheelEvent): void {
    // Leave plain scrolling to the page unless the photo is already zoomed.
    if (!e.ctrlKey && !this.zoomed) return;
    e.preventDefault();
    const { fx, fy } = this.frac({ x: e.clientX, y: e.clientY });
    this.zoomAt(fx, fy, this.view.zoom * Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.002)));
  }
}
