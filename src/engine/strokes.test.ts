import { describe, expect, it } from 'vitest';
import { Doc, replayAt, type Stroke } from './strokes';

const stroke = (t0: number, n = 5): Stroke => ({
  brush: 'ink',
  color: '#fff',
  rainbow: false,
  size: 8,
  symmetry: 0,
  cx: 0,
  cy: 0,
  pressure: false,
  points: Array.from({ length: n }, (_, i) => ({ x: i, y: i, t: t0 + i * 10, p: 0.5 })),
});

describe('Doc history', () => {
  it('undo/redo across add and clear', () => {
    const d = new Doc();
    const a = stroke(0);
    const b = stroke(100);
    d.add(a);
    d.add(b);
    d.clear();
    expect(d.strokes).toHaveLength(0);
    d.undo();
    expect(d.strokes).toEqual([a, b]);
    d.undo();
    expect(d.strokes).toEqual([a]);
    d.redo();
    d.redo();
    expect(d.strokes).toHaveLength(0);
    expect(d.canRedo).toBe(false);
  });

  it('a new action drops the redo branch', () => {
    const d = new Doc();
    d.add(stroke(0));
    d.undo();
    d.add(stroke(50));
    expect(d.canRedo).toBe(false);
  });
});

describe('replay', () => {
  it('squeezes idle gaps and reveals strokes progressively', () => {
    const s1 = stroke(0); // 40 ms long
    const s2 = stroke(10_000); // long idle gap before it
    const { total } = replayAt([s1, s2], 0);
    expect(total).toBe(40 + 250 + 40 + 250);
    expect(replayAt([s1, s2], 20).visible[0].points).toHaveLength(3);
    expect(replayAt([s1, s2], 300).visible).toHaveLength(2);
  });
});
