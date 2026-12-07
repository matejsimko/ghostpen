import * as THREE from 'three';
import { PAINTINGS, credit, mod } from './art';
import { ShaderQuad, type DiveState, type World } from './Dive';

/**
 * Droste spiral (the Escher "Print Gallery" trick): the picture contains
 * itself, twisted into a spiral. In log-polar space the image is tiled
 * radially, and the tiling is sheared so one turn around the center is
 * exactly one picture-in-picture step; zooming is a slide along that axis.
 */
const FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;
uniform vec2 uRes;
uniform float uZ;
uniform float uTime;
uniform vec2 uLook;
uniform sampler2D uTex;
uniform float uTexAspect;
uniform float uMirror;

const float PI = 3.14159265;
const float R1 = 0.09;
const float R2 = 0.46;

vec2 cmul(vec2 a, vec2 b) { return vec2(a.x * b.x - a.y * b.y, a.x * b.y + a.y * b.x); }

void main() {
  vec2 z = (vUv - 0.5) * vec2(uRes.x / uRes.y, 1.0) - uLook * 0.12;
  float S = log(R2 / R1);
  vec2 lz = vec2(log(max(length(z), 1e-6)), atan(z.y, z.x));
  lz = cmul(lz, vec2(1.0, -S / (2.0 * PI)));
  lz.x -= uZ * S;
  lz.y += uTime * 0.05;
  float x = mod(lz.x - log(R1), S);
  float seam = min(x, S - x); // log-distance to the picture's own edge
  lz.x = x + log(R1);
  vec2 w = exp(lz.x) * vec2(cos(lz.y), sin(lz.y));
  // fit the R2 circle inside the image
  float m = min(uTexAspect, 1.0);
  vec2 t = 0.5 + w * m / vec2(uTexAspect, 1.0);
  if (uMirror > 0.5) t.x = 1.0 - t.x;
  vec3 col = texture2D(uTex, t).rgb;
  // neon edge where each picture meets the next one
  col = col * (0.75 + 0.25 * smoothstep(0.0, 0.25, seam));
  col += vec3(0.49, 0.97, 0.83) * exp(-seam * 45.0) * 0.9 + vec3(1.0, 0.42, 0.8) * exp(-abs(seam - 0.06) * 60.0) * 0.25;
  float r = length(z);
  col *= smoothstep(1.4, 0.3, r) * 0.35 + 0.65;
  gl_FragColor = vec4(col, 1.0);
}
`;

export class Droste implements World {
  readonly pixelRatio = 1.5;
  private quad: ShaderQuad;
  private video: THREE.VideoTexture | null = null;
  private art: THREE.Texture[] = [];

  constructor(private gl: THREE.WebGLRenderer) {
    this.quad = new ShaderQuad(FRAG, {
      uTex: { value: null },
      uTexAspect: { value: 1 },
      uMirror: { value: 0 },
    });
    // raw sRGB in, raw sRGB out: the shader does no color management
    const loader = new THREE.TextureLoader();
    this.art = PAINTINGS.map((p) => {
      const t = loader.load(p.url);
      t.minFilter = THREE.LinearMipmapLinearFilter;
      t.anisotropy = 4;
      return t;
    });
  }

  get canvas() {
    return this.gl.domElement;
  }

  private source(s: DiveState): { tex: THREE.Texture; aspect: number; mirror: boolean } | null {
    const v = s.video;
    if (s.drosteSource === 'camera' && v.readyState >= 2 && v.videoWidth) {
      if (!this.video || this.video.image !== v) {
        this.video?.dispose();
        this.video = new THREE.VideoTexture(v);
      }
      return { tex: this.video, aspect: v.videoWidth / v.videoHeight, mirror: true };
    }
    const tex = this.art[mod(s.artIndex, this.art.length)];
    const img = tex.image as HTMLImageElement | undefined;
    if (!img?.width) return null;
    return { tex, aspect: img.width / img.height, mirror: false };
  }

  render(s: DiveState) {
    const src = this.source(s);
    if (!src) {
      this.gl.clear();
      return;
    }
    const u = this.quad.material.uniforms;
    u.uTex.value = src.tex;
    u.uTexAspect.value = src.aspect;
    u.uMirror.value = src.mirror ? 1 : 0;
    this.quad.update(s);
    this.gl.render(this.quad.scene, this.quad.camera);
  }

  resize(w: number, h: number) {
    this.quad.resize(w, h);
  }

  caption(s: DiveState) {
    if (s.drosteSource === 'camera' && s.video.readyState >= 2) return 'Droste spiral · you, inside you, inside you…';
    return 'Droste spiral · ' + credit(PAINTINGS[mod(s.artIndex, PAINTINGS.length)]);
  }

  dispose() {
    this.quad.dispose();
    this.video?.dispose();
    this.art.forEach((t) => t.dispose());
  }
}
