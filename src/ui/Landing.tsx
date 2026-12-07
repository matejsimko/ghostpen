import { unlockAudio } from '../engine/sfx';
import { set } from '../store';
import { Ghost } from './Ghost';

const MOVES = [
  { emoji: '✍️', title: 'Hold an invisible pen', text: 'Bring thumb, index and middle fingertips together and write. Open them to lift the pen.' },
  { emoji: '🙌', title: 'Two hands to zoom', text: 'Pinch with both hands and pull apart, like stretching taffy.' },
  { emoji: '🖐️', title: 'Open palm = sponge', text: 'Show your whole palm and wipe, like a whiteboard.' },
  { emoji: '✌️', title: 'Peace = fly home', text: 'Hold ✌️ to zoom back to where you started.' },
  { emoji: '🤟', title: 'Rock on = rainbow', text: 'Because why not.' },
  { emoji: '✨', title: 'Lift off to 3D', text: 'Your doodle turns into a spinning neon hologram.' },
  { emoji: '♾️', title: 'Dive forever', text: 'Pull your hands apart to fall through an endless museum, masterpieces, a Droste spiral of you, and a fractal cosmos.' },
];

export function Landing() {
  const go = (useCamera: boolean) => {
    unlockAudio(); // the click is the user gesture browsers require before any sound
    set({ screen: 'studio', useCamera, status: useCamera ? 'loading' : 'mouse' });
  };

  return (
    <main className="landing">
      <svg className="landing-scribble" viewBox="0 0 1200 800" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
        <path
          className="scribble scribble-a"
          d="M80 620 C 220 420, 330 700, 470 520 S 700 300, 820 480 S 1050 640, 1140 380"
        />
        <path className="scribble scribble-b" d="M160 180 c 60 -80 160 -60 150 20 c -10 70 -120 90 -110 10 c 8 -60 120 -70 170 -20" />
        <path className="scribble scribble-c" d="M900 160 l 30 70 l 75 6 l -58 48 l 20 72 l -64 -40 l -62 42 l 18 -72 l -58 -46 l 75 -8 z" />
      </svg>

      <section className="hero">
        <div className="brand">
          <Ghost size={56} className="float" />
          <span>Ghostpen</span>
        </div>
        <h1>
          Draw in <em>thin&nbsp;air.</em>
        </h1>
        <p className="lede">
          Hold an invisible pen and your webcam does the rest. Neon ink, mirror mandalas, and doodles that lift off into
          3D. No app, no account, no stylus.
        </p>
        <div className="cta">
          <button className="btn btn-primary" onClick={() => go(true)}>
            👻 Summon the pen
          </button>
          <button className="btn btn-ghost" onClick={() => go(false)}>
            or doodle with a mouse
          </button>
        </div>
        <p className="privacy">🔒 Hand tracking runs on your device. Your camera never leaves this tab.</p>
      </section>

      <section className="moves" aria-label="Gestures">
        {MOVES.map((m) => (
          <article key={m.title} className="move">
            <span className="move-emoji">{m.emoji}</span>
            <h3>{m.title}</h3>
            <p>{m.text}</p>
          </article>
        ))}
      </section>

      <footer className="foot">Works best in Chrome, Edge or Safari, in a well-lit room, with your hand a forearm's length from the camera.</footer>
    </main>
  );
}
