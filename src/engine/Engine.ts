import { GestureRecognizer } from '@mediapipe/tasks-vision';
import { get, set, toast, toggleEraser, type Status } from '../store';
import { coverRect, grabView, landmarkToScreen, screenToWorld, type View } from './geometry';
import { OneEuro2D, smoothnessToCutoff } from './oneEuro';
import { PinchDetector, pinchRatio, sensitivityToThresholds, trimReleaseTail } from './pinch';
import { Doc, drawStroke, replayAt, type Pt, type Stroke } from './strokes';
import { createRecognizer, openCamera, runOnFrames, type TrackResult } from './tracker';
import type { Holo } from './holo';

type XY = [number, number];

interface Hand {
  filter: OneEuro2D;
  pinch: PinchDetector;
  /** filtered pinch point (midpoint of thumb + index tips), screen px */
  pos: XY;
  /** all 21 landmarks in screen px (unfiltered, for the skeleton) */
  pts: XY[];
  ratio: number;
  lastSeen: number;
  gesture: { name: string; score: number } | null;
  hold: { name: string; since: number; fired: boolean } | null;
  /** this pinch was used for a UI tap or a grab: don't draw with it */
  consumed: boolean;
  pulseAt: number;
  hoverEl: HTMLElement | null;
}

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
  private grab: { a: Hand; b: Hand; a0: XY; b0: XY; view0: View; holoScale0: number } | null = null;
  private holoDrag: { hand: Hand | null; last: XY } | null = null;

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
  private spaceDown = false;
  private pan: { x: number; y: number; view0: View } | null = null;
  private disposers: (() => void)[] = [];
  private disposed = false;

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
    const th = sensitivityToThresholds(s.sensitivity);

    const seen = new Set<Hand>();
    r.landmarks.forEach((lm, i) => {
      const pts = lm.map((p) => landmarkToScreen(p.x, p.y, rect, true));
      const h = this.matchHand(pts[0], seen);
      seen.add(h);
      h.pts = pts;
      h.lastSeen = now;
      h.filter.setParams(cutoff, 0.012);
      h.pinch.th = th;
      const mx = (pts[4][0] + pts[8][0]) / 2;
      const my = (pts[4][1] + pts[8][1]) / 2;
      h.pos = h.filter.filter(mx, my, now / 1000);
      h.ratio = pinchRatio(r.worldLandmarks[i]);
      const g = r.gestures[i]?.[0];
      h.gesture = g ? { name: g.categoryName, score: g.score } : null;

      const ev = h.pinch.update(h.ratio);
      if (ev === 'down') this.pinchDown(h, now);
      else if (ev === 'up') this.pinchUp(h);
      else if (h.pinch.pinched) this.pinchMove(h, now);
      if (!h.pinch.pinched) this.updateHold(h, now);
    });

    // hands that vanished: release after a short grace period (tracking blips)
    this.hands = this.hands.filter((h) => {
      if (seen.has(h) || now - h.lastSeen < 150) return true;
      if (h.pinch.pinched) this.pinchUp(h);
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
      pos: wrist,
      pts: [wrist],
      ratio: 1,
      lastSeen: 0,
      gesture: null,
      hold: null,
      consumed: false,
      pulseAt: 0,
      hoverEl: null,
    };
    this.hands.push(h);
    return h;
  }

  private airTarget(p: XY): HTMLElement | null {
    const el = document.elementFromPoint(p[0], p[1]);
    return (el?.closest('[data-airtap]') as HTMLElement | null) ?? null;
  }

  private pinchDown(h: Hand, now: number) {
    h.pulseAt = now;
    h.consumed = false;
    const target = this.airTarget(h.pos);
    if (target) {
      h.consumed = true;
      target.click();
      target.classList.add('air-press');
      setTimeout(() => target.classList.remove('air-press'), 180);
      return;
    }
    const other = this.hands.find((o) => o !== h && o.pinch.pinched && !o.consumed);
    if (other) {
      // second hand joined: it's a grab, not a stroke
      if (this.penHand === other && this.stroke) {
        const age = now - this.stroke.points[0].t;
        if (age < 300) this.stroke = null;
        else this.commitStroke();
        this.penHand = null;
      }
      if (this.holoDrag) this.holoDrag = null;
      this.grab = {
        a: other,
        b: h,
        a0: [...other.pos],
        b0: [...h.pos],
        view0: { ...this.view },
        holoScale0: this.holo?.scale ?? 1,
      };
      other.consumed = h.consumed = true;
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

  private pinchMove(h: Hand, now: number) {
    if (this.penHand === h && this.stroke) this.addPoint(h.pos, now, 0.5, h.ratio);
    else if (this.holoDrag?.hand === h) {
      this.holo?.drag(h.pos[0] - this.holoDrag.last[0], h.pos[1] - this.holoDrag.last[1]);
      this.holoDrag.last = [...h.pos];
    }
  }

  private pinchUp(h: Hand) {
    if (this.grab && (this.grab.a === h || this.grab.b === h)) {
      this.grab = null;
      this.layerDirty = true;
    }
    if (this.penHand === h) {
      this.commitStroke(sensitivityToThresholds(get().sensitivity).engage);
      this.penHand = null;
    }
    if (this.holoDrag?.hand === h) {
      this.holoDrag = null;
      this.holo?.release();
    }
    h.consumed = false;
  }

  private updateGrab() {
    const g = this.grab!;
    if (get().holo && this.holo) {
      const d0 = Math.hypot(g.a0[0] - g.b0[0], g.a0[1] - g.b0[1]);
      const d = Math.hypot(g.a.pos[0] - g.b.pos[0], g.a.pos[1] - g.b.pos[1]);
      this.holo.scale = Math.min(Math.max((g.holoScale0 * d) / Math.max(d0, 1), 0.3), 4);
      return;
    }
    this.view = grabView(g.view0, g.a0, g.b0, g.a.pos, g.b.pos);
    this.layerDirty = true;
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
    h.hoverEl?.classList.remove('air-hover');
    h.hoverEl = el;
    el?.classList.add('air-hover');
  }

  private updateHover() {
    for (const h of this.hands) this.setHover(h, h.pinch.pinched ? null : this.airTarget(h.pos));
  }

  private syncStatus() {
    let status: Status;
    if (this.grab) status = 'grab';
    else if (this.stroke || this.holoDrag) status = 'drawing';
    else if (this.hands.length) status = 'hover';
    else status = 'no-hand';
    if (get().status !== status) set({ status });
  }

  // ───────────────────────────── strokes ─────────────────────────────

  private beginStroke(p: XY, t: number, pressure: number, isPen: boolean, ratio?: number) {
    const s = get();
    const [cx, cy] = screenToWorld(this.view, this.W / 2, this.H / 2);
    this.stroke = {
      brush: s.brush,
      color: s.color,
      rainbow: s.rainbow && s.brush !== 'eraser',
      size: s.brush === 'eraser' ? s.size * 3 : s.size,
      symmetry: s.symmetry,
      cx,
      cy,
      pressure: isPen,
      points: [],
    };
    this.addPoint(p, t, pressure, ratio, true);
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
    if (this.doc.undo()) this.afterDocChange();
  }

  redo() {
    if (this.doc.redo()) this.afterDocChange();
  }

  clear() {
    if (!this.doc.strokes.length) return;
    this.doc.clear();
    this.afterDocChange();
    toast('🧹 Wiped. 👎 brings it back');
  }

  resetView() {
    this.view = { x: 0, y: 0, scale: 1 };
    this.layerDirty = true;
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
      const type = rec.mimeType || 'video/webm';
      download(new Blob(chunks, { type }), `ghostpen-${stamp()}.${type.includes('mp4') ? 'mp4' : 'webm'}`);
      toast('🎬 Video saved');
    };
    rec.start(250);
    this.recorder = rec;
    set({ recording: true });
  }

  async setHolo(on: boolean) {
    if (on && !this.doc.strokes.length) return toast('Draw something to lift off ✨');
    if (on && !this.holo) {
      const { Holo } = await import('./holo');
      this.holo = new Holo(reducedMotion());
      this.holo.resize(this.W, this.H, this.dpr);
    }
    if (on) this.holo!.setStrokes(this.doc.strokes);
    if (this.stroke) this.commitStroke();
    set({ holo: on, replaying: false });
    this.layerDirty = true;
  }

  // ───────────────────────────── mouse / trackpad / pen ─────────────────────────────

  private bindPointer() {
    const c = this.canvas;
    const pos = (e: PointerEvent | WheelEvent): XY => [e.clientX, e.clientY];
    const down = (e: PointerEvent) => {
      if (e.button === 1 || (e.button === 0 && this.spaceDown)) {
        this.pan = { x: e.clientX, y: e.clientY, view0: { ...this.view } };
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
        this.view = { ...this.pan.view0, x: this.pan.view0.x + e.clientX - this.pan.x, y: this.pan.view0.y + e.clientY - this.pan.y };
        this.layerDirty = true;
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
      else if (this.holoDrag && !this.holoDrag.hand) {
        this.holoDrag = null;
        this.holo?.release();
      } else if (this.stroke && !this.penHand) this.commitStroke();
    };
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      if (get().holo && this.holo) {
        this.holo.scale = Math.min(Math.max(this.holo.scale * Math.exp(-e.deltaY * 0.002), 0.3), 4);
        return;
      }
      if (e.ctrlKey) {
        // trackpad pinch / ctrl+wheel: zoom around the cursor
        const [wx, wy] = screenToWorld(this.view, e.clientX, e.clientY);
        const scale = Math.min(Math.max(this.view.scale * Math.exp(-e.deltaY * 0.01), 0.1), 12);
        this.view = { x: e.clientX - wx * scale, y: e.clientY - wy * scale, scale };
      } else {
        this.view = { ...this.view, x: this.view.x - e.deltaX, y: this.view.y - e.deltaY };
      }
      this.layerDirty = true;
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

    const s = get();
    const ctx = this.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = BG;
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);

    // camera, mirrored like a selfie
    const v = this.video;
    if (s.useCamera && v.readyState >= 2 && s.cameraOpacity > 0) {
      const r = coverRect(v.videoWidth, v.videoHeight, this.W, this.H);
      ctx.setTransform(-this.dpr, 0, 0, this.dpr, this.dpr * (r.x + r.w), this.dpr * r.y);
      ctx.globalAlpha = s.cameraOpacity;
      ctx.drawImage(v, 0, 0, r.w, r.h);
      ctx.globalAlpha = 1;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
    }

    if (s.holo && this.holo) {
      this.holo.render(dt);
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
    const th = sensitivityToThresholds(s.sensitivity);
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

      const [x, y] = h.pos;
      const ink = s.brush === 'eraser' ? '#ffffff' : s.rainbow ? '#ff6bcb' : s.color;
      const size = s.brush === 'eraser' ? s.size * 3 : s.size;
      const r = Math.max((size * this.view.scale) / 2, 3);
      const drawing = h.pinch.pinched && !h.consumed;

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
      ...this.hands.map((h, i) => `hand ${i}: pinch ${h.ratio.toFixed(2)} ${h.pinch.pinched ? '●' : '○'} ${h.gesture?.name ?? ''}`),
      `zoom ${this.view.scale.toFixed(2)}×  strokes ${this.doc.strokes.length}`,
    ];
    ctx.font = '12px ui-monospace, monospace';
    ctx.fillStyle = 'rgba(0,0,0,0.5)';
    ctx.fillRect(12, this.H - 24 - lines.length * 16, 260, lines.length * 16 + 12);
    ctx.fillStyle = '#7cf7d4';
    lines.forEach((l, i) => ctx.fillText(l, 20, this.H - 16 - (lines.length - 1 - i) * 16));
  }
}

const HOLD_ACTIONS: Record<string, { label: string; run: (e: Engine) => void }> = {
  Thumb_Down: { label: '👎 Undo', run: (e) => e.undo() },
  Thumb_Up: { label: '👍 Redo', run: (e) => e.redo() },
  Victory: { label: '✌️ Eraser', run: () => toggleEraser() },
  ILoveYou: { label: '🤟 Rainbow', run: () => set({ rainbow: !get().rainbow }) },
};

function download(blob: Blob, name: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

const stamp = () => new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
