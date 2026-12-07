import { get } from '../store';

/**
 * Soft procedural sci-fi sound effects (Web Audio, no sound files).
 * Ear-friendly by design: sine/triangle only, pentatonic pitches (always
 * consonant), soft attacks (no clicks), a gentle low-pass, a spacey reverb
 * tail and a compressor so nothing ever spikes.
 */

let ctx: BaseAudioContext | null = null;
let bus: GainNode; // everything plays into this
let master: GainNode; // user volume / mute
let hum: { gain: GainNode; filter: BiquadFilterNode; a: OscillatorNode; b: OscillatorNode } | null = null;
let swoosh: { gain: GainNode; filter: BiquadFilterNode } | null = null;
let gyro: { gain: GainNode; air: BiquadFilterNode; tone: OscillatorNode } | null = null;
let pad: GainNode | null = null;
let noiseBuf: AudioBuffer;
const lastAt: Record<string, number> = {};

/** C major pentatonic over two octaves, in semitones from C5 */
const PENTA = [0, 2, 4, 7, 9, 12, 14, 16, 19, 21];

const C5 = 523.25;
/** semitones above C5 → Hz */
const note = (semi: number) => C5 * 2 ** (semi / 12);

function build(c: BaseAudioContext) {
  ctx = c;
  master = c.createGain();
  const comp = c.createDynamicsCompressor();
  comp.threshold.value = -18;
  comp.knee.value = 12;
  comp.ratio.value = 4;
  const tone = c.createBiquadFilter();
  tone.type = 'lowpass';
  tone.frequency.value = 5500; // nothing shrill
  master.connect(tone).connect(comp).connect(c.destination);

  bus = c.createGain();
  bus.connect(master);
  const verb = c.createConvolver();
  verb.buffer = impulse(c, 2.4);
  const wet = c.createGain();
  wet.gain.value = 0.28;
  bus.connect(verb).connect(wet).connect(master);

  noiseBuf = c.createBuffer(1, c.sampleRate * 2, c.sampleRate);
  const d = noiseBuf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;

  // drawing hum: two soft sines a fifth apart, slow shimmer, brightens with speed
  const hg = c.createGain();
  hg.gain.value = 0;
  const hf = c.createBiquadFilter();
  hf.type = 'lowpass';
  hf.frequency.value = 500;
  hf.Q.value = 0.7;
  const a = c.createOscillator();
  a.frequency.value = 220;
  const b = c.createOscillator();
  b.type = 'triangle';
  b.frequency.value = 330.5;
  const lfo = c.createOscillator();
  lfo.frequency.value = 5.2;
  const lfoAmt = c.createGain();
  lfoAmt.gain.value = 2.5;
  lfo.connect(lfoAmt);
  lfoAmt.connect(a.frequency);
  lfoAmt.connect(b.frequency);
  const bQuiet = c.createGain();
  bQuiet.gain.value = 0.35;
  a.connect(hf);
  b.connect(bQuiet).connect(hf);
  hf.connect(hg).connect(bus);
  a.start();
  b.start();
  lfo.start();
  hum = { gain: hg, filter: hf, a, b };

  // eraser swoosh: looping soft noise through a moving band-pass
  const sg = c.createGain();
  sg.gain.value = 0;
  const sf = c.createBiquadFilter();
  sf.type = 'bandpass';
  sf.frequency.value = 700;
  sf.Q.value = 0.9;
  const src = c.createBufferSource();
  src.buffer = noiseBuf;
  src.loop = true;
  src.connect(sf).connect(sg).connect(bus);
  src.start();
  swoosh = { gain: sg, filter: sf };

  // hologram gyroscope: an airy resonant whistle + a soft sine, both rise with spin speed
  const gg = c.createGain();
  gg.gain.value = 0;
  const air = c.createBiquadFilter();
  air.type = 'bandpass';
  air.frequency.value = 500;
  air.Q.value = 4;
  const gsrc = c.createBufferSource();
  gsrc.buffer = noiseBuf;
  gsrc.loop = true;
  gsrc.connect(air).connect(gg);
  const gt = c.createOscillator();
  gt.frequency.value = 165;
  const gtq = c.createGain();
  gtq.gain.value = 0.5;
  gt.connect(gtq).connect(gg);
  gg.connect(bus);
  gsrc.start();
  gt.start();
  gyro = { gain: gg, air, tone: gt };

  // hologram projector: a barely-there open fifth (E–B) that slowly breathes
  const pg = c.createGain();
  pg.gain.value = 0;
  const pf = c.createBiquadFilter();
  pf.type = 'lowpass';
  pf.frequency.value = 700;
  const breath = c.createOscillator();
  breath.frequency.value = 0.12;
  const breathAmt = c.createGain();
  breathAmt.gain.value = 0.35;
  const padLevel = c.createGain();
  padLevel.gain.value = 1;
  breath.connect(breathAmt).connect(padLevel.gain);
  for (const [f, type] of [
    [164.8, 'sine'],
    [247.0, 'sine'],
    [329.6, 'triangle'],
  ] as const) {
    const o = c.createOscillator();
    o.type = type;
    o.frequency.value = f;
    o.detune.value = (Math.random() - 0.5) * 8;
    o.connect(pf);
    o.start();
  }
  breath.start();
  pf.connect(padLevel).connect(pg).connect(bus);
  pad = pg;

  applyVolume();
}

function impulse(c: BaseAudioContext, seconds: number): AudioBuffer {
  const len = Math.floor(c.sampleRate * seconds);
  const buf = c.createBuffer(2, len, c.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len) ** 3.2;
  }
  return buf;
}

/** Call from a user gesture (browsers only allow audio after one). */
export function unlockAudio() {
  if (!ctx) build(new AudioContext());
  if (ctx instanceof AudioContext && ctx.state !== 'running') ctx.resume();
}

/** For tests: render into an OfflineAudioContext instead of the speakers. */
export function useContextForTest(c: BaseAudioContext) {
  hum = swoosh = null;
  build(c);
}

export function applyVolume() {
  if (!ctx) return;
  const { sound, volume } = get();
  master.gain.setTargetAtTime(sound ? volume * 0.9 : 0, ctx.currentTime, 0.03);
}

const live = () => ctx !== null && get().sound && get().volume > 0;

/** drop repeats closer than `ms` (fast sweeps across buttons, fast spins) */
function throttle(key: string, ms: number): boolean {
  const now = performance.now();
  if (now - (lastAt[key] ?? -1e9) < ms) return false;
  lastAt[key] = now;
  return true;
}

interface ToneOpts {
  freq: number;
  to?: number;
  type?: OscillatorType;
  at?: number;
  attack?: number;
  decay?: number;
  gain?: number;
}

function tone({ freq, to, type = 'sine', at = 0, attack = 0.008, decay = 0.18, gain = 0.1 }: ToneOpts) {
  const c = ctx!;
  const t = c.currentTime + at;
  const o = c.createOscillator();
  o.type = type;
  o.frequency.setValueAtTime(freq, t);
  if (to) o.frequency.exponentialRampToValueAtTime(to, t + attack + decay * 0.8);
  const g = c.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(gain, t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
  o.connect(g).connect(bus);
  o.start(t);
  o.stop(t + attack + decay + 0.05);
}

function noiseSweep(from: number, to: number, dur: number, gain: number) {
  const c = ctx!;
  const t = c.currentTime;
  const src = c.createBufferSource();
  src.buffer = noiseBuf;
  const f = c.createBiquadFilter();
  f.type = 'bandpass';
  f.Q.value = 1.2;
  f.frequency.setValueAtTime(from, t);
  f.frequency.exponentialRampToValueAtTime(to, t + dur);
  const g = c.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(gain, t + 0.04);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  src.connect(f).connect(g).connect(bus);
  src.start(t);
  src.stop(t + dur + 0.05);
}

const chord = (semis: number[], step: number, o: Partial<ToneOpts> = {}) =>
  semis.forEach((s, i) => tone({ freq: note(s), at: i * step, decay: 0.6, gain: 0.07, ...o }));

export const sfx = {
  /** pen touches the air: tiny rising blip */
  penDown() {
    if (!live()) return;
    tone({ freq: note(7), to: note(12), decay: 0.07, gain: 0.08 });
  },
  penUp() {
    if (!live()) return;
    tone({ freq: note(4), to: note(0), decay: 0.07, gain: 0.06 });
  },
  /** soft glassy tick for any button */
  tap() {
    if (!live()) return;
    tone({ freq: note(16), decay: 0.06, gain: 0.08 });
    tone({ freq: note(4), type: 'triangle', decay: 0.05, gain: 0.03 });
  },
  /** px/s of the pen: hum swells and brightens while you move, fades when you stop */
  drawSpeed(v: number) {
    if (!hum || !ctx) return;
    const t = ctx.currentTime;
    const k = live() ? Math.min(v / 1400, 1) : 0;
    hum.gain.gain.setTargetAtTime(k * 0.03, t, 0.06);
    hum.filter.frequency.setTargetAtTime(380 + k * 1500, t, 0.08);
    hum.a.detune.setTargetAtTime(k * 120, t, 0.1);
    hum.b.detune.setTargetAtTime(k * 120, t, 0.1);
  },
  eraseSpeed(v: number) {
    if (!swoosh || !ctx) return;
    const t = ctx.currentTime;
    const k = live() ? Math.min(v / 1600, 1) : 0;
    swoosh.gain.gain.setTargetAtTime(k * 0.08, t, 0.05);
    swoosh.filter.frequency.setTargetAtTime(500 + k * 1400, t, 0.06);
  },
  grab(on: boolean) {
    if (!live()) return;
    const [a, b] = on ? [196, 262] : [262, 196];
    tone({ freq: a, to: b, decay: 0.2, gain: 0.07 });
    tone({ freq: a * 2, to: b * 2, type: 'triangle', decay: 0.16, gain: 0.025 });
  },
  /** ✌️ fly home: a soft falling whoom that lands on a chime */
  home() {
    if (!live()) return;
    tone({ freq: 880, to: 330, decay: 0.38, gain: 0.07 });
    chord([0, 7], 0.07, { at: 0.3, decay: 0.7, gain: 0.06 });
  },
  /** 🤟 rainbow: sparkly pentatonic run */
  rainbow() {
    if (!live()) return;
    [0, 2, 4, 7, 9, 12, 16].forEach((s, i) => tone({ freq: note(s), at: i * 0.045, decay: 0.45, gain: 0.045, type: i % 2 ? 'triangle' : 'sine' }));
  },
  /** ✨ lift off: a rising swell that blooms into a dreamy maj7 chord */
  liftOff(on: boolean) {
    if (!live()) return;
    if (on) {
      tone({ freq: 220, to: 880, decay: 0.6, attack: 0.15, gain: 0.06 });
      noiseSweep(300, 2400, 0.7, 0.05);
      chord([-12, 4, 7, 11], 0.06, { at: 0.55, decay: 1.4, gain: 0.04 });
    } else {
      tone({ freq: 880, to: 220, decay: 0.45, gain: 0.06 });
      noiseSweep(2400, 300, 0.5, 0.04);
    }
  },
  undo() {
    if (!live()) return;
    tone({ freq: note(7), decay: 0.09, gain: 0.05 });
    tone({ freq: note(0), at: 0.07, decay: 0.12, gain: 0.05 });
  },
  redo() {
    if (!live()) return;
    tone({ freq: note(0), decay: 0.09, gain: 0.05 });
    tone({ freq: note(7), at: 0.07, decay: 0.12, gain: 0.05 });
  },
  wipe() {
    if (!live()) return;
    noiseSweep(2600, 260, 0.55, 0.12);
  },
  save() {
    if (!live()) return;
    chord([12, 19], 0.08, { decay: 0.5, gain: 0.06 });
  },
  record(on: boolean) {
    if (!live()) return;
    chord(on ? [0, 7] : [7, 0], 0.1, { decay: 0.25, gain: 0.06 });
  },
  /**
   * Hovering a button: a tiny glass-harp note whose pitch follows the button's
   * horizontal position, so sweeping across the dock plays a pentatonic scale.
   */
  hover(x01: number) {
    if (!live() || !throttle('hover', 35)) return;
    const i = Math.round(Math.min(Math.max(x01, 0), 1) * (PENTA.length - 1));
    tone({ freq: note(PENTA[i]), decay: 0.09, attack: 0.004, gain: 0.05 });
    tone({ freq: note(PENTA[i] + 12), decay: 0.05, attack: 0.003, gain: 0.012 });
  },
  /** hologram spin speed (rad/s): the gyroscope whooshes up and coasts down with the momentum */
  holoMotion(w: number) {
    if (!gyro || !ctx) return;
    const t = ctx.currentTime;
    const k = live() ? Math.min(w / 7, 1) : 0;
    gyro.gain.gain.setTargetAtTime(k * 0.05, t, 0.08);
    gyro.air.frequency.setTargetAtTime(420 + k * 1800, t, 0.1);
    gyro.tone.frequency.setTargetAtTime(165 + k * 165, t, 0.12);
  },
  /** every 30° of hand-driven rotation: a soft tumbler click, walking up the scale */
  detent(n: number) {
    if (!live() || !throttle('detent', 45)) return;
    const semi = PENTA[((n % 5) + 5) % 5] - 5;
    tone({ freq: note(semi), type: 'triangle', decay: 0.045, attack: 0.002, gain: 0.05 });
  },
  /** each zoom step: bigger = lower note, smaller = higher (like a resonating body) */
  scaleTick(scale: number) {
    if (!live() || !throttle('scale', 40)) return;
    const semi = Math.round(Math.min(Math.max(7 - 7 * Math.log2(scale), -12), 21));
    const snapped = PENTA.reduce((a, b) => (Math.abs(b - semi) < Math.abs(a - semi) ? b : a), PENTA[0]);
    tone({ freq: note(snapped), decay: 0.07, attack: 0.003, gain: 0.055 });
  },
  /** quiet projector pad while the hologram is open */
  holoAmbient(on: boolean) {
    if (!pad || !ctx) return;
    pad.gain.setTargetAtTime(on && live() ? 0.0035 : 0, ctx.currentTime, on ? 0.6 : 0.25);
  },
  /**
   * ∞ Dive: passing through a frame / doorway. An airy whoosh plus a glassy
   * two-note chime that walks up the scale going deeper, down coming back.
   */
  portal(level: number, dir: number) {
    if (!live() || !throttle('portal', 140)) return;
    const i = ((level % 5) + 5) % 5;
    const semi = PENTA[i] + (dir > 0 ? 0 : -5);
    noiseSweep(dir > 0 ? 400 : 2200, dir > 0 ? 2200 : 400, 0.45, 0.035);
    tone({ freq: note(semi), decay: 0.5, attack: 0.02, gain: 0.045 });
    tone({ freq: note(semi + 7), at: 0.06, decay: 0.7, attack: 0.02, gain: 0.03, type: 'triangle' });
  },
  /** a hand appeared after a while: little ghostly hello */
  hello() {
    if (!live()) return;
    tone({ freq: note(7), to: note(9), decay: 0.3, gain: 0.04, attack: 0.04 });
    tone({ freq: note(14), at: 0.08, decay: 0.4, gain: 0.03, attack: 0.03 });
  },
};
