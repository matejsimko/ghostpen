import { describe, expect, it } from 'vitest';
import { OneEuroFilter, smoothnessToCutoff } from './oneEuro';
import { PinchDetector, extendedFingers, gripRatio, pinchRatio, sensitivityToThresholds, trimReleaseTail, type Vec3 } from './pinch';
import { coverRect, grabView, landmarkToScreen, screenToWorld } from './geometry';

describe('OneEuroFilter', () => {
  it('suppresses jitter on a still hand', () => {
    const f = new OneEuroFilter(1, 0.01);
    let maxDev = 0;
    for (let i = 0; i < 120; i++) {
      const noisy = 500 + (i % 2 ? 3 : -3); // ±3 px camera jitter at 60 fps
      const out = f.filter(noisy, i / 60);
      if (i > 30) maxDev = Math.max(maxDev, Math.abs(out - 500));
    }
    expect(maxDev).toBeLessThan(1);
  });

  it('keeps up with a fast move (low lag)', () => {
    const f = new OneEuroFilter(1, 0.01);
    let out = 0;
    for (let i = 0; i < 30; i++) out = f.filter(i * 40, i / 60); // 2400 px/s sweep
    expect(29 * 40 - out).toBeLessThan(60); // under ~1.5 frames of lag
  });

  it('maps smoothness monotonically', () => {
    expect(smoothnessToCutoff(0)).toBeGreaterThan(smoothnessToCutoff(0.5));
    expect(smoothnessToCutoff(0.5)).toBeGreaterThan(smoothnessToCutoff(1));
  });
});

const hand = (tipGap: number): Vec3[] => {
  const pts: Vec3[] = Array.from({ length: 21 }, () => ({ x: 0, y: 0, z: 0 }));
  pts[0] = { x: 0, y: 0, z: 0 };
  pts[5] = { x: 0, y: 0.09, z: 0 }; // 9 cm palm
  pts[4] = { x: 0.02, y: 0.1, z: 0 };
  pts[8] = { x: 0.02 + tipGap, y: 0.1, z: 0 };
  return pts;
};

describe('pinch', () => {
  it('ratio is scale invariant', () => {
    const a = pinchRatio(hand(0.02));
    const big = hand(0.02).map((p) => ({ x: p.x * 2, y: p.y * 2, z: p.z * 2 }));
    expect(pinchRatio(big)).toBeCloseTo(a, 6);
  });

  it('hysteresis: no flicker around the threshold', () => {
    const d = new PinchDetector(sensitivityToThresholds(0.5));
    const th = d.th;
    expect(d.update(th.engage - 0.01)).toBe('down');
    // wobble between engage and release must not release
    for (const r of [th.engage + 0.05, th.engage - 0.02, th.release - 0.01]) expect(d.update(r)).toBeNull();
    // a single spike above release is ignored
    expect(d.update(th.release + 0.1)).toBeNull();
    expect(d.update(th.engage)).toBeNull();
    // two consecutive frames above release → up
    expect(d.update(th.release + 0.1)).toBeNull();
    expect(d.update(th.release + 0.1)).toBe('up');
  });

  it('trims the opening-fingers tail but keeps the body', () => {
    const engage = 0.26;
    const pts = [
      ...Array.from({ length: 10 }, (_, i) => ({ t: i * 16, ratio: 0.15 })),
      { t: 160, ratio: 0.3 },
      { t: 176, ratio: 0.38 },
      { t: 192, ratio: 0.45 },
    ];
    const out = trimReleaseTail(pts, engage);
    expect(out).toHaveLength(10);
  });

  it('never trims more than maxMs and never the first point', () => {
    const loose = Array.from({ length: 30 }, (_, i) => ({ t: i * 16, ratio: 0.3 }));
    const out = trimReleaseTail(loose, 0.26, 120);
    expect(out.length).toBeGreaterThan(20);
    expect(trimReleaseTail([{ t: 0, ratio: 0.9 }], 0.26)).toHaveLength(1);
  });
});

describe('geometry', () => {
  it('cover-crop + mirror maps frame corners to the right screen spots', () => {
    // 16:9 camera into a 4:3 window: sides are cropped
    const r = coverRect(1280, 720, 800, 600);
    expect(r.h).toBeCloseTo(600);
    const [cx, cy] = landmarkToScreen(0.5, 0.5, r, true);
    expect(cx).toBeCloseTo(400);
    expect(cy).toBeCloseTo(300);
    const [lx] = landmarkToScreen(0, 0, r, true); // raw left edge → right side when mirrored
    expect(lx).toBeCloseTo(r.x + r.w);
  });

  it('grab keeps the world point under the hands pinned', () => {
    const start = { x: 10, y: 20, scale: 1.5 };
    const a0: [number, number] = [100, 100];
    const b0: [number, number] = [300, 100];
    const w = screenToWorld(start, 200, 100);
    // hands move apart 2× and drift right by 50
    const v = grabView(start, a0, b0, [50, 100], [450, 100]);
    expect(v.scale).toBeCloseTo(3);
    const w2 = screenToWorld(v, 250, 100);
    expect(w2[0]).toBeCloseTo(w[0]);
    expect(w2[1]).toBeCloseTo(w[1]);
  });
});

/** Synthetic world-space hand: palm in the XY plane, fingers along +Y; `curl` bends finger bones toward the palm. */
function synthHand(opts: { curled?: number[]; tipsTogether?: number[] } = {}): Vec3[] {
  const pts: Vec3[] = Array.from({ length: 21 }, () => ({ x: 0, y: 0, z: 0 }));
  const bases = [
    [5, -0.03],
    [9, -0.01],
    [13, 0.01],
    [17, 0.03],
  ];
  bases.forEach(([mcp, x], fi) => {
    const curled = opts.curled?.includes(fi);
    pts[mcp] = { x, y: 0.09, z: 0 };
    for (let k = 1; k <= 3; k++) {
      pts[mcp + k] = curled
        ? { x, y: 0.09 + 0.025 * Math.cos((k * Math.PI) / 3), z: -0.025 * Math.sin((k * Math.PI) / 3) * k }
        : { x, y: 0.09 + 0.025 * k, z: 0 };
    }
  });
  pts[4] = { x: -0.06, y: 0.08, z: 0 };
  for (const tip of opts.tipsTogether ?? []) pts[tip] = { x: 0, y: 0.12, z: -0.04 };
  if (opts.tipsTogether?.length) pts[4] = { x: 0.005, y: 0.12, z: -0.04 };
  return pts;
}

describe('grip + palm geometry', () => {
  it('open hand has 4 extended fingers, fist has 0', () => {
    expect(extendedFingers(synthHand())).toBe(4);
    expect(extendedFingers(synthHand({ curled: [0, 1, 2, 3] }))).toBe(0);
    expect(extendedFingers(synthHand({ curled: [2, 3] }))).toBe(2);
  });

  it('tripod grip needs the middle finger too', () => {
    const twoFinger = synthHand({ tipsTogether: [8] });
    const tripod = synthHand({ tipsTogether: [8, 12] });
    const th3 = sensitivityToThresholds(0.5, 3);
    expect(gripRatio(twoFinger, 2)).toBeLessThan(th3.engage);
    expect(gripRatio(twoFinger, 3)).toBeGreaterThan(th3.release); // middle finger away: no ink
    expect(gripRatio(tripod, 3)).toBeLessThan(th3.engage);
  });
});
