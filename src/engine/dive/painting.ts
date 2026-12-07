import { PAINTINGS, credit, loadImage, mod, type Painting } from './art';
import type { DiveState, World } from './Dive';

/** size of the next painting relative to the one it hangs in */
export const K = 0.24;

/**
 * Dive into a painting: every masterpiece has the next one hanging at its
 * most interesting spot (Fuji, an eye, a church…). Zoom in and you fall
 * through frame after frame, forever.
 *
 * Painting n lives in its own units: height 1, width = its aspect, centered
 * at 0. Painting n+1 sits at focus(n) with height K. Over one level the view
 * shrinks geometrically from "n fills the screen" to "n+1 fills the screen",
 * zooming about the fixed point between the two, so the motion is a single
 * smooth zoom with no drift at the seams.
 */
/**
 * Where the camera looks at depth z: painting n, the view center (cx, cy) and
 * half-height hh, all in painting-n units.
 */
export function paintingView(z: number, aspect: (i: number) => number, anchor: (i: number) => [number, number], screenAspect: number) {
  // half-height at which painting i just covers the screen
  const cover = (i: number) => Math.min(0.5, aspect(i) / (2 * screenAspect));
  const n = Math.floor(z);
  const f = z - n;
  const hh0 = cover(n);
  const hh1 = K * cover(n + 1);
  const hh = hh0 ** (1 - f) * hh1 ** f;
  const [ax, ay] = anchor(n);
  const t = (hh - hh1) / (hh0 - hh1); // 1 at the start of the level, 0 at the end
  return { n, cx: ax * (1 - t), cy: ay * (1 - t), hh };
}

export class PaintingDive implements World {
  readonly canvas = document.createElement('canvas');
  private ctx = this.canvas.getContext('2d')!;
  private imgs: (HTMLImageElement | null)[] = PAINTINGS.map(() => null);
  private W = 1;
  private H = 1;
  private dpr = 1;

  constructor() {
    PAINTINGS.forEach((p, i) => loadImage(p.url).then((img) => (this.imgs[i] = img)));
  }

  private aspect(i: number) {
    const img = this.imgs[mod(i, PAINTINGS.length)];
    const p = PAINTINGS[mod(i, PAINTINGS.length)];
    return img ? (img.width * (1 - 2 * p.inset)) / (img.height * (1 - 2 * p.inset)) : 1.3;
  }

  /** where painting n+1 hangs inside painting n (painting-n units) */
  private anchor(n: number): [number, number] {
    const a = this.aspect(n);
    const [fx, fy] = PAINTINGS[mod(n, PAINTINGS.length)].focus;
    return [(fx - 0.5) * a, fy - 0.5];
  }

  render(s: DiveState) {
    const { ctx, W, H, dpr } = this;
    const { n, cx: vx, cy: vy, hh } = paintingView(s.z, (i) => this.aspect(i), (i) => this.anchor(i), W / H);
    // look around: up to a third of the view
    const cx = vx + s.look.x * hh * 0.35;
    const cy = vy + s.look.y * hh * 0.35;
    const px = H / 2 / hh; // screen px per painting-n unit

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#07050f';
    ctx.fillRect(0, 0, W, H);
    ctx.imageSmoothingQuality = 'high';

    // parent (only peeks in when looking around near the surface)
    const ap = this.anchor(n - 1);
    let ox = -ap[0] / K;
    let oy = -ap[1] / K;
    let sc = 1 / K;
    this.drawOne(n - 1, (ox - cx) * px + W / 2, (oy - cy) * px + H / 2, sc * px);

    ox = 0;
    oy = 0;
    sc = 1;
    for (let m = n; m < n + 6; m++) {
      const size = sc * px;
      if (size < 3) break;
      this.drawOne(m, (ox - cx) * px + W / 2, (oy - cy) * px + H / 2, size);
      const [ax, ay] = this.anchor(m);
      ox += sc * ax;
      oy += sc * ay;
      sc *= K;
    }
    // vignette
    const g = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.35, W / 2, H / 2, Math.hypot(W, H) * 0.6);
    g.addColorStop(0, 'rgba(7,5,15,0)');
    g.addColorStop(1, 'rgba(7,5,15,0.55)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
  }

  /** painting i centered at (x, y) screen px, `h` px tall */
  private drawOne(i: number, x: number, y: number, h: number) {
    const ctx = this.ctx;
    const w = h * this.aspect(i);
    if (x + w / 2 < 0 || x - w / 2 > this.W || y + h / 2 < 0 || y - h / 2 > this.H) return;
    const img = this.imgs[mod(i, PAINTINGS.length)];
    const p: Painting = PAINTINGS[mod(i, PAINTINGS.length)];
    // dark mat + neon frame, so each painting reads as hanging inside the last
    // (drawn on every level, so nothing pops at the seams)
    const m = h * 0.045;
    ctx.save();
    ctx.shadowColor = 'rgba(124,247,212,0.8)';
    ctx.shadowBlur = Math.min(h * 0.08, 40);
    ctx.fillStyle = '#0b0918';
    ctx.fillRect(x - w / 2 - m, y - h / 2 - m, w + 2 * m, h + 2 * m);
    ctx.restore();
    ctx.strokeStyle = 'rgba(124,247,212,0.9)';
    ctx.lineWidth = Math.max(1, h * 0.008);
    ctx.strokeRect(x - w / 2 - m, y - h / 2 - m, w + 2 * m, h + 2 * m);
    if (!img) return;
    const sx = img.width * p.inset;
    const sy = img.height * p.inset;
    ctx.drawImage(img, sx, sy, img.width - 2 * sx, img.height - 2 * sy, x - w / 2, y - h / 2, w, h);
  }

  resize(w: number, h: number, dpr: number) {
    this.W = w;
    this.H = h;
    this.dpr = dpr;
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
  }

  caption(s: DiveState) {
    // name the painting that fills most of the screen
    return credit(PAINTINGS[mod(Math.floor(s.z + 0.35), PAINTINGS.length)]);
  }

  dispose() {}
}
