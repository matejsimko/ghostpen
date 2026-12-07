import { GestureRecognizer, type GestureRecognizerResult } from '@mediapipe/tasks-vision';
// Bundled locally: no CDN, works offline, nothing leaves the browser.
import wasmLoaderPath from '@mediapipe/tasks-vision/vision_wasm_internal.js?url';
import wasmBinaryPath from '@mediapipe/tasks-vision/vision_wasm_internal.wasm?url';

const MODEL =
  'https://storage.googleapis.com/mediapipe-models/gesture_recognizer/gesture_recognizer/float16/1/gesture_recognizer.task';

export type TrackResult = GestureRecognizerResult;

export async function createRecognizer(): Promise<GestureRecognizer> {
  const fileset = { wasmLoaderPath, wasmBinaryPath };
  const opts = (delegate: 'GPU' | 'CPU') => ({
    baseOptions: { modelAssetPath: MODEL, delegate },
    runningMode: 'VIDEO' as const,
    numHands: 2,
    minHandDetectionConfidence: 0.6,
    minHandPresenceConfidence: 0.6,
    minTrackingConfidence: 0.6,
  });
  let rec: GestureRecognizer;
  try {
    rec = await GestureRecognizer.createFromOptions(fileset, opts('GPU'));
  } catch (e) {
    console.warn('GPU delegate failed, falling back to CPU', e);
    rec = await GestureRecognizer.createFromOptions(fileset, opts('CPU'));
  }
  // The first inference compiles GPU shaders (up to seconds). Do it now, during
  // the loading state, instead of freezing the first frame a hand appears in.
  const warm = document.createElement('canvas');
  warm.width = warm.height = 64;
  warm.getContext('2d')!.fillRect(0, 0, 64, 64);
  rec.recognizeForVideo(warm, performance.now());
  return rec;
}

export async function openCamera(deviceId: string | null): Promise<MediaStream> {
  return navigator.mediaDevices.getUserMedia({
    audio: false,
    video: {
      ...(deviceId ? { deviceId: { exact: deviceId } } : { facingMode: 'user' }),
      // More pixels per finger = more precise landmarks; 60 fps = less lag.
      width: { ideal: 1280 },
      height: { ideal: 720 },
      frameRate: { ideal: 60 },
    },
  });
}

/**
 * Runs the recognizer exactly once per *new* camera frame (requestVideoFrameCallback),
 * instead of once per screen refresh, so no frame is skipped or processed twice.
 */
export function runOnFrames(
  video: HTMLVideoElement,
  recognizer: GestureRecognizer,
  onResult: (r: TrackResult, ms: number, detectMs: number) => void,
): () => void {
  let alive = true;
  let lastTs = 0;
  const step = () => {
    if (!alive) return;
    if (video.readyState >= 2) {
      const ts = Math.max(performance.now(), lastTs + 1);
      lastTs = ts;
      const t0 = performance.now();
      const r = recognizer.recognizeForVideo(video, ts);
      onResult(r, ts, performance.now() - t0);
    }
    schedule();
  };
  const schedule = () => {
    if ('requestVideoFrameCallback' in video) video.requestVideoFrameCallback(step);
    else requestAnimationFrame(step);
  };
  schedule();
  return () => {
    alive = false;
  };
}
