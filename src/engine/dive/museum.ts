import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { MODELS, PAINTINGS, mod } from './art';
import type { DiveState, World } from './Dive';

// one gallery room, in its own units: open front at z = 0, back wall at z = -D
const W = 8;
const H = 5;
const D = 14;
// the doorway in the back wall is exactly the next room's open front, shrunk by S
const S = 0.4;
const PW = W * S;
const PH = H * S;
const PY = 0.72;
const T = new THREE.Vector3(0, PY, -D);
/** the one point every room shrinks toward: walking toward it is the infinite zoom */
const F = T.clone().divideScalar(1 - S);
const C0 = new THREE.Vector3(0, 1.2, -1);
const LEVELS = 6;
const PEDESTALS: [number, number][] = [
  [-2.6, -11.3],
  [2.6, -11.3],
];

const CYAN = 0x7cf7d4;
const PINK = 0xff6bcb;
const BLUE = 0x5ab8ff;

interface Level {
  group: THREE.Group;
  paintings: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>[];
  borders: THREE.Mesh[];
  statues: THREE.Group[];
  index: number;
}

/**
 * The infinite museum: a gallery whose far doorway opens into the same
 * gallery, 0.4× smaller, forever. Each room hangs two of the paintings and
 * shows two statues; the rooms are placed by a similarity transform about
 * the fixed point F, and the camera glides toward F, so after one room the
 * picture is identical to the start (just one room deeper) and we re-label.
 */
export class Museum implements World {
  readonly pixelRatio = 1.5;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(62, 1, 0.02, 80);
  private root = new THREE.Group();
  private levels: Level[] = [];
  private textures: THREE.Texture[];
  private models: (THREE.Group | null)[] = MODELS.map(() => null);
  private env: THREE.Texture;
  private base = Number.NaN;
  private disposables: { dispose(): void }[] = [];
  private disposed = false;

  constructor(private gl: THREE.WebGLRenderer) {
    const pmrem = new THREE.PMREMGenerator(gl);
    this.env = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();
    this.scene.environment = this.env;
    this.scene.environmentIntensity = 0.55;
    this.scene.background = new THREE.Color(0x07050f);
    this.scene.add(this.root);
    this.camera.position.copy(C0);

    const loader = new THREE.TextureLoader();
    this.textures = PAINTINGS.map((p) => {
      const t = loader.load(p.url, () => (this.base = Number.NaN)); // re-fill once it has a size
      t.colorSpace = THREE.SRGBColorSpace;
      t.anisotropy = 8;
      return t;
    });

    const shell = this.buildShell();
    for (let i = 0; i < LEVELS; i++) {
      const group = new THREE.Group();
      const k = S ** i;
      group.scale.setScalar(k);
      group.position.copy(F).multiplyScalar(1 - k);
      group.add(shell.clone());
      const level: Level = { group, paintings: [], borders: [], statues: [], index: Number.NaN };
      for (const side of [-1, 1]) {
        const border = new THREE.Mesh(this.track(new THREE.PlaneGeometry(1, 1)), this.track(new THREE.MeshBasicMaterial({ color: side < 0 ? CYAN : PINK, toneMapped: false })));
        const art = new THREE.Mesh(this.track(new THREE.PlaneGeometry(1, 1)), this.track(new THREE.MeshBasicMaterial({ toneMapped: false })));
        for (const [m, inset] of [
          [border, 0.01],
          [art, 0.03],
        ] as const) {
          m.position.set(side * (W / 2 - inset), 2.45, -6.6);
          m.rotation.y = -side * (Math.PI / 2);
          group.add(m);
        }
        level.borders.push(border);
        level.paintings.push(art);
      }
      for (const [x, z] of PEDESTALS) {
        const holder = new THREE.Group();
        holder.position.set(x, 0.95, z);
        group.add(holder);
        level.statues.push(holder);
      }
      this.root.add(group);
      this.levels.push(level);
    }

    const gltf = new GLTFLoader();
    MODELS.forEach((url, i) =>
      gltf.loadAsync(url).then((g) => {
        if (this.disposed) return;
        this.models[i] = normalize(g.scene, 1.45);
        this.base = Number.NaN; // re-fill statue slots
      }),
    );
  }

  private track<T extends { dispose(): void }>(x: T): T {
    this.disposables.push(x);
    return x;
  }

  /** walls, floor, neon trims, the doorway: shared geometry/materials, cloned per room */
  private buildShell(): THREE.Group {
    const g = new THREE.Group();
    const wall = this.track(new THREE.MeshStandardMaterial({ color: 0x1b1733, roughness: 0.85 }));
    const floor = this.track(new THREE.MeshStandardMaterial({ color: 0x0d0a1a, roughness: 0.3, metalness: 0.5 }));
    const ceil = this.track(new THREE.MeshStandardMaterial({ color: 0x0d0a1c, roughness: 1 }));
    const neon = (c: number) => this.track(new THREE.MeshBasicMaterial({ color: c, toneMapped: false }));

    const add = (geo: THREE.BufferGeometry, mat: THREE.Material, pos: [number, number, number], rot: [number, number, number] = [0, 0, 0]) => {
      const m = new THREE.Mesh(this.track(geo), mat);
      m.position.set(...pos);
      m.rotation.set(...rot);
      g.add(m);
      return m;
    };
    add(new THREE.PlaneGeometry(W, D), floor, [0, 0, -D / 2], [-Math.PI / 2, 0, 0]);
    add(new THREE.PlaneGeometry(W, D), ceil, [0, H, -D / 2], [Math.PI / 2, 0, 0]);
    add(new THREE.PlaneGeometry(D, H), wall, [-W / 2, H / 2, -D / 2], [0, Math.PI / 2, 0]);
    add(new THREE.PlaneGeometry(D, H), wall, [W / 2, H / 2, -D / 2], [0, -Math.PI / 2, 0]);

    // back wall with the doorway cut out
    const shape = new THREE.Shape().moveTo(-W / 2, 0).lineTo(W / 2, 0).lineTo(W / 2, H).lineTo(-W / 2, H).closePath();
    shape.holes.push(new THREE.Path().moveTo(-PW / 2, PY).lineTo(-PW / 2, PY + PH).lineTo(PW / 2, PY + PH).lineTo(PW / 2, PY).closePath());
    add(new THREE.ShapeGeometry(shape), wall, [0, 0, -D]);

    // neon: floor and ceiling edges, ceiling light strips, doorway frame
    const e = 0.05;
    for (const s of [-1, 1]) {
      add(new THREE.BoxGeometry(e, e, D), neon(s < 0 ? CYAN : PINK), [s * (W / 2 - e), e / 2, -D / 2]);
      add(new THREE.BoxGeometry(e, e, D), neon(BLUE), [s * (W / 2 - e), H - e / 2, -D / 2]);
      add(new THREE.BoxGeometry(0.12, 0.02, D * 0.8), neon(0xd9d4ff), [s * 1.6, H - 0.01, -D / 2]);
    }
    const f = 0.07;
    add(new THREE.BoxGeometry(PW + 2 * f, f, f), neon(CYAN), [0, PY + PH + f / 2, -D + f / 2]);
    add(new THREE.BoxGeometry(PW + 2 * f, f, f), neon(CYAN), [0, PY - f / 2, -D + f / 2]);
    add(new THREE.BoxGeometry(f, PH, f), neon(CYAN), [-PW / 2 - f / 2, PY + PH / 2, -D + f / 2]);
    add(new THREE.BoxGeometry(f, PH, f), neon(CYAN), [PW / 2 + f / 2, PY + PH / 2, -D + f / 2]);
    // soft glow around the doorway
    const halo = new THREE.Mesh(
      this.track(new THREE.PlaneGeometry(PW + 1.2, PH + 1.2)),
      this.track(new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        uniforms: { uSize: { value: new THREE.Vector2(PW + 1.2, PH + 1.2) }, uHole: { value: new THREE.Vector2(PW, PH) } },
        vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
        fragmentShader: `varying vec2 vUv; uniform vec2 uSize; uniform vec2 uHole;
          void main(){ vec2 p = abs(vUv - 0.5) * uSize; vec2 d = max(p - uHole * 0.5, 0.0);
          float k = (p.x < uHole.x * 0.5 && p.y < uHole.y * 0.5) ? 0.0 : exp(-length(d) * 7.0);
          gl_FragColor = vec4(vec3(0.49, 0.97, 0.83) * k * 0.55, 1.0); }`,
      })),
    );
    halo.position.set(0, PY + PH / 2, -D + 0.02);
    g.add(halo);

    // pedestals with a neon lip
    for (const [x, z] of PEDESTALS) {
      add(new THREE.BoxGeometry(1, 0.95, 1), this.track(new THREE.MeshStandardMaterial({ color: 0xe8e4f7, roughness: 0.45 })), [x, 0.475, z]);
      add(new THREE.BoxGeometry(1.04, 0.03, 1.04), neon(x < 0 ? CYAN : PINK), [x, 0.95, z]);
    }
    return g;
  }

  get canvas() {
    return this.gl.domElement;
  }

  /** give room i the content of absolute room number `index` */
  private fill(level: Level, index: number) {
    level.index = index;
    for (let s = 0; s < 2; s++) {
      const pi = mod(2 * index + s, PAINTINGS.length);
      const tex = this.textures[pi];
      const art = level.paintings[s];
      art.material.map = tex;
      art.material.needsUpdate = true;
      const img = tex.image as HTMLImageElement | undefined;
      const aspect = img?.width ? img.width / img.height : 1.3;
      const h = 2.3;
      art.scale.set(h * aspect, h, 1);
      level.borders[s].scale.set(h * aspect + 0.12, h + 0.12, 1);

      const slot = level.statues[s];
      slot.clear();
      const model = this.models[mod(index + s, MODELS.length)];
      if (model) slot.add(model.clone());
    }
  }

  render(s: DiveState) {
    const base = Math.floor(s.z);
    const t = s.z - base;
    if (base !== this.base) {
      this.base = base;
      this.levels.forEach((l, i) => this.fill(l, base + i));
    }
    // camera stays put; the world shrinks toward it about F
    const k = S ** -t;
    const c = new THREE.Vector3().copy(C0).sub(F).multiplyScalar(S ** t).add(F);
    this.root.scale.setScalar(k);
    this.root.position.copy(C0).sub(c.multiplyScalar(k));
    for (const l of this.levels) for (const st of l.statues) st.rotation.y = s.time * 0.35 + l.index;

    this.camera.rotation.set(-s.look.y * 0.35, -s.look.x * 0.6, 0, 'YXZ');
    this.gl.toneMapping = THREE.ACESFilmicToneMapping;
    this.gl.render(this.scene, this.camera);
    this.gl.toneMapping = THREE.NoToneMapping;
  }

  resize(w: number, h: number) {
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  caption(s: DiveState) {
    const room = Math.floor(s.z + 0.05);
    const a = PAINTINGS[mod(2 * room, PAINTINGS.length)];
    const b = PAINTINGS[mod(2 * room + 1, PAINTINGS.length)];
    return `Infinite museum · room ${room + 1} · ${a.artist} & ${b.artist}`;
  }

  dispose() {
    this.disposed = true;
    this.disposables.forEach((d) => d.dispose());
    this.textures.forEach((t) => t.dispose());
    this.env.dispose();
    this.models.forEach((m) =>
      m?.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh) return;
        mesh.geometry.dispose();
        (Array.isArray(mesh.material) ? mesh.material : [mesh.material]).forEach((mat) => mat.dispose());
      }),
    );
  }
}

/** scale a model so its largest side is `size`, standing on y = 0, centered */
function normalize(model: THREE.Object3D, size: number): THREE.Group {
  const box = new THREE.Box3().setFromObject(model);
  const dim = box.getSize(new THREE.Vector3());
  const k = size / Math.max(dim.x, dim.y, dim.z);
  const center = box.getCenter(new THREE.Vector3());
  model.position.set(-center.x, -box.min.y, -center.z);
  const g = new THREE.Group();
  g.add(model);
  g.scale.setScalar(k);
  return g;
}
