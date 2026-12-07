import type * as THREE from 'three';
import { ShaderQuad, type DiveState, type World } from './Dive';

/**
 * Fractal cosmos: an endless zoom that never runs out of detail or float
 * precision. Five octaves of a Kali-set nebula, each one 2× bigger than the
 * next, cross-fade with overlapping Hann windows (they always sum to a
 * constant), so zooming in by one octave lands exactly where it started.
 */
const FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;
uniform vec2 uRes;
uniform float uZ;
uniform float uTime;
uniform vec2 uLook;

float hash(float n) { return fract(sin(n * 127.1) * 43758.5453); }
vec2 hash2(vec2 p) { return fract(sin(vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)))) * 43758.5453); }
mat2 rot(float a) { float c = cos(a), s = sin(a); return mat2(c, -s, s, c); }
vec3 palette(float t) { return 0.5 + 0.5 * cos(6.28318 * (t + vec3(0.0, 0.33, 0.67))); }

vec3 nebula(vec2 q, float o) {
  float h = hash(o);
  vec2 c = vec2(0.95 + 0.03 * h, 0.74 + 0.04 * hash(o + 7.3)); // a region with the same density at every scale
  vec2 p = rot(o * 0.9 + uTime * 0.01) * q + (vec2(hash(o + 3.1), hash(o + 5.7)) - 0.5) * 0.5;
  // Kali's trick: sum how much each fold changes the radius -> thin bright filaments on black
  float a = 0.0;
  float pa = 0.0;
  float trap = 9.0;
  for (int i = 0; i < 11; i++) {
    p = abs(p) / dot(p, p) - c;
    float l = length(p);
    a += abs(l - pa);
    pa = l;
    trap = min(trap, abs(p.y));
  }
  a /= 11.0;
  float fil = pow(clamp((a - 1.2) / 6.0, 0.0, 1.0), 1.5) * 2.2;
  vec3 col = palette(h + 0.3 * fil + uTime * 0.015) * fil;
  col += palette(h + 0.45) * exp(-trap * 40.0) * 0.5;
  // stars
  vec2 g = q * 9.0;
  vec2 cell = floor(g);
  vec2 r = hash2(cell + o * 13.0);
  float star = smoothstep(0.06, 0.0, length(fract(g) - 0.5 - (r - 0.5) * 0.7)) * step(0.9, r.x);
  col += vec3(0.9, 0.95, 1.0) * star * (0.6 + 0.4 * sin(uTime * 3.0 + r.y * 40.0));
  return col;
}

void main() {
  vec2 uv = (vUv - 0.5) * vec2(uRes.x / uRes.y, 1.0);
  uv += uLook * 0.25;
  float base = floor(uZ);
  vec3 col = vec3(0.0);
  for (int k = 0; k < 5; k++) {
    float o = base + float(k) - 2.0;
    float rel = uZ - o; // -2 .. 3: born small, grows, fades out huge
    float w = 0.5 - 0.5 * cos(6.28318 * (rel + 2.0) / 5.0);
    col += w * nebula(uv * exp2(-rel) * 3.0, o);
  }
  col *= 0.8;
  float vig = smoothstep(1.25, 0.2, length(uv));
  col *= vig;
  col = 1.0 - exp(-col * 1.6);
  gl_FragColor = vec4(col + vec3(0.02, 0.015, 0.05), 1.0);
}
`;

export class Fractal implements World {
  readonly pixelRatio = 1;
  private quad = new ShaderQuad(FRAG, {});

  constructor(private gl: THREE.WebGLRenderer) {}

  get canvas() {
    return this.gl.domElement;
  }

  render(s: DiveState) {
    this.quad.update(s);
    this.gl.render(this.quad.scene, this.quad.camera);
  }

  resize(w: number, h: number) {
    this.quad.resize(w, h);
  }

  caption(s: DiveState) {
    return `Fractal cosmos · zoom 2^${Math.max(0, Math.floor(s.z))}`;
  }

  dispose() {
    this.quad.dispose();
  }
}
