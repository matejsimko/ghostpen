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
let noiseBuf: AudioBuffer;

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
  /** a hand appeared after a while: little ghostly hello */
  hello() {
    if (!live()) return;
    tone({ freq: note(7), to: note(9), decay: 0.3, gain: 0.04, attack: 0.04 });
    tone({ freq: note(14), at: 0.08, decay: 0.4, gain: 0.03, attack: 0.03 });
  },
};
