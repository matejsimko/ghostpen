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
  if (music?.timer) clearTimeout(music.timer); // its nodes belong to the old context
  music = null;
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
  /** ∞ Dive background music: a public-domain piece, played live from its notes (no recordings) */
  diveMusic(piece: Track | null) {
    if (!ctx) return;
    if ((music?.track ?? null) === piece) return;
    stopMusic();
    if (piece) startMusic(piece);
  },
  /** dive speed (levels/s): the music opens up and brightens while you fall, mellows when you float */
  diveSpeed(v: number) {
    if (!music || !ctx) return;
    const k = Math.min(v / 1.5, 1);
    music.filter.frequency.setTargetAtTime(1300 + k * 2800, ctx.currentTime, 0.4);
  },
  /** a hand appeared after a while: little ghostly hello */
  hello() {
    if (!live()) return;
    tone({ freq: note(7), to: note(9), decay: 0.3, gain: 0.04, attack: 0.04 });
    tone({ freq: note(14), at: 0.08, decay: 0.4, gain: 0.03, attack: 0.03 });
  },
};

// ───────────────────────────── ∞ Dive music ─────────────────────────────
//
// Public-domain compositions, synthesized live from the score (no recording,
// so no recording rights): a slow space pad + music-box bells, low-passed,
// through the same reverb as everything else.

export type Track = 'canon' | 'twinkle';

const mtof = (m: number) => 440 * 2 ** ((m - 69) / 12);

let music: {
  track: Track;
  out: GainNode;
  filter: BiquadFilterNode;
  voices: { osc: OscillatorNode; end: number }[];
  loop: number;
  nextAt: number;
  timer: ReturnType<typeof setTimeout> | 0;
} | null = null;

/**
 * Pachelbel, Canon in D (c. 1680): the eight-chord ground bass under the
 * first two violin lines, one note per chord, very slow. Loops: line 1,
 * line 2, line 1 an octave up, then pad alone to breathe.
 */
const CANON = {
  step: 3.2,
  chords: [[62, 66, 69], [61, 64, 69], [62, 66, 71], [61, 66, 69], [62, 67, 71], [62, 66, 69], [62, 67, 71], [61, 64, 69]],
  bass: [50, 45, 47, 42, 43, 50, 43, 45],
  lines: [[78, 76, 74, 73, 71, 69, 71, 73], [74, 73, 71, 69, 67, 66, 67, 64]],
};

/**
 * Mozart, "Ah vous dirai-je, Maman" K. 265 (1781–82), the theme (the
 * Twinkle Twinkle tune): melody as a music box over soft half-bar chords.
 */
const C = [60, 64, 67];
const F = [60, 65, 69];
const G = [59, 62, 67];
const TW_A: [number, number][] = [[72, 1], [72, 1], [79, 1], [79, 1], [81, 1], [81, 1], [79, 2], [77, 1], [77, 1], [76, 1], [76, 1], [74, 1], [74, 1], [72, 2]];
const TW_B: [number, number][] = [[79, 1], [79, 1], [77, 1], [77, 1], [76, 1], [76, 1], [74, 2], [79, 1], [79, 1], [77, 1], [77, 1], [76, 1], [76, 1], [74, 2]];
const TWINKLE = {
  beat: 0.62,
  melody: [...TW_A, ...TW_B, ...TW_A],
  chords: [C, C, F, C, F, C, G, C, C, F, C, G, C, F, C, G, C, C, F, C, F, C, G, C],
};

function startMusic(track: Track) {
  const c = ctx!;
  const out = c.createGain();
  out.gain.value = 0;
  out.gain.setTargetAtTime(0.55, c.currentTime, 1.5); // slow fade in, ~5 dB under the UI sounds
  const filter = c.createBiquadFilter();
  filter.type = 'lowpass';
  filter.frequency.value = 1300;
  filter.Q.value = 0.5;
  out.connect(filter).connect(bus);
  music = { track, out, filter, voices: [], loop: 0, nextAt: c.currentTime + 0.4, timer: 0 };
  queueLoop();
}

function stopMusic() {
  if (!music || !ctx) return;
  const m = music;
  music = null;
  const now = ctx.currentTime;
  if (m.timer) clearTimeout(m.timer);
  m.out.gain.cancelScheduledValues(now);
  m.out.gain.setTargetAtTime(0, now, 0.5);
  for (const v of m.voices) if (v.end > now + 3) v.osc.stop(now + 3);
  setTimeout(() => m.out.disconnect(), 3500);
}

/** schedule one pass of the piece, then wake up shortly before it ends to queue the next */
function queueLoop() {
  if (!music || !ctx) return;
  const m = music;
  const t0 = m.nextAt;
  const len = m.track === 'canon' ? canonLoop(t0, m.loop) : twinkleLoop(t0, m.loop);
  m.loop++;
  m.nextAt = t0 + len;
  m.voices = m.voices.filter((v) => v.end > ctx!.currentTime);
  m.timer = setTimeout(queueLoop, Math.max((m.nextAt - ctx.currentTime - 2) * 1000, 100));
}

function canonLoop(t0: number, loop: number): number {
  const variant = loop % 4;
  const line = variant === 3 ? null : CANON.lines[variant === 1 ? 1 : 0];
  const up = variant === 2 ? 12 : 0;
  CANON.chords.forEach((chord, i) => {
    const t = t0 + i * CANON.step;
    for (const n of chord) padNote(n, t, CANON.step, 0.006);
    padNote(CANON.bass[i], t, CANON.step, 0.009);
    if (line) bellNote(line[i] + up, t + 0.05, up ? 0.022 : 0.03, 3.2);
  });
  return CANON.chords.length * CANON.step;
}

function twinkleLoop(t0: number, loop: number): number {
  const up = loop % 2 ? 12 : 0;
  const b = TWINKLE.beat;
  let t = t0;
  for (const [n, beats] of TWINKLE.melody) {
    bellNote(n + up, t, up ? 0.024 : 0.03, beats * b + 1.2);
    t += beats * b;
  }
  TWINKLE.chords.forEach((chord, i) => {
    const tc = t0 + i * 2 * b;
    for (const n of chord) padNote(n - 12, tc, 2 * b, 0.0045);
    bellNote(chord[0] - 12, tc, 0.012, 1.2);
  });
  return t - t0;
}

function keep(osc: OscillatorNode, end: number) {
  osc.stop(end);
  music!.voices.push({ osc, end });
}

/** soft space pad note: two slightly detuned voices, slow swell, long overlapping release */
function padNote(midi: number, t: number, dur: number, gain: number) {
  const c = ctx!;
  const f = mtof(midi);
  const g = c.createGain();
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(gain, t + Math.min(1.2, dur * 0.5));
  g.gain.setValueAtTime(gain, t + dur);
  g.gain.linearRampToValueAtTime(0, t + dur + 1.4);
  g.connect(music!.out);
  for (const [type, k] of [['sine', 1], ['triangle', 1.004]] as const) {
    const o = c.createOscillator();
    o.type = type;
    o.frequency.value = f * k;
    o.connect(g);
    o.start(t);
    keep(o, t + dur + 1.5);
  }
}

/** music-box / celesta bell: a sine with two quick high partials */
function bellNote(midi: number, t: number, gain: number, decay: number) {
  const c = ctx!;
  const f = mtof(midi);
  for (const [k, amp, d] of [[1, 1, decay], [2, 0.22, decay * 0.3], [4.02, 0.06, 0.25]] as const) {
    const o = c.createOscillator();
    o.frequency.value = f * k;
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain * amp, t + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0001, t + d);
    o.connect(g).connect(music!.out);
    o.start(t);
    keep(o, t + d + 0.05);
  }
}
