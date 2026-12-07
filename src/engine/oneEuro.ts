/**
 * One Euro filter (Casiez et al., CHI 2012): low jitter when the hand is still,
 * low lag when it moves fast. Cutoff rises with speed.
 */
export class OneEuroFilter {
  private x: number | null = null;
  private dx = 0;
  private t = 0;

  constructor(
    public minCutoff = 1,
    public beta = 0.01,
    public dCutoff = 1,
  ) {}

  private static alpha(cutoff: number, dt: number) {
    const tau = 1 / (2 * Math.PI * cutoff);
    return 1 / (1 + tau / dt);
  }

  /** @param tSec timestamp in seconds */
  filter(value: number, tSec: number): number {
    if (this.x === null) {
      this.x = value;
      this.t = tSec;
      this.dx = 0;
      return value;
    }
    const dt = Math.max(tSec - this.t, 1e-3);
    this.t = tSec;
    const rawDx = (value - this.x) / dt;
    this.dx += OneEuroFilter.alpha(this.dCutoff, dt) * (rawDx - this.dx);
    const cutoff = this.minCutoff + this.beta * Math.abs(this.dx);
    this.x += OneEuroFilter.alpha(cutoff, dt) * (value - this.x);
    return this.x;
  }

  reset() {
    this.x = null;
    this.dx = 0;
  }
}

export class OneEuro2D {
  private fx = new OneEuroFilter();
  private fy = new OneEuroFilter();

  setParams(minCutoff: number, beta: number) {
    this.fx.minCutoff = this.fy.minCutoff = minCutoff;
    this.fx.beta = this.fy.beta = beta;
  }

  filter(x: number, y: number, tSec: number): [number, number] {
    return [this.fx.filter(x, tSec), this.fy.filter(y, tSec)];
  }

  reset() {
    this.fx.reset();
    this.fy.reset();
  }
}

/** Smoothness slider (0..1) → One Euro min cutoff in Hz. Higher smoothness = lower cutoff. */
export function smoothnessToCutoff(s: number): number {
  const k = 1 - Math.min(Math.max(s, 0), 1);
  return 0.3 + 3.7 * k * k;
}
