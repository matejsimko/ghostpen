export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

const dist3 = (a: Vec3, b: Vec3) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

/**
 * Thumb-tip ↔ index-tip distance divided by palm size (wrist → index knuckle).
 * Computed on MediaPipe *world* landmarks (metric 3D), so it does not change
 * with distance from the camera or with hand rotation the way 2D pixels do.
 * Roughly: ~0.1–0.2 touching, 0.6+ relaxed open hand.
 */
export function pinchRatio(world: Vec3[]): number {
  return dist3(world[4], world[8]) / Math.max(dist3(world[0], world[5]), 1e-6);
}

export type Grip = 2 | 3;

/** Fingertips that form the pen grip: thumb + index, or the tripod thumb + index + middle. */
export const gripTips = (grip: Grip) => (grip === 3 ? [4, 8, 12] : [4, 8]);

/**
 * How "closed" the pen grip is: the widest gap between any two gripping
 * fingertips, divided by palm size. With the tripod grip all three tips must
 * come together, so a casual two-finger pinch no longer draws.
 */
export function gripRatio(world: Vec3[], grip: Grip): number {
  const tips = gripTips(grip);
  let widest = 0;
  for (let i = 0; i < tips.length; i++)
    for (let j = i + 1; j < tips.length; j++) widest = Math.max(widest, dist3(world[tips[i]], world[tips[j]]));
  return widest / Math.max(dist3(world[0], world[5]), 1e-6);
}

/** [MCP, PIP, DIP, TIP] for index, middle, ring, pinky */
const FINGERS = [
  [5, 6, 7, 8],
  [9, 10, 11, 12],
  [13, 14, 15, 16],
  [17, 18, 19, 20],
];

/**
 * Count of straight (extended) fingers, thumb excluded. Purely geometric on
 * world landmarks: a finger is straight when its three bones point the same
 * way. Robust to hand rotation and motion blur, unlike a learned "Open_Palm" label.
 */
export function extendedFingers(world: Vec3[]): number {
  let n = 0;
  for (const f of FINGERS) {
    const a = world[f[0]], b = world[f[1]], c = world[f[2]], d = world[f[3]];
    const u = { x: b.x - a.x, y: b.y - a.y, z: b.z - a.z };
    const v = { x: d.x - b.x, y: d.y - b.y, z: d.z - b.z };
    const w = { x: c.x - b.x, y: c.y - b.y, z: c.z - b.z };
    const cos = (p: Vec3, q: Vec3) => (p.x * q.x + p.y * q.y + p.z * q.z) / (Math.hypot(p.x, p.y, p.z) * Math.hypot(q.x, q.y, q.z) || 1);
    if (cos(u, v) > 0.75 && cos(u, w) > 0.75) n++;
  }
  return n;
}

export interface PinchThresholds {
  engage: number;
  release: number;
  /** consecutive frames above `release` needed to let go (kills flicker) */
  releaseFrames: number;
}

/** Sensitivity slider (0..1) → thresholds. Higher = engages with a looser pinch. */
export function sensitivityToThresholds(s: number, grip: Grip = 2): PinchThresholds {
  // tripod tips can't all touch like two fingertips can: allow a slightly wider gap
  const engage = 0.18 + 0.17 * Math.min(Math.max(s, 0), 1) + (grip === 3 ? 0.07 : 0);
  return { engage, release: engage + 0.14, releaseFrames: 2 };
}

/** Pinch state machine with hysteresis: engages instantly, releases only when clearly open. */
export class PinchDetector {
  pinched = false;
  private above = 0;

  constructor(public th: PinchThresholds = sensitivityToThresholds(0.5)) {}

  update(ratio: number): 'down' | 'up' | null {
    if (!this.pinched) {
      if (ratio < this.th.engage) {
        this.pinched = true;
        this.above = 0;
        return 'down';
      }
      return null;
    }
    if (ratio > this.th.release) {
      if (++this.above >= this.th.releaseFrames) {
        this.pinched = false;
        this.above = 0;
        return 'up';
      }
    } else {
      this.above = 0;
    }
    return null;
  }

  reset() {
    this.pinched = false;
    this.above = 0;
  }
}

/**
 * When fingers open to end a stroke, the last few frames are recorded while the
 * pinch is already coming apart and smear a tail onto the line. Drop the trailing
 * run of points whose ratio was already above `engage`, but never more than
 * `maxMs` worth, and always keep the first point.
 */
export function trimReleaseTail<T extends { t: number; ratio?: number }>(
  points: T[],
  engage: number,
  maxMs = 120,
): T[] {
  if (points.length < 2) return points;
  const endT = points[points.length - 1].t;
  let cut = points.length;
  while (cut > 1) {
    const p = points[cut - 1];
    if (p.ratio === undefined || p.ratio <= engage || endT - p.t > maxMs) break;
    cut--;
  }
  return cut === points.length ? points : points.slice(0, cut);
}
