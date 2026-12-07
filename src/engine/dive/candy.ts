import type * as THREE from 'three';
import { ShaderQuad, type DiveState, type World } from './Dive';

/**
 * Candy tunnel, for kids: rings of smiling bubbles, stars, hearts and flowers
 * in bright candy colors, falling forever toward a little sun.
 *
 * Drawn in log-polar space: log(radius) × angle, cut into square cells, so
 * every shape keeps its proportions at any size and zooming is just a slide
 * along log(radius): exactly self-similar, no seams, no precision limit.
 */
const FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;
uniform vec2 uRes;
uniform float uZ;
uniform float uTime;
uniform vec2 uLook;

const float TAU = 6.2831853;
const float M = 16.0;      // shapes per ring
const float S = TAU / M;   // cell size in log-radius units: square cells

float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
vec3 hsv(float h, float s, float v) {
  vec3 k = clamp(abs(mod(h * 6.0 + vec3(0.0, 4.0, 2.0), 6.0) - 3.0) - 1.0, 0.0, 1.0);
  return v * mix(vec3(1.0), k, s);
}
float dot2(vec2 v) { return dot(v, v); }

// signed distance shapes (Inigo Quilez), ~0.3 cell units across
float sdStar(vec2 p, float r, float rf) {
  const vec2 k1 = vec2(0.809016994375, -0.587785252292);
  const vec2 k2 = vec2(-k1.x, k1.y);
  p.x = abs(p.x);
  p -= 2.0 * max(dot(k1, p), 0.0) * k1;
  p -= 2.0 * max(dot(k2, p), 0.0) * k2;
  p.x = abs(p.x);
  p.y -= r;
  vec2 ba = rf * vec2(-k1.y, k1.x) - vec2(0.0, 1.0);
  float h = clamp(dot(p, ba) / dot(ba, ba), 0.0, r);
  return length(p - ba * h) * sign(p.y * ba.x - p.x * ba.y);
}
float sdHeart(vec2 p) {
  p.x = abs(p.x);
  if (p.y + p.x > 1.0) return sqrt(dot2(p - vec2(0.25, 0.75))) - sqrt(2.0) / 4.0;
  return sqrt(min(dot2(p - vec2(0.0, 1.0)), dot2(p - 0.5 * max(p.x + p.y, 0.0)))) * sign(p.x - p.y);
}
float sdFlower(vec2 p, float r) {
  float a = atan(p.y, p.x);
  return length(p) - r * (0.72 + 0.28 * cos(5.0 * a));
}

void main() {
  vec2 z = (vUv - 0.5) * vec2(uRes.x / uRes.y, 1.0) - uLook * 0.12;
  float r = max(length(z), 1e-5);
  float ang = atan(z.y, z.x);

  // radial cell coordinate: one level deeper = twice as close
  float u = (log(r) - uZ * 0.693147) / S;
  float ring = floor(u);
  // every other ring turns the other way, like a music box
  float dir = mod(ring, 2.0) * 2.0 - 1.0;
  float v = ang / S + uTime * 0.35 * dir;
  vec2 cell = vec2(ring, mod(floor(v), M));
  vec2 p = vec2(fract(v), fract(u)) - 0.5; // x along the ring, y outward
  float h = hash(cell);

  // ring background: soft pastel stripes, a rainbow as you go in
  float hue = fract(ring * 0.137 + 0.55);
  vec3 bg = hsv(hue, 0.28, 1.0);
  bg = mix(bg, hsv(hue + 0.08, 0.38, 1.0), step(0.0, sin((p.x + p.y) * 18.0)) * 0.35);

  // the shape: bouncing, wobbling, standing upright on screen (so the faces are never sideways)
  float ca = (floor(v) + 0.5 - uTime * 0.35 * dir) * S; // the cell's own angle
  vec2 up = vec2(cos(ca), sin(ca));                      // screen-up in (along-ring, outward) coordinates
  vec2 pu = vec2(dot(p, vec2(up.y, -up.x)), dot(p, up));
  float bounce = 1.0 + 0.1 * sin(uTime * 4.0 + h * TAU);
  float wob = 0.25 * sin(uTime * 2.0 + h * 20.0);
  vec2 q = mat2(cos(wob), -sin(wob), sin(wob), cos(wob)) * pu / bounce;
  float kind = floor(h * 4.0);
  float d;
  if (kind < 1.0) d = length(q) - 0.33;                      // bubble friend
  else if (kind < 2.0) d = sdStar(q + vec2(0.0, 0.03), 0.36, 0.5);   // star
  else if (kind < 3.0) d = sdHeart(q / 0.62 + vec2(0.0, 0.55)) * 0.62; // heart
  else d = sdFlower(q, 0.38);                                // flower
  d *= bounce;
  vec3 ink = hsv(fract(hue + 0.5 + (h - 0.5) * 0.35), 0.85, 1.0);

  float aa = fwidth(d) + 1e-4;
  vec3 col = bg;
  col = mix(col, ink * 0.55, smoothstep(aa, -aa, d - 0.045));   // outline
  col = mix(col, ink, smoothstep(aa, -aa, d));
  // glossy candy highlight
  col = mix(col, vec3(1.0), smoothstep(aa, -aa, length((q - vec2(-0.1, 0.12)) * vec2(1.0, 1.6)) - 0.06) * 0.85);
  if (kind < 1.0) {
    // two eyes that blink, and a smile
    float blink = step(0.06, fract(uTime * 0.23 + h));
    vec2 e = vec2(abs(q.x) - 0.11, (q.y - 0.06) / max(blink, 0.15));
    col = mix(col, vec3(0.12, 0.08, 0.2), smoothstep(aa, -aa, length(e) - 0.045));
    float smile = abs(length(q - vec2(0.0, 0.06)) - 0.19) - 0.022;
    smile = max(smile, q.y + 0.06);
    col = mix(col, vec3(0.12, 0.08, 0.2), smoothstep(aa, -aa, smile));
    col = mix(col, vec3(1.0, 0.55, 0.65), smoothstep(aa, -aa, length(vec2(abs(q.x) - 0.21, q.y + 0.04)) - 0.045) * 0.6); // cheeks
  }

  // far in the middle the shapes get tiny: melt them into their average color, then a warm little sun
  float cellPx = r * S * uRes.y;
  col = mix(mix(bg, ink, 0.35), col, smoothstep(3.0, 9.0, cellPx));
  float sun = exp(-r * 22.0);
  col = mix(col, vec3(1.0, 0.97, 0.85), sun * 0.95);
  // sparkles
  float tw = pow(max(0.0, sin(uTime * 3.0 + h * 50.0)), 30.0) * step(0.8, hash(cell + 7.0));
  col += vec3(1.0) * tw * smoothstep(aa, -aa, length(p - vec2(0.36, 0.36)) - 0.04);

  gl_FragColor = vec4(col, 1.0);
}
`;

export class Candy implements World {
  readonly pixelRatio = 1.5;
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

  caption() {
    return 'Candy tunnel · bubbles, stars, hearts & flowers, forever 🍭';
  }

  dispose() {
    this.quad.dispose();
  }
}
