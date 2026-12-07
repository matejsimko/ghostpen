import * as THREE from 'three';
import { symmetryTransforms, type Stroke } from './strokes';

/**
 * "Lift off": your drawing becomes glowing 3D neon tubes, one depth layer per
 * stroke, floating over a hologram projector. Drag (pinch or mouse) to spin,
 * it keeps spinning with momentum; two hands / wheel to scale.
 */
export class Holo {
  canvas: HTMLCanvasElement;
  scale = 1;
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(40, 1, 0.1, 100);
  private art = new THREE.Group();
  /** free trackball orientation: no Euler angles, so no gimbal lock and no clamp; any side can face you */
  private orient = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.2, -0.5, 0));
  /** angular velocity around the screen's X and Y axes (rad/s), for momentum */
  private velX = 0;
  private velY = 0;
  /** total hand/momentum-driven rotation, for the 30° detent clicks */
  private travel = 0;
  onDetent: ((n: number) => void) | null = null;
  private dragging = false;
  private lastDrag = 0;
  private idleSince = 0;
  private time = 0;

  constructor(private reducedMotion: boolean) {
    this.renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true });
    this.renderer.setClearColor(0x000000, 0);
    this.canvas = this.renderer.domElement;
    this.camera.position.set(0, 0.3, 6.5);
    this.camera.lookAt(0, 0, 0);
    this.scene.add(this.art);

    const projector = new THREE.Group();
    projector.position.y = -1.75;
    const grid = new THREE.PolarGridHelper(2.2, 12, 5, 64, 0x5ab8ff, 0x5ab8ff);
    (grid.material as THREE.Material).transparent = true;
    (grid.material as THREE.Material).opacity = 0.25;
    projector.add(grid);
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(2.15, 2.25, 96),
      new THREE.MeshBasicMaterial({ color: 0x7cf7d4, transparent: true, opacity: 0.6, side: THREE.DoubleSide, blending: THREE.AdditiveBlending }),
    );
    ring.rotation.x = -Math.PI / 2;
    projector.add(ring);
    const beam = new THREE.Mesh(
      new THREE.CylinderGeometry(2.2, 1.2, 4.2, 64, 1, true),
      new THREE.MeshBasicMaterial({ color: 0x5ab8ff, transparent: true, opacity: 0.03, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false }),
    );
    beam.position.y = 2.1;
    projector.add(beam);
    this.scene.add(projector);
  }

  resize(w: number, h: number, dpr: number) {
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  setStrokes(strokes: Stroke[]) {
    this.clearArt();
    const ink = strokes.filter((s) => s.brush !== 'eraser' && s.points.length);
    if (!ink.length) return;

    // expand symmetry copies into plain point lists
    const paths: { s: Stroke; pts: DOMPoint[] }[] = [];
    for (const s of ink)
      for (const m of symmetryTransforms(s)) paths.push({ s, pts: s.points.map((p) => m.transformPoint(new DOMPoint(p.x, p.y))) });

    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const { pts } of paths)
      for (const p of pts) {
        x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y);
        x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y);
      }
    const k = 2.8 / Math.max(x1 - x0, y1 - y0, 1);
    const cx = (x0 + x1) / 2;
    const cy = (y0 + y1) / 2;
    const depth = Math.min(0.18, 1.6 / ink.length);
    const strokeIndex = new Map(ink.map((s, i) => [s, i]));

    for (const { s, pts } of paths) {
      const z = (strokeIndex.get(s)! - (ink.length - 1) / 2) * depth;
      // drop points closer than ~1% of the art size: tubes stay smooth and light
      const minStep = 0.035 / k;
      const kept: THREE.Vector3[] = [];
      let last: DOMPoint | null = null;
      for (const p of pts) {
        if (last && Math.hypot(p.x - last.x, p.y - last.y) < minStep) continue;
        kept.push(new THREE.Vector3((p.x - cx) * k, -(p.y - cy) * k, z));
        last = p;
      }
      const radius = Math.max(s.size * k * 0.42, 0.01);
      const color = new THREE.Color(s.color);
      if (kept.length < 2) {
        const dot = new THREE.Mesh(new THREE.SphereGeometry(radius * 1.4, 16, 12), new THREE.MeshBasicMaterial({ color }));
        dot.position.copy(kept[0]);
        this.art.add(dot);
        continue;
      }
      const curve = new THREE.CatmullRomCurve3(kept);
      const segs = Math.min(Math.max(kept.length * 3, 8), 900);
      const core = new THREE.TubeGeometry(curve, segs, radius, 8, false);
      const glow = new THREE.TubeGeometry(curve, segs, radius * 2.6, 8, false);
      if (s.rainbow) {
        paintRainbow(core, segs, 8);
        paintRainbow(glow, segs, 8);
      }
      const vc = s.rainbow;
      this.art.add(
        new THREE.Mesh(core, new THREE.MeshBasicMaterial({ color: vc ? 0xffffff : color, vertexColors: vc })),
        new THREE.Mesh(
          glow,
          new THREE.MeshBasicMaterial({
            color: vc ? 0xffffff : color,
            vertexColors: vc,
            transparent: true,
            opacity: 0.16,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
          }),
        ),
      );
    }
  }

  grab() {
    this.dragging = true;
    this.velX = this.velY = 0;
    this.lastDrag = performance.now();
  }

  drag(dx: number, dy: number) {
    const now = performance.now();
    const dt = Math.max((now - this.lastDrag) / 1000, 1 / 120);
    this.lastDrag = now;
    const rx = dy * 0.008;
    const ry = dx * 0.008;
    this.spin(rx, ry);
    // smoothed angular velocity, handed to the momentum spin on release
    this.velY += (ry / dt - this.velY) * 0.5;
    this.velX += (rx / dt - this.velX) * 0.5;
  }

  /** Angular speed (rad/s) from hand drag or momentum, not the idle auto-spin. */
  get spinSpeed() {
    return Math.hypot(this.velX, this.velY);
  }

  /** Rotate around the *screen* axes (world X/Y, camera looks down -Z): drag up always tips the top away from you. */
  private spin(rx: number, ry: number, driven = true) {
    if (driven) {
      const before = Math.floor(this.travel / DETENT);
      this.travel += Math.hypot(rx, ry);
      const after = Math.floor(this.travel / DETENT);
      if (after !== before) this.onDetent?.(after);
    }
    if (rx) this.orient.premultiply(new THREE.Quaternion().setFromAxisAngle(X_AXIS, rx));
    if (ry) this.orient.premultiply(new THREE.Quaternion().setFromAxisAngle(Y_AXIS, ry));
    this.orient.normalize();
  }

  release() {
    this.dragging = false;
    // a hand that stopped before letting go should not fling
    if (performance.now() - this.lastDrag > 80) this.velX = this.velY = 0;
    this.idleSince = performance.now();
  }

  render(dt: number) {
    this.time += dt;
    if (this.dragging && performance.now() - this.lastDrag > 60) {
      // holding still mid-drag: let the measured speed settle to zero
      const settle = Math.pow(0.001, dt);
      this.velX *= settle;
      this.velY *= settle;
    }
    if (!this.dragging) {
      this.spin(this.velX * dt, this.velY * dt);
      const decay = Math.pow(0.08, dt);
      this.velY *= decay;
      this.velX *= decay;
      if (!this.reducedMotion && performance.now() - this.idleSince > 1500) this.spin(0, 0.3 * dt, false);
    }
    this.art.quaternion.copy(this.orient);
    const bob = this.reducedMotion ? 0 : Math.sin(this.time * 1.4) * 0.06;
    this.art.position.y = 0.25 + bob;
    this.art.scale.setScalar(this.scale);
    this.renderer.render(this.scene, this.camera);
  }

  private clearArt() {
    for (const m of this.art.children as THREE.Mesh[]) {
      m.geometry.dispose();
      (m.material as THREE.Material).dispose();
    }
    this.art.clear();
  }

  dispose() {
    this.clearArt();
    this.renderer.dispose();
  }
}

const DETENT = Math.PI / 6;
const X_AXIS = new THREE.Vector3(1, 0, 0);
const Y_AXIS = new THREE.Vector3(0, 1, 0);

function paintRainbow(g: THREE.TubeGeometry, segs: number, radial: number) {
  const colors = new Float32Array(g.attributes.position.count * 3);
  const c = new THREE.Color();
  for (let i = 0; i <= segs; i++) {
    c.setHSL((i / segs) * 0.85, 1, 0.65);
    for (let j = 0; j <= radial; j++) c.toArray(colors, (i * (radial + 1) + j) * 3);
  }
  g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
}
