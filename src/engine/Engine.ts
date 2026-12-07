import { GestureRecognizer } from '@mediapipe/tasks-vision';
import { get, set, toast, type Status } from '../store';
import { coverRect, grabView, landmarkToScreen, screenToWorld, type View } from './geometry';
import { OneEuro2D, smoothnessToCutoff } from './oneEuro';
import { PinchDetector, extendedFingers, gripRatio, pinchRatio, sensitivityToThresholds, trimReleaseTail, type PinchThresholds, type Vec3 } from './pinch';
import { Doc, drawStroke, replayAt, type Pt, type Stroke } from './strokes';
import { createRecognizer, openCamera, runOnFrames, type TrackResult } from './tracker';
import type { Holo } from './holo';
import type { Dive, WorldId } from './dive/Dive';
import { sfx, unlockAudio } from './sfx';

type XY = [number, number];

interface Hand {
  filter: OneEuro2D;
  /** thumb + index pinch: clicks UI buttons, and with both hands zooms/pans */
  pinch: PinchDetector;
  /** pen grip (tripod by default): draws */
  pen: PinchDetector;
  /** filtered pen tip = midpoint of thumb + index tips (the two the camera sees best), screen px */
  pos: XY;
  /** all 21 landmarks in screen px (unfiltered, for the skeleton) */
  pts: XY[];
  /** pen grip ratio */
  ratio: number;
  /** thumb–index pinch ratio */
  pinchR: number;
  lastSeen: number;
  gesture: { name: string; score: number } | null;
  hold: { name: string; since: number; fired: boolean } | null;
  /** this pinch/grip was used for a UI tap or a grab: don't draw until the fingers open */
  consumed: boolean;
  pulseAt: number;
  hoverEl: HTMLElement | null;
  /** open-palm sponge eraser: frames with/without an open palm, smoothed palm center + radius */
  palm: { openAt: number; closedAt: number; fingers: number; erasing: boolean; filter: OneEuro2D; pos: XY; r: number };
  /** when the last pinch ended: relaxing the hand after a stroke must not start the sponge */
  pinchUpAt: number;
}

const PALM_IDX = [0, 5, 9, 13, 17];

const HOLD_MS = 650;
const BG = '#0e0b1f';
const CONNECTIONS = GestureRecognizer.HAND_CONNECTIONS;

const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

export class Engine {
  doc = new Doc();
  view: View = { x: 0, y: 0, scale: 1 };

  private ctx: CanvasRenderingContext2D;
  private layer = document.createElement('canvas');
  private layerCtx = this.layer.getContext('2d')!;
  private live = document.createElement('canvas');
  private liveCtx = this.live.getContext('2d')!;
  private layerDirty = true;
  private W = 0;
  private H = 0;
  private dpr = 1;

  private hands: Hand[] = [];
  private stroke: Stroke | null = null;
  private penHand: Hand | null = null;
  private eraseHand: Hand | null = null;
  /** spring velocities while flying back to the home view (center x, center y, log scale) */
  private viewAnim: { vx: number; vy: number; vs: number } | null = null;
  /** `d`: last hand distance, for the ∞ dive's relative zoom */
  private grab: { a: Hand; b: Hand; a0: XY; b0: XY; view0: View; holoScale0: number; d: number } | null = null;
  private holoDrag: { hand: Hand | null; last: XY } | null = null;
  /** ∞ dive: pen grip / mouse drag looks around */
  private diveLook: { hand: Hand | null; last: XY } | null = null;

  private stream: MediaStream | null = null;
  private stopFrames: (() => void) | null = null;
  private recognizer: GestureRecognizer | null = null;
  private raf = 0;
  private lastFrame = 0;
  private fps = 0;
  private detectMs = 0;

  private replayStart = 0;
  private recorder: MediaRecorder | null = null;
  private holo: Holo | null = null;
  private dive: Dive | null = null;
  private spaceDown = false;
  private pan: { x: number; y: number; view0: View } | null = null;
  private disposers: (() => void)[] = [];
  private disposed = false;
  /** last pen position on screen + smoothed speed, driving the drawing hum */
  private soundPos: XY | null = null;
  private soundSpeed = 0;
  private handGoneAt = 0;
  /** last zoom "notch" (≈12 % steps) for the 2D view and the hologram, for the zoom ticks */
  private zoomStep = 0;
  private holoStep = 0;

  constructor(
    private canvas: HTMLCanvasElement,
    private video: HTMLVideoElement,
  ) {
    this.ctx = canvas.getContext('2d')!;
    this.resize();
    this.view = { x: 0, y: 0, scale: 1 };
    const onResize = () => this.resize();
    addEventListener('resize', onResize);
    this.disposers.push(() => removeEventListener('resize', onResize));
    this.bindPointer();
  }

  // ───────────────────────────── lifecycle ─────────────────────────────

  async start() {
    this.raf = requestAnimationFrame(this.frame);
    if (!get().useCamera) {
      set({ status: 'mouse' });
      return;
    }
    set({ status: 'loading', error: null });
    const recognizerP = createRecognizer();
    try {
      await this.startCamera(get().cameraId);
    } catch (e) {
      console.warn(e);
      set({ useCamera: false, status: 'mouse', error: 'Camera is blocked or missing. You can still draw with a mouse, trackpad or pen.' });
      return;
    }
    try {
      this.recognizer = await recognizerP;
      if (this.disposed) return this.recognizer.close();
    } catch (e) {
      console.error(e);
      set({ status: 'mouse', error: 'Hand tracking failed to load. Check your connection and reload.' });
      return;
    }
    this.stopFrames = runOnFrames(this.video, this.recognizer, this.onResult);
    set({ status: 'no-hand' });
  }

  private async startCamera(id: string | null) {
    this.stream?.getTracks().forEach((t) => t.stop());
    const stream = await openCamera(id);
    if (this.disposed) return stream.getTracks().forEach((t) => t.stop());
    this.stream = stream;
    this.video.srcObject = this.stream;
    await this.video.play();
    const devices = await navigator.mediaDevices.enumerateDevices();
    set({
      cameras: devices.filter((d) => d.kind === 'videoinput'),
      cameraId: this.stream.getVideoTracks()[0]?.getSettings().deviceId ?? null,
    });
  }

  async switchCamera(id: string) {
    try {
      await this.startCamera(id);
    } catch {
      toast('😵 That camera would not start');
    }
  }

  dispose() {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    this.stopFrames?.();
    this.recognizer?.close();
    this.stream?.getTracks().forEach((t) => t.stop());
    this.recorder?.stop();
    this.holo?.dispose();
    this.dive?.dispose();
    this.disposers.forEach((d) => d());
  }

  private resize() {
    this.dpr = Math.min(devicePixelRatio || 1, 2);
    this.W = innerWidth;
    this.H = innerHeight;
    for (const c of [this.canvas, this.layer, this.live]) {
      c.width = Math.round(this.W * this.dpr);
      c.height = Math.round(this.H * this.dpr);
    }
    this.holo?.resize(this.W, this.H, this.dpr);
    this.dive?.resize(this.W, this.H, this.dpr);
    this.layerDirty = true;
  }

  // ───────────────────────────── hand tracking ─────────────────────────────

  private onResult = (r: TrackResult, now: number, detectMs: number) => {
    this.detectMs = detectMs;
    const v = this.video;
    if (!v.videoWidth) return;
    const rect = coverRect(v.videoWidth, v.videoHeight, this.W, this.H);
    const s = get();
    const cutoff = smoothnessToCutoff(s.smoothness);
    const th = sensitivityToThresholds(s.sensitivity, s.grip);
    const thPinch = sensitivityToThresholds(s.sensitivity, 2);

    const seen = new Set<Hand>();
    r.landmarks.forEach((lm, i) => {
      const world = r.worldLandmarks[i];
      const pts = lm.map((p) => landmarkToScreen(p.x, p.y, rect, true));
      const h = this.matchHand(pts[0], seen);
      seen.add(h);
      h.pts = pts;
      h.lastSeen = now;
      h.filter.setParams(cutoff, 0.012);
      h.pen.th = th;
      h.pinch.th = thPinch;
      // The middle finger only switches the pen on; it's often hidden behind the
      // index, so its (guessed) position must not steer the tip.
      h.pos = h.filter.filter((pts[4][0] + pts[8][0]) / 2, (pts[4][1] + pts[8][1]) / 2, now / 1000);
      h.ratio = gripRatio(world, s.grip);
      h.pinchR = pinchRatio(world);
      const g = r.gestures[i]?.[0];
      h.gesture = g ? { name: g.categoryName, score: g.score } : null;

      const pe = h.pinch.update(h.pinchR);
      const ge = h.pen.update(h.ratio);
      if (pe === 'down') this.pinchDown(h, now);
      if (ge === 'down') this.penDown(h, now);
      else if (h.pen.pinched) this.penMove(h, now);
      if (ge === 'up') this.penUp(h);
      if (pe === 'up') this.pinchUp(h);
      if (!h.pen.pinched && !h.pinch.pinched) {
        h.consumed = false;
        this.updateHold(h, now);
      }
      this.updatePalm(h, now, cutoff, world, th);
    });

    // hands that vanished: release after a short grace period (tracking blips)
    this.hands = this.hands.filter((h) => {
      if (seen.has(h) || now - h.lastSeen < 150) return true;
      if (h.pen.pinched) this.penUp(h);
      if (h.pinch.pinched) this.pinchUp(h);
      if (h.palm.erasing) this.endPalm(h);
      this.setHover(h, null);
      return false;
    });

    if (this.grab) this.updateGrab();
    this.updateHover();
    this.syncStatus();
  };

  /** Keep identity per physical hand by proximity (handedness labels can flip). */
  private matchHand(wrist: XY, taken: Set<Hand>): Hand {
    let best: Hand | null = null;
    let bestD = Math.max(this.W, this.H) * 0.3;
    for (const h of this.hands) {
      if (taken.has(h)) continue;
      const d = Math.hypot(h.pts[0][0] - wrist[0], h.pts[0][1] - wrist[1]);
      if (d < bestD) {
        bestD = d;
        best = h;
      }
    }
    if (best) return best;
    const h: Hand = {
      filter: new OneEuro2D(),
      pinch: new PinchDetector(),
      pen: new PinchDetector(),
      pos: wrist,
      pts: [wrist],
      ratio: 1,
      pinchR: 1,
      lastSeen: 0,
      gesture: null,
      hold: null,
      consumed: false,
      pulseAt: 0,
      hoverEl: null,
      palm: { openAt: 0, closedAt: 0, fingers: 0, erasing: false, filter: new OneEuro2D(), pos: wrist, r: 0 },
      pinchUpAt: 0,
    };
    this.hands.push(h);
    return h;
  }

  private airTarget(p: XY): HTMLElement | null {
    const el = document.elementFromPoint(p[0], p[1]);
    return (el?.closest('[data-airtap]') as HTMLElement | null) ?? null;
  }

  /** Over a button: press it, and keep this hand from drawing until it opens. */
  private tryTap(h: Hand): boolean {
    const target = this.airTarget(h.pos);
    if (!target) return false;
    h.consumed = true;
    target.click();
    target.classList.add('air-press');
    setTimeout(() => target.classList.remove('air-press'), 180);
    return true;
  }

  /** Thumb + index: click a button, or (with the other hand pinching too) start zoom/pan. Never draws. */
  private pinchDown(h: Hand, now: number) {
    h.pulseAt = now;
    if (this.tryTap(h)) return;
    if (this.eraseHand) return;
    const other = this.hands.find((o) => o !== h && o.pinch.pinched && !o.consumed);
    if (!other) return;
    // second hand joined: it's a grab, not a stroke
    if (this.stroke && (this.penHand === other || this.penHand === h)) {
      const age = now - this.stroke.points[0].t;
      if (age < 300) this.stroke = null;
      else this.commitStroke();
      this.penHand = null;
    }
    if (this.holoDrag) this.holoDrag = null;
    if (this.diveLook) this.diveLook = null;
    sfx.grab(true);
    this.grab = {
      a: other,
      b: h,
      a0: [...other.pos],
      b0: [...h.pos],
      view0: { ...this.view },
      holoScale0: this.holo?.scale ?? 1,
      d: Math.hypot(other.pos[0] - h.pos[0], other.pos[1] - h.pos[1]),
    };
    other.consumed = h.consumed = true;
  }

  private pinchUp(h: Hand) {
    h.pinchUpAt = performance.now();
    if (this.grab && (this.grab.a === h || this.grab.b === h)) {
      this.grab = null;
      this.dive?.release();
      sfx.grab(false);
      this.layerDirty = true;
    }
  }

  /** Pen grip closed: draw (or spin the hologram). */
  private penDown(h: Hand, now: number) {
    if (h.consumed) return;
    h.pulseAt = now;
    // grip can close before the thumb–index pinch registers: still allow pressing a button
    if (!h.pinch.pinched && this.tryTap(h)) return;
    if (this.eraseHand) {
      h.consumed = true;
      return;
    }
    if (get().dive) {
      this.diveLook = { hand: h, last: [...h.pos] };
      return;
    }
    if (get().holo) {
      this.holoDrag = { hand: h, last: [...h.pos] };
      this.holo?.grab();
      return;
    }
    if (get().replaying) this.stopReplay();
    this.penHand = h;
    this.beginStroke(h.pos, now, 0.5, false, h.ratio);
  }

  private penMove(h: Hand, now: number) {
    if (this.penHand === h && this.stroke) this.addPoint(h.pos, now, 0.5, h.ratio);
    else if (this.holoDrag?.hand === h) {
      this.holo?.drag(h.pos[0] - this.holoDrag.last[0], h.pos[1] - this.holoDrag.last[1]);
      this.holoDrag.last = [...h.pos];
    } else if (this.diveLook?.hand === h) {
      this.dive?.lookBy(h.pos[0] - this.diveLook.last[0], h.pos[1] - this.diveLook.last[1]);
      this.diveLook.last = [...h.pos];
    }
  }

  private penUp(h: Hand) {
    h.pinchUpAt = performance.now();
    if (this.penHand === h) {
      this.commitStroke(sensitivityToThresholds(get().sensitivity, get().grip).engage);
      this.penHand = null;
    }
    if (this.holoDrag?.hand === h) {
      this.holoDrag = null;
      this.holo?.release();
    }
    if (this.diveLook?.hand === h) this.diveLook = null;
  }

  private updateGrab() {
    const g = this.grab!;
    if (get().dive && this.dive) {
      // pull hands apart = fall deeper, push together = climb back out
      const d = Math.hypot(g.a.pos[0] - g.b.pos[0], g.a.pos[1] - g.b.pos[1]);
      if (d > 1 && g.d > 1) this.dive.push(Math.log(d / g.d));
      g.d = d;
      return;
    }
    if (get().holo && this.holo) {
      const d0 = Math.hypot(g.a0[0] - g.b0[0], g.a0[1] - g.b0[1]);
      const d = Math.hypot(g.a.pos[0] - g.b.pos[0], g.a.pos[1] - g.b.pos[1]);
      this.setHoloScale((g.holoScale0 * d) / Math.max(d0, 1));
      return;
    }
    this.setView(grabView(g.view0, g.a0, g.b0, g.a.pos, g.b.pos));
  }

  /**
   * Whole open palm = whiteboard sponge.
   * Primary signal is geometric (4 straight fingers on 3D landmarks): it survives
   * motion blur and wrist rotation where the learned "Open_Palm" label flickers.
   * Time-based hysteresis: starts after 90 ms open, survives 160 ms dropouts, so a
   * fast wipe doesn't stutter into many small erase strokes.
   */
  private updatePalm(h: Hand, now: number, cutoff: number, world: Vec3[], th: PinchThresholds) {
    const p = h.palm;
    p.fingers = extendedFingers(world);
    const label = h.gesture?.name === 'Open_Palm' && h.gesture.score > 0.5;
    const open = !h.pinch.pinched && !h.pen.pinched && h.ratio > th.release && (p.fingers === 4 || (p.fingers === 3 && label));
    if (open) {
      p.closedAt = 0;
      p.openAt ||= now;
    } else {
      p.openAt = 0;
      p.closedAt ||= now;
    }
    let cx = 0;
    let cy = 0;
    for (const i of PALM_IDX) {
      cx += h.pts[i][0] / PALM_IDX.length;
      cy += h.pts[i][1] / PALM_IDX.length;
    }
    // a sponge should follow fast wipes: much lighter smoothing than the pen
    p.filter.setParams(cutoff * 2.5, 0.03);
    p.pos = p.filter.filter(cx, cy, now / 1000);
    p.r = Math.hypot(h.pts[5][0] - h.pts[17][0], h.pts[5][1] - h.pts[17][1]) * 0.8;

    if (!p.erasing) {
      if (p.openAt && now - p.openAt >= 90 && now - h.pinchUpAt > 350 && !this.stroke && !this.grab && !get().holo && !get().dive) {
        p.erasing = true;
        this.eraseHand = h;
        if (get().replaying) this.stopReplay();
        this.beginStroke(p.pos, now, 0.5, false, undefined, { brush: 'eraser', size: (p.r * 2) / this.view.scale, symmetry: 0, rainbow: false });
      }
    } else if (p.closedAt && now - p.closedAt >= 160) {
      this.endPalm(h);
    } else if (this.stroke) {
      this.addPoint(p.pos, now, 0.5);
    }
  }

  private endPalm(h: Hand) {
    h.palm.erasing = false;
    if (this.eraseHand === h) {
      this.commitStroke();
      this.eraseHand = null;
    }
  }

  private updateHold(h: Hand, now: number) {
    const g = h.gesture;
    const action = g && g.score > 0.65 ? HOLD_ACTIONS[g.name] : undefined;
    if (!g || !action) {
      h.hold = null;
      return;
    }
    if (!h.hold || h.hold.name !== g.name) h.hold = { name: g.name, since: now, fired: false };
    else if (!h.hold.fired && now - h.hold.since > HOLD_MS) {
      h.hold.fired = true;
      action.run(this);
      toast(action.label);
    }
  }

  private setHover(h: Hand, el: HTMLElement | null) {
    if (h.hoverEl === el) return;
    if (el && !(el as HTMLButtonElement).disabled) hoverSound(el);
    h.hoverEl?.classList.remove('air-hover');
    h.hoverEl = el;
    el?.classList.add('air-hover');
  }

  private updateHover() {
    for (const h of this.hands) this.setHover(h, h.pinch.pinched || h.pen.pinched ? null : this.airTarget(h.pos));
  }

  private syncStatus() {
    let status: Status;
    if (this.grab) status = 'grab';
    else if (this.eraseHand) status = 'erasing';
    else if (this.stroke || this.holoDrag || this.diveLook) status = 'drawing';
    else if (this.hands.length) status = 'hover';
    else status = 'no-hand';
    const prev = get().status;
    if (prev === status) return;
    if (status === 'no-hand') this.handGoneAt = performance.now();
    else if (prev === 'no-hand' && performance.now() - this.handGoneAt > 1500) sfx.hello();
    set({ status });
  }

  // ───────────────────────────── strokes ─────────────────────────────

  private beginStroke(p: XY, t: number, pressure: number, isPen: boolean, ratio?: number, override?: Partial<Stroke>) {
    const s = get();
    const [cx, cy] = screenToWorld(this.view, this.W / 2, this.H / 2);
    this.stroke = {
      brush: s.brush,
      color: s.color,
      rainbow: s.rainbow && s.brush !== 'eraser',
      // brush size is in *screen* px: zoomed in you draw finer, zoomed out bolder, same feel on screen
      size: (s.brush === 'eraser' ? s.size * 3 : s.size) / this.view.scale,
      symmetry: s.symmetry,
      cx,
      cy,
      pressure: isPen,
      points: [],
      ...override,
    };
    this.addPoint(p, t, pressure, ratio, true);
    if (this.stroke.brush !== 'eraser') sfx.penDown();
  }

  private addPoint(p: XY, t: number, pressure: number, ratio?: number, force = false) {
    const pts = this.stroke!.points;
    const [x, y] = screenToWorld(this.view, p[0], p[1]);
    const last = pts[pts.length - 1];
    // sub-pixel moves add noise, not detail
    if (!force && last && Math.hypot(x - last.x, y - last.y) * this.view.scale < 0.6) return;
    const pt: Pt = { x, y, t, p: pressure, ratio };
    pts.push(pt);
  }

  private commitStroke(engage?: number) {
    const s = this.stroke;
    this.stroke = null;
    if (!s || !s.points.length) return;
    if (s.brush !== 'eraser') sfx.penUp();
    if (engage !== undefined) s.points = trimReleaseTail(s.points, engage);
    this.doc.add(s);
    this.afterDocChange();
  }

  private afterDocChange() {
    this.layerDirty = true;
    set({ canUndo: this.doc.canUndo, canRedo: this.doc.canRedo });
    if (get().holo) this.holo?.setStrokes(this.doc.strokes);
  }

  undo() {
    if (!this.doc.undo()) return;
    this.afterDocChange();
    sfx.undo();
  }

  redo() {
    if (!this.doc.redo()) return;
    this.afterDocChange();
    sfx.redo();
  }

  clear() {
    if (!this.doc.strokes.length) return;
    this.doc.clear();
    this.afterDocChange();
    toast('🧹 Wiped. Undo brings it back');
    sfx.wipe();
  }

  /** Fly back to the home view (1×, no pan) on a critically damped spring. */
  resetView() {
    sfx.home();
    if (get().dive && this.dive) return this.dive.goHome();
    if (reducedMotion()) {
      this.setView({ x: 0, y: 0, scale: 1 });
      return;
    }
    this.viewAnim = { vx: 0, vy: 0, vs: 0 };
  }

  /** `user` = a hand/mouse moved the view: that interrupts any running reset animation. */
  private setView(v: View, user = true) {
    if (user) {
      this.viewAnim = null;
      const step = Math.round(Math.log2(v.scale) * 6);
      if (step !== this.zoomStep) sfx.scaleTick(v.scale);
      this.zoomStep = step;
    }
    this.view = v;
    this.layerDirty = true;
    const home = Math.abs(v.scale - 1) < 0.01 && Math.abs(v.x) < 1 && Math.abs(v.y) < 1;
    const zoom = home ? null : Math.round(v.scale * 10) / 10;
    if (get().zoom !== zoom) set({ zoom });
  }

  private setHoloScale(v: number) {
    const scale = Math.min(Math.max(v, 0.3), 4);
    this.holo!.scale = scale;
    const step = Math.round(Math.log2(scale) * 6);
    if (step !== this.holoStep) sfx.scaleTick(scale);
    this.holoStep = step;
  }

  private stepViewAnim(dt: number) {
    const a = this.viewAnim;
    if (!a) return;
    // animate the world point at screen center + log(scale): zooms about the center instead of swinging from a corner
    const W2 = this.W / 2;
    const H2 = this.H / 2;
    let cx = (W2 - this.view.x) / this.view.scale;
    let cy = (H2 - this.view.y) / this.view.scale;
    let ls = Math.log(this.view.scale);
    const w = (2 * Math.PI) / 0.5; // 0.5 s response, damping ratio 1 (no overshoot)
    const n = Math.max(1, Math.ceil(dt * 240));
    const h = dt / n;
    for (let i = 0; i < n; i++) {
      a.vx += (-w * w * (cx - W2) - 2 * w * a.vx) * h;
      a.vy += (-w * w * (cy - H2) - 2 * w * a.vy) * h;
      a.vs += (-w * w * ls - 2 * w * a.vs) * h;
      cx += a.vx * h;
      cy += a.vy * h;
      ls += a.vs * h;
    }
    const done = Math.abs(cx - W2) < 0.3 && Math.abs(cy - H2) < 0.3 && Math.abs(ls) < 0.001;
    if (done) {
      this.setView({ x: 0, y: 0, scale: 1 });
      return;
    }
    const scale = Math.exp(ls);
    this.setView({ x: W2 - cx * scale, y: H2 - cy * scale, scale }, false);
  }

  // ───────────────────────────── replay / export / record ─────────────────────────────

  toggleReplay() {
    if (get().replaying) return this.stopReplay();
    if (!this.doc.strokes.length) return toast('Draw something first ✍️');
    this.replayStart = performance.now();
    set({ replaying: true });
  }

  private stopReplay() {
    set({ replaying: false });
    this.layerDirty = true;
  }

  savePNG() {
    const c = document.createElement('canvas');
    c.width = this.layer.width;
    c.height = this.layer.height;
    const x = c.getContext('2d')!;
    x.fillStyle = BG;
    x.fillRect(0, 0, c.width, c.height);
    if (this.layerDirty) this.renderLayer();
    x.drawImage(this.layer, 0, 0);
    x.font = `${14 * this.dpr}px ui-rounded, system-ui, sans-serif`;
    x.fillStyle = 'rgba(255,255,255,0.45)';
    x.textAlign = 'right';
    x.fillText('👻 ghostpen', c.width - 16 * this.dpr, c.height - 16 * this.dpr);
    c.toBlob((b) => b && download(b, `ghostpen-${stamp()}.png`));
    toast('📸 Saved');
    sfx.save();
  }

  toggleRecording() {
    if (this.recorder) {
      this.recorder.stop();
      return;
    }
    const mime = ['video/mp4;codecs=avc1', 'video/webm;codecs=vp9', 'video/webm'].find((m) =>
      MediaRecorder.isTypeSupported(m),
    );
    const rec = new MediaRecorder(this.canvas.captureStream(60), {
      mimeType: mime,
      videoBitsPerSecond: 10_000_000,
    });
    const chunks: Blob[] = [];
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    rec.onstop = () => {
      this.recorder = null;
      set({ recording: false });
      sfx.record(false);
      const type = rec.mimeType || 'video/webm';
      download(new Blob(chunks, { type }), `ghostpen-${stamp()}.${type.includes('mp4') ? 'mp4' : 'webm'}`);
      toast('🎬 Video saved');
    };
    rec.start(250);
    this.recorder = rec;
    set({ recording: true });
    sfx.record(true);
  }

  async setHolo(on: boolean) {
    if (on && !this.doc.strokes.length) return toast('Draw something to lift off ✨');
    if (on && get().dive) await this.setDive(false);
    if (on && !this.holo) {
      const { Holo } = await import('./holo');
      this.holo = new Holo(reducedMotion());
      this.holo.onDetent = (n) => sfx.detent(n);
      this.holo.resize(this.W, this.H, this.dpr);
    }
    if (on) this.holo!.setStrokes(this.doc.strokes);
    if (this.stroke) this.commitStroke();
    if (on !== get().holo) {
      sfx.liftOff(on);
      sfx.holoAmbient(on);
      if (!on) sfx.holoMotion(0);
    }
    set({ holo: on, replaying: false });
    this.layerDirty = true;
  }

  // ───────────────────────────── ∞ dive ─────────────────────────────

  async setDive(on: boolean) {
    if (on === get().dive) return;
    if (!on) {
      sfx.diveMusic(null);
      this.diveLook = null;
      set({ dive: false });
      this.layerDirty = true;
      return;
    }
    if (get().holo) await this.setHolo(false);
    if (this.stroke) this.commitStroke();
    if (!this.dive) {
      const { Dive } = await import('./dive/Dive');
      const s = get();
      const dive = new Dive(this.video, reducedMotion());
      dive.onLevel = (n) => set({ diveDepth: n });
      dive.auto = s.autoDive;
      if (!s.useCamera) set({ drosteSource: 'art' });
      dive.setDrosteSource(get().drosteSource);
      dive.resize(this.W, this.H, this.dpr);
      await dive.setWorld(s.diveWorld);
      if (this.disposed) return dive.dispose();
      this.dive = dive;
    }
    this.syncDiveMusic();
    set({ dive: true, replaying: false, diveDepth: this.dive.level, diveCaption: this.dive.caption });
  }

  async setDiveWorld(id: WorldId) {
    set({ diveWorld: id });
    if (!this.dive) return;
    if (get().dive) this.syncDiveMusic();
    await this.dive.setWorld(id);
    set({ diveDepth: 0, diveCaption: this.dive.caption });
  }

  setDrosteSource(src: 'camera' | 'art') {
    if (src === 'camera' && !get().useCamera) return toast('📷 Camera is off: using paintings');
    this.dive?.setDrosteSource(src);
    set({ drosteSource: src });
  }

  setDiveMusic(on: boolean) {
    set({ diveMusic: on });
    if (get().dive) this.syncDiveMusic();
  }

  /** soft classical background: Mozart's Twinkle theme for the candy tunnel, Pachelbel's Canon everywhere else */
  private syncDiveMusic() {
    const s = get();
    sfx.diveMusic(s.diveMusic ? (s.diveWorld === 'candy' ? 'twinkle' : 'canon') : null);
  }

  setAutoDive(on: boolean) {
    if (this.dive) this.dive.auto = on;
    set({ autoDive: on });
  }

  // ───────────────────────────── mouse / trackpad / pen ─────────────────────────────

  private bindPointer() {
    const c = this.canvas;
    const pos = (e: PointerEvent | WheelEvent): XY => [e.clientX, e.clientY];
    const down = (e: PointerEvent) => {
      unlockAudio();
      if (e.button === 1 || (e.button === 0 && this.spaceDown)) {
        this.pan = { x: e.clientX, y: e.clientY, view0: { ...this.view } };
      } else if (e.button === 0 && get().dive) {
        this.diveLook = { hand: null, last: pos(e) };
      } else if (e.button === 0 && get().holo) {
        this.holoDrag = { hand: null, last: pos(e) };
        this.holo?.grab();
      } else if (e.button === 0) {
        if (get().replaying) this.stopReplay();
        const pen = e.pointerType === 'pen';
        this.beginStroke(pos(e), e.timeStamp, pen ? e.pressure || 0.5 : 0.5, pen);
      } else return;
      c.setPointerCapture(e.pointerId);
      e.preventDefault();
    };
    const move = (e: PointerEvent) => {
      if (this.pan) {
        this.setView({ ...this.pan.view0, x: this.pan.view0.x + e.clientX - this.pan.x, y: this.pan.view0.y + e.clientY - this.pan.y });
      } else if (this.diveLook && !this.diveLook.hand) {
        this.dive?.lookBy(e.clientX - this.diveLook.last[0], e.clientY - this.diveLook.last[1]);
        this.diveLook.last = pos(e);
      } else if (this.holoDrag && !this.holoDrag.hand) {
        this.holo?.drag(e.clientX - this.holoDrag.last[0], e.clientY - this.holoDrag.last[1]);
        this.holoDrag.last = pos(e);
      } else if (this.stroke && !this.penHand) {
        // coalesced events = every hardware sample, not just one per frame
        const evs = e.getCoalescedEvents?.() ?? [e];
        const pen = e.pointerType === 'pen';
        for (const ce of evs.length ? evs : [e]) this.addPoint(pos(ce), ce.timeStamp, pen ? ce.pressure || 0.5 : 0.5);
      }
    };
    const up = () => {
      if (this.pan) this.pan = null;
      else if (this.diveLook && !this.diveLook.hand) this.diveLook = null;
      else if (this.holoDrag && !this.holoDrag.hand) {
        this.holoDrag = null;
        this.holo?.release();
      } else if (this.stroke && !this.penHand) this.commitStroke();
    };
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      if (get().dive && this.dive) {
        // scroll / trackpad pinch: a flick deeper or back out that coasts
        this.dive.impulse(-e.deltaY * (e.ctrlKey ? 0.008 : 0.0015));
        return;
      }
      if (get().holo && this.holo) {
        this.setHoloScale(this.holo.scale * Math.exp(-e.deltaY * 0.002));
        return;
      }
      if (e.ctrlKey) {
        // trackpad pinch / ctrl+wheel: zoom around the cursor
        const [wx, wy] = screenToWorld(this.view, e.clientX, e.clientY);
        const scale = Math.min(Math.max(this.view.scale * Math.exp(-e.deltaY * 0.01), 0.1), 12);
        this.setView({ x: e.clientX - wx * scale, y: e.clientY - wy * scale, scale });
      } else {
        this.setView({ ...this.view, x: this.view.x - e.deltaX, y: this.view.y - e.deltaY });
      }
    };
    const key = (e: KeyboardEvent) => {
      if (e.code === 'Space' && !(e.target instanceof HTMLInputElement)) this.spaceDown = e.type === 'keydown';
    };
    c.addEventListener('pointerdown', down);
    c.addEventListener('pointermove', move);
    c.addEventListener('pointerup', up);
    c.addEventListener('pointercancel', up);
    c.addEventListener('wheel', wheel, { passive: false });
    addEventListener('keydown', key);
    addEventListener('keyup', key);
    this.disposers.push(() => {
      removeEventListener('keydown', key);
      removeEventListener('keyup', key);
    });
  }

  // ───────────────────────────── rendering ─────────────────────────────

  private setWorldTransform(ctx: CanvasRenderingContext2D) {
    const k = this.dpr * this.view.scale;
    ctx.setTransform(k, 0, 0, k, this.dpr * this.view.x, this.dpr * this.view.y);
  }

  private renderLayer() {
    const x = this.layerCtx;
    x.setTransform(1, 0, 0, 1, 0, 0);
    x.clearRect(0, 0, this.layer.width, this.layer.height);
    this.setWorldTransform(x);
    for (const s of this.doc.strokes) drawStroke(x, s, this.dpr * this.view.scale);
    this.layerDirty = false;
  }

  private frame = (now: number) => {
    this.raf = requestAnimationFrame(this.frame);
    const dt = Math.min((now - (this.lastFrame || now)) / 1000, 0.1);
    this.lastFrame = now;
    if (dt > 0) this.fps += (1 / dt - this.fps) * 0.05;
    this.stepViewAnim(dt);
    this.updateSound(dt);

    const s = get();
    const ctx = this.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = BG;
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);

    // camera, mirrored like a selfie (the dive worlds are opaque)
    const v = this.video;
    if (!s.dive && s.useCamera && v.readyState >= 2 && s.cameraOpacity > 0) {
      const r = coverRect(v.videoWidth, v.videoHeight, this.W, this.H);
      ctx.setTransform(-this.dpr, 0, 0, this.dpr, this.dpr * (r.x + r.w), this.dpr * r.y);
      ctx.globalAlpha = s.cameraOpacity;
      ctx.drawImage(v, 0, 0, r.w, r.h);
      ctx.globalAlpha = 1;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
    }

    if (s.dive && this.dive?.canvas) {
      this.dive.render(dt);
      sfx.diveSpeed(this.dive.speed);
      ctx.drawImage(this.dive.canvas, 0, 0, this.canvas.width, this.canvas.height);
      const caption = this.dive.caption;
      if (caption !== s.diveCaption) set({ diveCaption: caption });
    } else if (s.holo && this.holo) {
      this.holo.render(dt);
      sfx.holoMotion(this.holo.spinSpeed);
      ctx.drawImage(this.holo.canvas, 0, 0, this.canvas.width, this.canvas.height);
    } else if (s.replaying) {
      const t = (now - this.replayStart) * 1.6;
      const { visible, total } = replayAt(this.doc.strokes, t);
      this.drawStrokesOn(visible, null);
      if (t > total) this.stopReplay();
    } else {
      if (this.layerDirty) this.renderLayer();
      if (this.stroke) this.drawStrokesOn(null, this.stroke);
      else ctx.drawImage(this.layer, 0, 0);
    }

    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this.drawHands(now);
    if (s.debug) this.drawDebug();
  };

  /** Pen speed → drawing hum / eraser swoosh. Smoothed: hand tracking updates slower than the screen. */
  private updateSound(dt: number) {
    const s = this.stroke;
    if (!s) {
      if (this.soundPos) {
        this.soundPos = null;
        this.soundSpeed = 0;
        sfx.drawSpeed(0);
        sfx.eraseSpeed(0);
      }
      return;
    }
    const p = s.points[s.points.length - 1];
    const sp: XY = [p.x * this.view.scale + this.view.x, p.y * this.view.scale + this.view.y];
    const raw = this.soundPos && dt > 0 ? Math.hypot(sp[0] - this.soundPos[0], sp[1] - this.soundPos[1]) / dt : 0;
    this.soundPos = sp;
    this.soundSpeed += (raw - this.soundSpeed) * 0.25;
    if (s.brush === 'eraser') sfx.eraseSpeed(this.soundSpeed);
    else sfx.drawSpeed(this.soundSpeed);
  }

  /** Composite (layer or given strokes) + live stroke through the scratch canvas, so a live eraser only erases ink. */
  private drawStrokesOn(strokes: Stroke[] | null, liveStroke: Stroke | null) {
    const x = this.liveCtx;
    x.setTransform(1, 0, 0, 1, 0, 0);
    x.clearRect(0, 0, this.live.width, this.live.height);
    if (strokes) {
      this.setWorldTransform(x);
      for (const s of strokes) drawStroke(x, s, this.dpr * this.view.scale, true);
    } else {
      if (this.layerDirty) this.renderLayer();
      x.drawImage(this.layer, 0, 0);
    }
    if (liveStroke) {
      this.setWorldTransform(x);
      drawStroke(x, liveStroke, this.dpr * this.view.scale, true);
    }
    this.ctx.drawImage(this.live, 0, 0);
  }

  private drawHands(now: number) {
    const ctx = this.ctx;
    const s = get();
    const th = sensitivityToThresholds(s.sensitivity, s.grip);
    for (const h of this.hands) {
      if (h.pts.length < 21) continue;
      if (s.showSkeleton) {
        ctx.strokeStyle = 'rgba(255,255,255,0.22)';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        for (const c of CONNECTIONS) {
          ctx.moveTo(...h.pts[c.start]);
          ctx.lineTo(...h.pts[c.end]);
        }
        ctx.stroke();
        ctx.fillStyle = 'rgba(255,255,255,0.5)';
        for (const p of h.pts) {
          ctx.beginPath();
          ctx.arc(p[0], p[1], 2, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      if (h.palm.erasing) {
        const [px, py] = h.palm.pos;
        ctx.setLineDash([6, 6]);
        ctx.strokeStyle = '#fff';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(px, py, h.palm.r, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.font = '26px system-ui';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('🧽', px, py);
        ctx.textAlign = 'start';
        ctx.textBaseline = 'alphabetic';
        continue;
      }

      const [x, y] = h.pos;
      const ink = s.brush === 'eraser' ? '#ffffff' : s.rainbow ? '#ff6bcb' : s.color;
      const size = s.brush === 'eraser' ? s.size * 3 : s.size;
      const r = Math.max(size / 2, 3);
      const drawing = h.pen.pinched && !h.consumed;

      if (drawing) {
        ctx.fillStyle = ink;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
      } else {
        // approach ring: tightens as the fingers close, so you feel the "click" coming
        const k = Math.min(Math.max((th.release + 0.25 - h.ratio) / (th.release + 0.25 - th.engage), 0), 1);
        ctx.strokeStyle = ink;
        ctx.globalAlpha = 0.5 + 0.5 * k;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(x, y, r + 22 * (1 - k), 0, Math.PI * 2);
        ctx.stroke();
        ctx.globalAlpha = 1;
        ctx.fillStyle = ink;
        ctx.beginPath();
        ctx.arc(x, y, 2.5, 0, Math.PI * 2);
        ctx.fill();
        if (!h.hoverEl) {
          ctx.font = '20px system-ui';
          ctx.fillText('👻', x + r + 10, y - r - 6);
        }
      }

      // click pulse
      const pt = (now - h.pulseAt) / 320;
      if (pt < 1 && !reducedMotion()) {
        ctx.strokeStyle = ink;
        ctx.globalAlpha = 1 - pt;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(x, y, r + 30 * pt, 0, Math.PI * 2);
        ctx.stroke();
        ctx.globalAlpha = 1;
      }

      // hold-gesture progress ring around the palm
      if (h.hold && !h.hold.fired) {
        const k = Math.min((now - h.hold.since) / HOLD_MS, 1);
        const [px, py] = h.pts[9];
        ctx.strokeStyle = '#fff';
        ctx.lineWidth = 4;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.arc(px, py, 38, -Math.PI / 2, -Math.PI / 2 + k * Math.PI * 2);
        ctx.stroke();
        ctx.font = '26px system-ui';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(HOLD_ACTIONS[h.hold.name].label.split(' ')[0], px, py);
        ctx.textAlign = 'start';
        ctx.textBaseline = 'alphabetic';
      }
    }
  }

  private drawDebug() {
    const ctx = this.ctx;
    const lines = [
      `render ${this.fps.toFixed(0)} fps`,
      `detect ${this.detectMs.toFixed(1)} ms`,
      ...this.hands.map((h, i) => `hand ${i}: grip ${h.ratio.toFixed(2)} ${h.pen.pinched ? '●' : '○'} pinch ${h.pinchR.toFixed(2)} ${h.pinch.pinched ? '●' : '○'} fingers ${h.palm.fingers} ${h.gesture?.name ?? ''}`),
      `zoom ${this.view.scale.toFixed(2)}×  strokes ${this.doc.strokes.length}`,
    ];
    ctx.font = '12px ui-monospace, monospace';
    ctx.fillStyle = 'rgba(0,0,0,0.5)';
    ctx.fillRect(12, this.H - 24 - lines.length * 16, 360, lines.length * 16 + 12);
    ctx.fillStyle = '#7cf7d4';
    lines.forEach((l, i) => ctx.fillText(l, 20, this.H - 16 - (lines.length - 1 - i) * 16));
  }
}

const HOLD_ACTIONS: Record<string, { label: string; run: (e: Engine) => void }> = {
  Victory: { label: '✌️ Home', run: (e) => e.resetView() },
  ILoveYou: {
    label: '🤟 Rainbow',
    run: () => {
      set({ rainbow: !get().rainbow });
      sfx.rainbow();
    },
  },
};

/** glass-harp note pitched by the element's horizontal position */
export function hoverSound(el: Element) {
  const r = el.getBoundingClientRect();
  sfx.hover((r.left + r.width / 2) / innerWidth);
}

function download(blob: Blob, name: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

const stamp = () => new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
