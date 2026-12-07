import { describe, expect, it } from 'vitest';
import { K, paintingView } from './painting';

describe('painting dive', () => {
  const aspects = [1.49, 1.25, 0.8, 1.36, 1.26, 1.5, 0.89];
  const focus: [number, number][] = [[0.64, 0.67], [0.82, 0.45], [0.53, 0.4], [0.72, 0.31], [0.5, 0.36], [0.5, 0.3], [0.8, 0.2]];
  const aspect = (i: number) => aspects[((i % 7) + 7) % 7];
  const anchor = (i: number): [number, number] => {
    const [fx, fy] = focus[((i % 7) + 7) % 7];
    return [(fx - 0.5) * aspect(i), fy - 0.5];
  };

  it.each([16 / 9, 4 / 3, 0.6])('is seamless across every frame (screen aspect %f)', (A) => {
    for (let n = -3; n < 10; n++) {
      const before = paintingView(n + 1 - 1e-9, aspect, anchor, A);
      const after = paintingView(n + 1, aspect, anchor, A);
      expect(before.n).toBe(n);
      expect(after.n).toBe(n + 1);
      // the end of level n, re-expressed in painting n+1's units, is the start of level n+1
      const [ax, ay] = anchor(n);
      expect((before.cx - ax) / K).toBeCloseTo(after.cx, 6);
      expect((before.cy - ay) / K).toBeCloseTo(after.cy, 6);
      expect(before.hh / K).toBeCloseTo(after.hh, 6);
    }
  });

  it('starts each level with the painting centered and filling the screen', () => {
    const v = paintingView(2, aspect, anchor, 16 / 9);
    expect(v.cx).toBeCloseTo(0);
    expect(v.cy).toBeCloseTo(0);
    expect(v.hh * 2 * (16 / 9)).toBeLessThanOrEqual(aspect(2) + 1e-9); // view no wider than the painting
    expect(v.hh).toBeLessThanOrEqual(0.5);
  });

  it('zooms at a constant rate (log of the view size is linear in depth)', () => {
    const l = (z: number) => Math.log(paintingView(z, aspect, anchor, 16 / 9).hh);
    expect(l(3.25) - l(3)).toBeCloseTo(l(3.5) - l(3.25), 9);
  });
});
