# 👻 Ghostpen

**Draw in thin air.** Pinch your fingers in front of your webcam and it becomes a pen: neon ink, mirror mandalas, and doodles that lift off into a spinning 3D hologram.

Hand tracking runs 100% in your browser (MediaPipe, bundled locally). Your camera feed never leaves the tab.

## Gestures

| Gesture | Does |
|---|---|
| 🤏 Pinch (thumb + index) | Draw. Pinch over a button to press it |
| 🖐️ Open palm | Sponge eraser: wipe like a whiteboard |
| 🙌 Pinch with both hands | Zoom and pan (in 3D: resize) |
| ✌️ Hold peace sign | Fly back to 1× zoom |
| 🤟 Hold rock on | Rainbow ink |

Pen size is in screen pixels: zoom in and you draw finer detail, not giant blobs.

Mouse, trackpad and Apple Pencil / stylus (with pressure) work too. Press `?` in the app for all keyboard shortcuts.

## How the accuracy works

- **Pinch on 3D world landmarks**: thumb-to-index distance divided by palm size, so it does not drift with distance from the camera or hand rotation.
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
