# 👻 Ghostpen

**Draw in thin air.** Hold an invisible pen in front of your webcam and it draws: neon ink, mirror mandalas, and doodles that lift off into a spinning 3D hologram.

Hand tracking runs 100% in your browser (MediaPipe, bundled locally). Your camera feed never leaves the tab.

## Gestures

| Gesture | Does |
|---|---|
| ✍️ Pen grip (thumb + index + middle fingertips together) | Draw. A 2-finger mode is in ⚙️ Tune |
| 🤏 Pinch (thumb + index) over a button | Press it |
| 🖐️ Open palm (4 straight fingers) | Sponge eraser: wipe like a whiteboard |
| 🙌 Pinch with both hands | Zoom and pan (in 3D: resize, in ♾️ Dive: pull apart to fall deeper) |
| ✌️ Hold peace sign | Fly back to 1× zoom (in ♾️ Dive: back to the surface) |
| 🤟 Hold rock on | Rainbow ink |

Pen size is in screen pixels: zoom in and you draw finer detail, not giant blobs.

Mouse, trackpad and Apple Pencil / stylus (with pressure) work too. Press `?` in the app for all keyboard shortcuts.

## ♾️ Dive

Endless zoom worlds (`D`). Pull both hands apart to fall deeper, push them together to climb back out, grip and drag to look around; with a mouse, scroll and drag. It also drifts in slowly on its own (⏩ Auto).

- 🏛️ **Museum**: a neon gallery whose far doorway opens into the same gallery, 0.4× smaller, forever. Paintings on the walls, rotating marble and bronze statues.
- 🖼️ **Painting**: every masterpiece has the next one hanging at its most interesting spot (Fuji, an eye, a church tower…). Fall through frame after frame.
- 🌀 **Droste**: the Escher “Print Gallery” spiral, made from your live camera or a painting.
- 🌌 **Cosmos**: a fractal nebula that never runs out of detail.
- 🍭 **Candy** (for kids): a rainbow tunnel of smiling bubbles, stars, hearts and flowers that bounce, blink and spin.

Every world is built so that one level deeper looks exactly like the start, so the zoom never ends and never loses precision. Paintings are public domain (The Met Open Access), statues CC0 (Poly Haven); see [CREDITS.md](CREDITS.md).

## Sound

Soft procedural sci-fi effects, synthesized live with Web Audio (no sound files): a hum that swells with pen speed, a swoosh for the palm sponge, glassy ticks for buttons, a rising swell for Lift off. Hovering buttons plays a glass-harp note pitched by position (sweep the dock = a pentatonic scale); spinning the hologram drives a gyroscope whoosh with a soft click every 30°; zoom steps tick lower as things grow; an almost-silent projector pad breathes while the hologram is open; in ♾️ Dive calm classical music plays instead of effects: Pachelbel's Canon in D as a slow space pad with bells (Mozart's “Ah vous dirai-je, Maman” / Twinkle theme as a music box in 🍭 Candy). Both are public-domain compositions played live from the notes, no recordings; the sound opens up while you fall and mellows when you float. 🎵 turns it off. Sine/triangle tones on a pentatonic scale, soft attacks, low-pass, spacey reverb and a compressor, so it stays gentle. 🔊 toggles it, volume lives in ⚙️ Tune.

## How the accuracy works

- **Grip on 3D world landmarks**: the widest gap between the gripping fingertips divided by palm size, so it does not drift with distance from the camera or hand rotation. The pen tip is always the thumb–index midpoint: the middle finger only switches the pen on, because it is often hidden behind the index and its position is guessed.
- **Geometric palm detection**: the sponge checks that 4 fingers are straight in 3D instead of trusting a learned label, with time-based hysteresis so fast wipes don't stutter.
- **Hysteresis**: engages instantly, releases only after 2 frames clearly open, so the line does not flicker on and off.
- **Release-tail trimming**: the frames recorded while your fingers are already opening are dropped, so strokes don't end in a smear.
- **One Euro filter** on the pen point: steady when slow, low lag when fast.
- **One inference per camera frame** (`requestVideoFrameCallback`), 720p @ 60 fps requested, GPU delegate.
- **Exact cover-crop + mirror mapping**: the cursor lands precisely under your fingertips, edges included.
- **Approach ring**: the cursor ring tightens as your fingers close, so you feel the "click" before it happens.

Tune smoothness and pinch sensitivity in ⚙️ *Tune*. Turn on *Nerd stats* to see live pinch ratio, fps and inference time.

## Develop

```bash
npm install
npm run dev     # http://localhost:5173
npm test        # unit tests (filters, pinch, geometry, history, replay)
npm run build   # static site in dist/, deployable anywhere (relative paths)
```

Stack: Vite, TypeScript, React, MediaPipe Tasks Vision, perfect-freehand, Three.js (lazy-loaded for the hologram), Zustand.

`legacy/aircanvas.html` is the original single-file prototype.
