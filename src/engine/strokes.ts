import { getStroke, type StrokeOptions } from 'perfect-freehand';
import type { Brush, Symmetry } from '../store';

export interface Pt {
  x: number;
  y: number;
  /** ms, performance.now() */
  t: number;
  /** pressure 0..1 (real for Apple Pencil, 0.5 otherwise) */
  p: number;
  /** pinch ratio when captured (camera only), used to trim the release tail */
  ratio?: number;
}

export interface Stroke {
  brush: Brush;
  color: string;
  rainbow: boolean;
  size: number;
  symmetry: Symmetry;
  /** symmetry center in world coords */
  cx: number;
  cy: number;
  /** true when drawn with a real pressure device */
  pressure: boolean;
  points: Pt[];
}

function options(s: Stroke, last: boolean, sizeMul = 1): StrokeOptions {
  const base: StrokeOptions = {
    size: s.size * sizeMul,
    smoothing: 0.55,
    // input is already One-Euro filtered; keep streamline low so ink stays under the finger
    streamline: 0.2,
    simulatePressure: !s.pressure,
    last,
  };
  switch (s.brush) {
    case 'ink':
      return { ...base, thinning: 0.6, start: { taper: s.size * 2 }, end: { taper: s.size * 3 } };
    case 'neon':
      return { ...base, thinning: 0.15 };
    case 'marker':
    case 'eraser':
      return { ...base, thinning: 0, simulatePressure: false };
  }
}

function outlineToPath(outline: number[][]): Path2D {
  const path = new Path2D();
  const n = outline.length;
  if (n < 2) return path;
  path.moveTo(outline[0][0], outline[0][1]);
  for (let i = 0; i < n; i++) {
    const a = outline[i];
    const b = outline[(i + 1) % n];
    path.quadraticCurveTo(a[0], a[1], (a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
  }
  path.closePath();
  return path;
}

interface Paths {
  main: Path2D;
  core?: Path2D;
}

const cache = new WeakMap<Stroke, Paths>();

function buildPaths(s: Stroke, last: boolean): Paths {
  const input = s.points.map((p) => [p.x, p.y, p.p]);
  const main = outlineToPath(getStroke(input, options(s, last)));
  const core = s.brush === 'neon' ? outlineToPath(getStroke(input, options(s, last, 0.38))) : undefined;
  return { main, core };
}

/** Paths for a committed (immutable) stroke are cached; a live stroke is rebuilt each frame. */
function pathsFor(s: Stroke, live: boolean): Paths {
  if (live) return buildPaths(s, false);
  let p = cache.get(s);
  if (!p) cache.set(s, (p = buildPaths(s, true)));
  return p;
}

function bbox(points: Pt[]) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of points) {
    if (p.x < x0) x0 = p.x;
    if (p.y < y0) y0 = p.y;
    if (p.x > x1) x1 = p.x;
    if (p.y > y1) y1 = p.y;
  }
  return { x0, y0, x1, y1 };
}

function rainbowFill(ctx: CanvasRenderingContext2D, s: Stroke) {
  const b = bbox(s.points);
  const g = ctx.createLinearGradient(b.x0, b.y0, Math.max(b.x1, b.x0 + 1), Math.max(b.y1, b.y0 + 1));
  ['#ff6bcb', '#ffb15c', '#ffe15c', '#7cf7d4', '#5ab8ff', '#b388ff'].forEach((c, i, a) =>
    g.addColorStop(i / (a.length - 1), c),
  );
  return g;
}

/** Symmetry copies as 2D affine transforms around (cx, cy). */
export function symmetryTransforms(s: Stroke): DOMMatrix[] {
  const id = new DOMMatrix();
  if (!s.symmetry) return [id];
  const around = (m: DOMMatrix) =>
    new DOMMatrix().translate(s.cx, s.cy).multiply(m).translate(-s.cx, -s.cy);
  const mirror = new DOMMatrix().scale(-1, 1);
  if (s.symmetry === 2) return [id, around(mirror)];
  const out: DOMMatrix[] = [];
  for (let k = 0; k < s.symmetry; k++) {
    const rot = new DOMMatrix().rotate((360 * k) / s.symmetry);
    out.push(around(rot), around(rot.multiply(mirror)));
  }
  return out;
}

/**
 * Draw one stroke into ctx, whose transform already maps world → device px.
 * `pxScale` = device px per world unit (for shadow blur, which ignores transforms).
 */
export function drawStroke(ctx: CanvasRenderingContext2D, s: Stroke, pxScale: number, live = false) {
  if (!s.points.length) return;
  const paths = pathsFor(s, live);
  const fill = s.rainbow ? rainbowFill(ctx, s) : s.color;
  const base = ctx.getTransform();
  for (const m of symmetryTransforms(s)) {
    ctx.setTransform(base.multiply(m));
    ctx.save();
    switch (s.brush) {
      case 'eraser':
        ctx.globalCompositeOperation = 'destination-out';
        ctx.fillStyle = '#000';
        ctx.fill(paths.main);
        break;
      case 'neon':
        ctx.shadowColor = s.rainbow ? '#ff6bcb' : s.color;
        ctx.shadowBlur = s.size * 1.6 * pxScale;
        ctx.fillStyle = fill;
        ctx.fill(paths.main);
        ctx.shadowBlur = 0;
        ctx.globalAlpha = 0.75;
        ctx.fillStyle = '#fff';
        if (paths.core) ctx.fill(paths.core);
        break;
      case 'marker':
        ctx.globalAlpha = 0.85;
        ctx.fillStyle = fill;
        ctx.fill(paths.main);
        break;
      default:
        ctx.fillStyle = fill;
        ctx.fill(paths.main);
    }
    ctx.restore();
  }
  ctx.setTransform(base);
}

/** Linear undo/redo history over strokes. */
type Action = { type: 'add'; stroke: Stroke } | { type: 'clear'; prev: Stroke[] };

export class Doc {
  strokes: Stroke[] = [];
  private past: Action[] = [];
  private future: Action[] = [];

  get canUndo() {
    return this.past.length > 0;
  }
  get canRedo() {
    return this.future.length > 0;
  }

  add(stroke: Stroke) {
    this.do({ type: 'add', stroke });
  }

  clear() {
    if (this.strokes.length) this.do({ type: 'clear', prev: this.strokes });
  }

  private do(a: Action) {
    this.apply(a);
    this.past.push(a);
    this.future = [];
  }

  private apply(a: Action) {
    if (a.type === 'add') this.strokes = [...this.strokes, a.stroke];
    else this.strokes = [];
  }

  undo(): boolean {
    const a = this.past.pop();
    if (!a) return false;
    this.strokes = a.type === 'add' ? this.strokes.slice(0, -1) : a.prev;
    this.future.push(a);
    return true;
  }

  redo(): boolean {
    const a = this.future.pop();
    if (!a) return false;
    this.apply(a);
    this.past.push(a);
    return true;
  }
}

/**
 * Timelapse: strokes laid back to back on one clock with idle gaps squeezed,
 * returns strokes truncated to playback time `tMs`, plus total length.
 */
export function replayAt(strokes: Stroke[], tMs: number, maxGap = 250): { visible: Stroke[]; total: number } {
  const visible: Stroke[] = [];
  let clock = 0;
  for (const s of strokes) {
    const p0 = s.points[0];
    const dur = s.points[s.points.length - 1].t - p0.t;
    if (tMs >= clock) {
      const local = tMs - clock;
      if (local >= dur) visible.push(s);
      else {
        const pts = s.points.filter((p) => p.t - p0.t <= local);
        if (pts.length) visible.push({ ...s, points: pts });
      }
    }
    clock += dur + maxGap;
  }
  return { visible, total: clock };
}
