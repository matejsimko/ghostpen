export interface CoverRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Where a video of srcW×srcH lands when drawn `object-fit: cover` into a dstW×dstH box. */
export function coverRect(srcW: number, srcH: number, dstW: number, dstH: number): CoverRect {
  const s = Math.max(dstW / srcW, dstH / srcH);
  const w = srcW * s;
  const h = srcH * s;
  return { x: (dstW - w) / 2, y: (dstH - h) / 2, w, h };
}

/** Normalized MediaPipe landmark (0..1 of the raw camera frame) → screen px, accounting for crop + selfie mirror. */
export function landmarkToScreen(
  nx: number,
  ny: number,
  r: CoverRect,
  mirror: boolean,
): [number, number] {
  return [r.x + (mirror ? 1 - nx : nx) * r.w, r.y + ny * r.h];
}

export interface View {
  x: number;
  y: number;
  scale: number;
}

export const screenToWorld = (v: View, sx: number, sy: number): [number, number] => [
  (sx - v.x) / v.scale,
  (sy - v.y) / v.scale,
];

/**
 * Two-hand grab: keep the world point under the hands' midpoint pinned to the
 * midpoint, scaled by how far apart the hands moved.
 */
export function grabView(
  start: View,
  a0: [number, number],
  b0: [number, number],
  a: [number, number],
  b: [number, number],
  minScale = 0.1,
  maxScale = 12,
): View {
  const d0 = Math.max(Math.hypot(a0[0] - b0[0], a0[1] - b0[1]), 1);
  const d = Math.hypot(a[0] - b[0], a[1] - b[1]);
  const scale = Math.min(Math.max((start.scale * d) / d0, minScale), maxScale);
  const m0: [number, number] = [(a0[0] + b0[0]) / 2, (a0[1] + b0[1]) / 2];
  const m: [number, number] = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const [wx, wy] = screenToWorld(start, m0[0], m0[1]);
  return { x: m[0] - wx * scale, y: m[1] - wy * scale, scale };
}
