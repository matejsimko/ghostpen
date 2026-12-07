import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Engine, hoverSound } from '../engine/Engine';
import { applyVolume, sfx, unlockAudio } from '../engine/sfx';
import { PALETTE, get, set, setBrush, toggleEraser, useUI, type Brush, type Status, type Symmetry } from '../store';
import { Ghost } from './Ghost';
import type { WorldId } from '../engine/dive/Dive';

let engine: Engine | null = null;

const STATUS: Record<Status, string> = {
  loading: '⏳ Waking up the ghost…',
  'no-camera': '📷 No camera',
  'no-hand': '👋 Show me a hand',
  hover: '✍️ Hold it like a pen',
  drawing: '✍️ Drawing',
  erasing: '🧽 Wiping',
  grab: '🙌 Zoom & pan',
  mouse: '🖱️ Mouse mode',
};

const BRUSHES: { id: Brush; label: string; icon: string; key: string }[] = [
  { id: 'neon', label: 'Neon', icon: '💡', key: 'N' },
  { id: 'ink', label: 'Ink', icon: '✒️', key: 'I' },
  { id: 'marker', label: 'Marker', icon: '🖍️', key: 'K' },
  { id: 'eraser', label: 'Eraser', icon: '🧽', key: 'E' },
];

const SYMMETRY: Symmetry[] = [0, 2, 4, 6, 8];

const WORLDS: { id: WorldId; icon: string; label: string }[] = [
  { id: 'museum', icon: '🏛️', label: 'Museum' },
  { id: 'painting', icon: '🖼️', label: 'Painting' },
  { id: 'droste', icon: '🌀', label: 'Droste' },
  { id: 'fractal', icon: '🌌', label: 'Cosmos' },
  { id: 'candy', icon: '🍭', label: 'Candy' },
];

function Btn(props: { onClick: () => void; title: string; active?: boolean; disabled?: boolean; children: ReactNode; className?: string }) {
  return (
    <button
      data-airtap
      className={`tile ${props.active ? 'on' : ''} ${props.className ?? ''}`}
      onClick={props.onClick}
      title={props.title}
      aria-label={props.title}
      aria-pressed={props.active}
      disabled={props.disabled}
    >
      {props.children}
    </button>
  );
}

export function Studio() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const ui = useUI();

  useEffect(() => {
    const e = new Engine(canvasRef.current!, videoRef.current!);
    engine = e;
    e.start();
    return () => {
      e.dispose();
      if (engine === e) engine = null;
    };
  }, []);

  useKeyboard();

  // one soft tick for every button, whether clicked with a mouse or pinched in the air
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if ((e.target as Element | null)?.closest?.('[data-airtap], .panel button')) {
        unlockAudio();
        sfx.tap();
      }
    };
    addEventListener('click', onClick, true);
    // mouse hover gets the same glass-harp notes as hand hover
    const onOver = (e: PointerEvent) => {
      if (e.pointerType !== 'mouse') return;
      const el = (e.target as Element | null)?.closest?.('[data-airtap]');
      const from = (e.relatedTarget as Element | null)?.closest?.('[data-airtap]');
      if (el && el !== from && !(el as HTMLButtonElement).disabled) hoverSound(el);
    };
    addEventListener('pointerover', onOver, true);
    const unsub = useUI.subscribe((s, p) => {
      if (s.sound !== p.sound || s.volume !== p.volume) applyVolume();
    });
    return () => {
      removeEventListener('click', onClick, true);
      removeEventListener('pointerover', onOver, true);
      unsub();
    };
  }, []);

  const cycleSymmetry = () => set({ symmetry: SYMMETRY[(SYMMETRY.indexOf(get().symmetry) + 1) % SYMMETRY.length] });

  return (
    <div className={`studio ${ui.zen ? 'zen' : ''}`}>
      <video ref={videoRef} className="cam" playsInline muted />
      <canvas ref={canvasRef} className="stage" />

      <header className="hud hud-top">
        <button className="chip brand-chip" data-airtap onClick={() => set({ screen: 'landing' })} title="Back to start">
          <Ghost size={26} /> Ghostpen
        </button>
        <div className={`chip status status-${ui.status}`} role="status">
          {ui.dive && ui.status === 'drawing' ? '👀 Looking around' : ui.dive && ui.status === 'grab' ? '🙌 Diving' : STATUS[ui.status]}
          {ui.replaying && ' · ▶ replay'}
        </div>
        {ui.zoom !== null && !ui.dive && (
          <button className="chip zoom-chip" data-airtap onClick={() => engine?.resetView()} title="Back to 1× (✌️ hold · 0)">
            🔍 {ui.zoom.toFixed(1)}× <span>✌️ reset</span>
          </button>
        )}
        <div className="spacer" />
        <Btn title="Infinite dive (D)" active={ui.dive} onClick={() => engine?.setDive(!get().dive)}>
          ♾️<small>Dive</small>
        </Btn>
        <Btn title="Lift off to 3D (L)" active={ui.holo} onClick={() => engine?.setHolo(!get().holo)}>
          ✨<small>3D</small>
        </Btn>
        <Btn title="Record video (V)" active={ui.recording} className={ui.recording ? 'rec' : ''} onClick={() => engine?.toggleRecording()}>
          {ui.recording ? '⏹' : '🎬'}
          <small>{ui.recording ? 'Stop' : 'Rec'}</small>
        </Btn>
        <Btn title={ui.sound ? 'Sound on' : 'Sound off'} active={ui.sound} onClick={() => set({ sound: !ui.sound })}>
          {ui.sound ? '🔊' : '🔇'}
          <small>{ui.sound ? 'Sound' : 'Muted'}</small>
        </Btn>
        <Btn title="Save PNG (S)" onClick={() => engine?.savePNG()}>
          📸<small>Save</small>
        </Btn>
        <Btn title="Settings" active={ui.panel === 'settings'} onClick={() => set({ panel: ui.panel === 'settings' ? null : 'settings' })}>
          ⚙️<small>Tune</small>
        </Btn>
        <Btn title="Gestures & shortcuts (?)" active={ui.panel === 'help'} onClick={() => set({ panel: ui.panel === 'help' ? null : 'help' })}>
          ❓<small>Help</small>
        </Btn>
      </header>

      {ui.panel === 'help' && <HelpPanel />}
      {ui.panel === 'settings' && <SettingsPanel />}

      {ui.error && (
        <div className="banner" role="alert">
          {ui.error}
          <button className="link" onClick={() => set({ error: null })}>OK</button>
        </div>
      )}

      <Toast />

      {ui.dive ? (
        <footer className="hud hud-bottom dock dive-dock">
          <div className="dive-info" aria-live="polite">
            <span className="depth">level {ui.diveDepth}</span>
            <span className="caption">{ui.diveCaption}</span>
          </div>
          <div className="group">
            {WORLDS.map((w) => (
              <Btn key={w.id} title={w.label} active={ui.diveWorld === w.id} onClick={() => engine?.setDiveWorld(w.id)}>
                {w.icon}
                <small>{w.label}</small>
              </Btn>
            ))}
          </div>
          {ui.diveWorld === 'droste' && (
            <div className="group">
              <Btn title="Spiral your camera" active={ui.drosteSource === 'camera'} onClick={() => engine?.setDrosteSource('camera')}>
                📷<small>You</small>
              </Btn>
              <Btn title="Spiral a painting (tap again for the next one)" active={ui.drosteSource === 'art'} onClick={() => engine?.setDrosteSource('art')}>
                🎨<small>Art</small>
              </Btn>
            </div>
          )}
          <div className="group">
            <Btn title="Auto-dive" active={ui.autoDive} onClick={() => engine?.setAutoDive(!ui.autoDive)}>
              {ui.autoDive ? '⏩' : '⏸️'}
              <small>Auto</small>
            </Btn>
            <Btn title="Music: Pachelbel's Canon / Mozart's Twinkle variations" active={ui.diveMusic} onClick={() => engine?.setDiveMusic(!ui.diveMusic)}>
              🎵<small>Music</small>
            </Btn>
            <Btn title="Back to the surface (✌️ hold · 0)" onClick={() => engine?.resetView()}>
              🛟<small>Surface</small>
            </Btn>
            <Btn title="Back to paper (D)" onClick={() => engine?.setDive(false)} className="wide">
              ↩️ Paper
            </Btn>
          </div>
        </footer>
      ) : ui.holo ? (
        <footer className="hud hud-bottom dock holo-dock">
          <span className="hint">🤏 Pinch &amp; drag to spin · 🙌 two hands to resize · scroll to zoom</span>
          <Btn title="Back to 2D (L)" onClick={() => engine?.setHolo(false)} className="wide">
            ↩️ Back to paper
          </Btn>
        </footer>
      ) : (
        <footer className="hud hud-bottom dock">
          <div className="group swatches">
            {PALETTE.map((c, i) => (
              <button
                key={c}
                data-airtap
                className={`swatch ${!ui.rainbow && ui.color === c ? 'on' : ''}`}
                style={{ '--c': c } as React.CSSProperties}
                title={`Color ${i + 1}`}
                aria-label={`Color ${i + 1}`}
                onClick={() => set({ color: c, rainbow: false, ...(ui.brush === 'eraser' ? { brush: ui.lastInk } : {}) })}
              />
            ))}
            <button
              data-airtap
              className={`swatch rainbow ${ui.rainbow ? 'on' : ''}`}
              title="Rainbow (🤟)"
              aria-label="Rainbow"
              onClick={() => set({ rainbow: !ui.rainbow })}
            />
          </div>

          <div className="group">
            {BRUSHES.map((b) => (
              <Btn key={b.id} title={`${b.label} (${b.key})`} active={ui.brush === b.id} onClick={() => setBrush(b.id)}>
                {b.icon}
                <small>{b.label}</small>
              </Btn>
            ))}
          </div>

          <div className="group size">
            <Btn title="Thinner ([)" onClick={() => set({ size: Math.max(2, ui.size - 2) })}>−</Btn>
            <span className="size-dot" style={{ '--s': `${Math.min(ui.size, 34)}px`, '--c': ui.brush === 'eraser' ? '#fff' : ui.color } as React.CSSProperties} />
            <Btn title="Thicker (])" onClick={() => set({ size: Math.min(60, ui.size + 2) })}>+</Btn>
          </div>

          <div className="group">
            <Btn title="Mirror / kaleidoscope (M)" active={ui.symmetry > 0} onClick={cycleSymmetry}>
              🪞<small>{ui.symmetry ? `${ui.symmetry}×` : 'Mirror'}</small>
            </Btn>
            <Btn title="Undo (⌘Z)" disabled={!ui.canUndo} onClick={() => engine?.undo()}>
              ↩️<small>Undo</small>
            </Btn>
            <Btn title="Redo (⇧⌘Z)" disabled={!ui.canRedo} onClick={() => engine?.redo()}>
              ↪️<small>Redo</small>
            </Btn>
            <Btn title="Replay timelapse (R)" active={ui.replaying} onClick={() => engine?.toggleReplay()}>
              ▶️<small>Replay</small>
            </Btn>
            <Btn title="Wipe the page (C)" onClick={() => engine?.clear()}>
              🧹<small>Wipe</small>
            </Btn>
          </div>
        </footer>
      )}

      {ui.zen && (
        <button className="chip unzen" data-airtap onClick={() => set({ zen: false })}>
          Show UI (H)
        </button>
      )}
    </div>
  );
}

function Toast() {
  const t = useUI((s) => s.toast);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!t) return;
    setVisible(true);
    const id = setTimeout(() => setVisible(false), 1400);
    return () => clearTimeout(id);
  }, [t]);
  return (
    <div className={`toast ${visible ? 'show' : ''}`} aria-live="polite">
      {t?.text}
    </div>
  );
}

function HelpPanel() {
  const rows: [string, string][] = [
    ['✍️ Pen grip', 'Thumb + index + middle fingertips together, like holding a pen: draws'],
    ['🤏 Pinch over a button', 'Thumb + index: presses it'],
    ['🖐️ Open palm', 'Sponge eraser: wipe like a whiteboard'],
    ['🙌 Pinch with both hands', 'Zoom and pan. Pen size stays the same on screen, so zoom in for detail'],
    ['✌️ Hold peace sign', 'Fly back to 1× zoom'],
    ['🤟 Hold rock on', 'Rainbow ink'],
    ['♾️ Dive', 'Endless zoom worlds. 🙌 Pull both hands apart to fall deeper, push together to climb out, ✍️ grip and drag to look around. Mouse: scroll and drag'],
    ['Mouse / pen', 'Draw. Space+drag or middle-drag pans, ⌘/ctrl+scroll zooms'],
    ['Keys', 'N I K E brushes · 1–7 colors · [ ] size · M mirror · R replay · C wipe · L lift off to 3D · D dive · S save · V record · 0 reset zoom · H hide UI'],
  ];
  return (
    <aside className="panel" aria-label="Help">
      <h2>How to haunt the page</h2>
      <dl>
        {rows.map(([k, v]) => (
          <div key={k} className="row">
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      <p className="tip">Tip: keep your hand a forearm's length from the camera, in good light. Bigger hand in frame = steadier line.</p>
    </aside>
  );
}

function SettingsPanel() {
  const ui = useUI();
  return (
    <aside className="panel" aria-label="Settings">
      <h2>Tune the ghost</h2>
      <Range label="Smoothness" hint="steadier ↔ snappier" value={ui.smoothness} onChange={(v) => set({ smoothness: v })} />
      <div className="field">
        <span>Pen grip</span>
        <div className="seg" role="radiogroup">
          {([3, 2] as const).map((g) => (
            <button key={g} role="radio" aria-checked={ui.grip === g} className={ui.grip === g ? 'on' : ''} onClick={() => set({ grip: g })}>
              {g === 3 ? '✍️ 3 fingers (pen)' : '🤏 2 fingers (pinch)'}
            </button>
          ))}
        </div>
      </div>
      <Range label="Grip sensitivity" hint="tight ↔ loose" value={ui.sensitivity} onChange={(v) => set({ sensitivity: v })} />
      <Range label="Camera" hint="hidden ↔ visible" value={ui.cameraOpacity} onChange={(v) => set({ cameraOpacity: v })} />
      <Range label="Sound volume" hint="quiet ↔ louder" value={ui.volume} onChange={(v) => set({ volume: v, sound: v > 0 })} />
      {ui.cameras.length > 1 && (
        <label className="field">
          <span>Camera device</span>
          <select value={ui.cameraId ?? ''} onChange={(e) => engine?.switchCamera(e.target.value)}>
            {ui.cameras.map((c, i) => (
              <option key={c.deviceId} value={c.deviceId}>
                {c.label || `Camera ${i + 1}`}
              </option>
            ))}
          </select>
        </label>
      )}
      <label className="check">
        <input type="checkbox" checked={ui.showSkeleton} onChange={(e) => set({ showSkeleton: e.target.checked })} />
        Show hand skeleton
      </label>
      <label className="check">
        <input type="checkbox" checked={ui.debug} onChange={(e) => set({ debug: e.target.checked })} />
        Nerd stats (fps, grip ratio, fingers)
      </label>
    </aside>
  );
}

function Range(p: { label: string; hint: string; value: number; onChange: (v: number) => void }) {
  return (
    <label className="field">
      <span>
        {p.label} <em>{p.hint}</em>
      </span>
      <input type="range" min={0} max={1} step={0.01} value={p.value} onChange={(e) => p.onChange(+e.target.value)} />
    </label>
  );
}

function useKeyboard() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
      const mod = e.metaKey || e.ctrlKey;
      const k = e.key.toLowerCase();
      if (mod && k === 'z') {
        e.preventDefault();
        if (e.shiftKey) engine?.redo();
        else engine?.undo();
        return;
      }
      if (mod) return;
      const s = get();
      if (k >= '1' && k <= '7') set({ color: PALETTE[+k - 1], rainbow: false });
      else if (k === 'n') setBrush('neon');
      else if (k === 'i') setBrush('ink');
      else if (k === 'k') setBrush('marker');
      else if (k === 'e') toggleEraser();
      else if (k === '[') set({ size: Math.max(2, s.size - 2) });
      else if (k === ']') set({ size: Math.min(60, s.size + 2) });
      else if (k === 'm') set({ symmetry: SYMMETRY[(SYMMETRY.indexOf(s.symmetry) + 1) % SYMMETRY.length] });
      else if (k === 'r') engine?.toggleReplay();
      else if (k === 'c') engine?.clear();
      else if (k === 'l') engine?.setHolo(!s.holo);
      else if (k === 'd') engine?.setDive(!s.dive);
      else if (k === 's') engine?.savePNG();
      else if (k === 'v') engine?.toggleRecording();
      else if (k === '0') engine?.resetView();
      else if (k === 'h') set({ zen: !s.zen });
      else if (k === '?') set({ panel: s.panel === 'help' ? null : 'help' });
      else if (k === 'escape') set({ panel: null });
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, []);
}
