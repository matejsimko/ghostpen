import * as THREE from 'three';

export type WorldId = 'museum' | 'droste' | 'painting' | 'fractal' | 'candy';

export interface DiveState {
  /** depth in "levels": every +1 is one full picture-in-picture step; unbounded both ways */
  z: number;
  /** -1..1 look offset (hand / mouse drag) */
  look: { x: number; y: number };
  time: number;
  video: HTMLVideoElement;
  /** Droste only: live camera or a painting */
  drosteSource: 'camera' | 'art';
  /** Droste only: which painting when the source is art */
  artIndex: number;
}

export interface World {
  /** what to draw on screen after render() */
  readonly canvas: HTMLCanvasElement;
  /** device-pixel cap for GL worlds: heavy shaders render at a lower resolution */
  readonly pixelRatio?: number;
  render(s: DiveState, dt: number): void;
  resize(w: number, h: number, dpr: number): void;
  caption(s: DiveState): string;
  dispose(): void;
}

/** levels per second when nobody touches anything */
const AUTO: Record<WorldId, number> = { museum: 0.06, droste: 0.07, painting: 0.05, fractal: 0.08, candy: 0.07 };
/** fastest dive / climb, levels per second */
const MAX_SPEED = 1.5;

/**
 * "∞ Dive": endless zoom worlds. Owns the depth (z) with momentum, the look
 * offset, and one shared WebGL renderer for the GL worlds.
 */
export class Dive {
  id: WorldId = 'fractal';
  world: World | null = null;
  auto = true;
  /** level changed (crossed a frame/portal): +1 deeper, -1 back out */
  onLevel: ((level: number, dir: number) => void) | null = null;

  private state: DiveState;
  /** levels/s */
  private vz = 0;
  private held = false;
  private lastPush = 0;
  private lookTarget = { x: 0, y: 0 };
  private lookIdle = 0;
  private home: { v: number } | null = null;
  private renderer: THREE.WebGLRenderer | null = null;
  private W = 1;
  private H = 1;
  private dpr = 1;
  private loading = 0;

  constructor(
    video: HTMLVideoElement,
    private reducedMotion: boolean,
  ) {
    this.state = { z: 0, look: { x: 0, y: 0 }, time: 0, video, drosteSource: 'camera', artIndex: 0 };
  }

  get z() {
    return this.state.z;
  }
  get level() {
    return Math.floor(this.state.z);
  }
  /** |levels/s|, for the wind sound */
  get speed() {
    return Math.abs(this.vz);
  }
  get caption() {
    return this.world?.caption(this.state) ?? '';
  }
  get canvas() {
    return this.world?.canvas ?? null;
  }
  get drosteSource() {
    return this.state.drosteSource;
  }

  gl(): THREE.WebGLRenderer {
    if (!this.renderer) {
      this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
      this.renderer.setClearColor(0x07050f, 1);
    }
    return this.renderer;
  }

  async setWorld(id: WorldId) {
    const ticket = ++this.loading;
    let world: World;
    if (id === 'fractal') world = new (await import('./fractal')).Fractal(this.gl());
    else if (id === 'droste') world = new (await import('./droste')).Droste(this.gl());
    else if (id === 'candy') world = new (await import('./candy')).Candy(this.gl());
    else if (id === 'painting') world = new (await import('./painting')).PaintingDive();
    else world = new (await import('./museum')).Museum(this.gl());
    if (ticket !== this.loading) return world.dispose();
    this.world?.dispose();
    this.world = world;
    this.id = id;
    this.state.z = 0;
    this.vz = 0;
    this.home = null;
    this.resizeWorld();
  }

  setDrosteSource(src: 'camera' | 'art') {
    if (src === 'art' && this.state.drosteSource === 'art') this.state.artIndex++;
    this.state.drosteSource = src;
  }

  resize(w: number, h: number, dpr: number) {
    this.W = w;
    this.H = h;
    this.dpr = dpr;
    this.resizeWorld();
  }

  private resizeWorld() {
    if (!this.world) return;
    const pr = Math.min(this.dpr, this.world.pixelRatio ?? this.dpr);
    if (this.renderer) {
      this.renderer.setPixelRatio(pr);
      this.renderer.setSize(this.W, this.H, false);
    }
    this.world.resize(this.W, this.H, pr);
  }

  /** direct manipulation (two-hand pinch): move z by dz now, remember the speed for momentum */
  push(dz: number) {
    const now = performance.now();
    const dt = Math.max((now - this.lastPush) / 1000, 1 / 120);
    this.lastPush = now;
    this.held = true;
    this.home = null;
    this.move(dz);
    this.vz += (Math.max(Math.min(dz / dt, MAX_SPEED), -MAX_SPEED) - this.vz) * 0.4;
  }

  release() {
    this.held = false;
    if (performance.now() - this.lastPush > 100) this.vz = 0;
  }

  /** wheel / trackpad: a flick that coasts */
  impulse(dv: number) {
    this.home = null;
    this.vz = Math.max(Math.min(this.vz + dv, MAX_SPEED), -MAX_SPEED);
  }

  /** drag to look around, in screen px */
  lookBy(dx: number, dy: number) {
    const k = 2.4 / Math.max(this.W, this.H);
    this.lookTarget.x = clamp(this.lookTarget.x + dx * k, -1, 1);
    this.lookTarget.y = clamp(this.lookTarget.y + dy * k, -1, 1);
    this.lookIdle = 0;
  }

  /** ✌️: fly back to the surface on a spring */
  goHome() {
    this.home = { v: 0 };
    this.held = false;
  }

  render(dt: number) {
    const s = this.state;
    s.time += dt;
    if (this.home) {
      // critically damped spring on z (1.4 s response), so you see all the levels fly past
      const w = (2 * Math.PI) / 1.4;
      const h = this.home;
      h.v += (-w * w * s.z - 2 * w * h.v) * dt;
      this.move(h.v * dt);
      this.vz = h.v;
      if (Math.abs(s.z) < 0.002 && Math.abs(h.v) < 0.01) {
        this.move(-s.z);
        this.home = null;
        this.vz = 0;
      }
    } else if (!this.held) {
      const target = this.auto && !this.reducedMotion ? AUTO[this.id] : 0;
      this.vz += (target - this.vz) * (1 - Math.exp(-dt * 2));
      this.move(this.vz * dt);
    } else if (performance.now() - this.lastPush > 60) {
      this.vz *= Math.pow(0.001, dt); // holding still: no fling on release
    }
    // look: follows the drag with light smoothing, drifts home after 4 s untouched
    this.lookIdle += dt;
    if (this.lookIdle > 4) {
      const k = 1 - Math.exp(-dt * 0.8);
      this.lookTarget.x -= this.lookTarget.x * k;
      this.lookTarget.y -= this.lookTarget.y * k;
    }
    const k = 1 - Math.exp(-dt * 10);
    s.look.x += (this.lookTarget.x - s.look.x) * k;
    s.look.y += (this.lookTarget.y - s.look.y) * k;
    this.world?.render(s, dt);
  }

  private move(dz: number) {
    const before = Math.floor(this.state.z);
    this.state.z += dz;
    const after = Math.floor(this.state.z);
    if (after !== before) this.onLevel?.(after, Math.sign(after - before));
  }

  dispose() {
    this.loading++;
    this.world?.dispose();
    this.world = null;
    this.renderer?.dispose();
    this.renderer?.forceContextLoss();
    this.renderer = null;
  }
}

export const clamp = (v: number, a: number, b: number) => Math.min(Math.max(v, a), b);

/** Fullscreen-quad helper for the shader worlds. */
export class ShaderQuad {
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  readonly material: THREE.ShaderMaterial;

  constructor(fragmentShader: string, uniforms: Record<string, THREE.IUniform>) {
    this.material = new THREE.ShaderMaterial({
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader,
      uniforms: { uRes: { value: new THREE.Vector2(1, 1) }, uZ: { value: 0 }, uTime: { value: 0 }, uLook: { value: new THREE.Vector2() }, ...uniforms },
      depthTest: false,
      depthWrite: false,
    });
    this.scene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.material));
  }

  update(s: DiveState) {
    const u = this.material.uniforms;
    u.uZ.value = s.z;
    u.uTime.value = s.time;
    u.uLook.value.set(s.look.x, s.look.y);
  }

  resize(w: number, h: number) {
    this.material.uniforms.uRes.value.set(w, h);
  }

  dispose() {
    this.material.dispose();
    (this.scene.children[0] as THREE.Mesh).geometry.dispose();
  }
}
