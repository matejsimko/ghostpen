import { create } from 'zustand';
import type { Grip } from './engine/pinch';
import type { WorldId } from './engine/dive/Dive';

export type Brush = 'ink' | 'neon' | 'marker' | 'eraser';
export type Symmetry = 0 | 2 | 4 | 6 | 8;
export type Status = 'loading' | 'no-camera' | 'no-hand' | 'hover' | 'drawing' | 'erasing' | 'grab' | 'mouse';

export const PALETTE = ['#f5f3ff', '#7cf7d4', '#5ab8ff', '#b388ff', '#ff6bcb', '#ff8a4c', '#ffe15c'];

export interface UIState {
  screen: 'landing' | 'studio';
  useCamera: boolean;
  status: Status;
  error: string | null;

  brush: Brush;
  /** brush the eraser toggle returns to */
  lastInk: Exclude<Brush, 'eraser'>;
  color: string;
  rainbow: boolean;
  size: number;
  symmetry: Symmetry;

  cameraOpacity: number;
  smoothness: number;
  sensitivity: number;
  /** fingers that must touch to draw: 3 = thumb + index + middle, like holding a pen */
  grip: Grip;
  showSkeleton: boolean;
  sound: boolean;
  volume: number;
  debug: boolean;
  cameras: MediaDeviceInfo[];
  cameraId: string | null;

  /** current zoom, or null when at the home view */
  zoom: number | null;
  holo: boolean;
  /** ∞ Dive: endless zoom worlds */
  dive: boolean;
  diveWorld: WorldId;
  autoDive: boolean;
  /** classical background music in the dive */
  diveMusic: boolean;
  diveDepth: number;
  diveCaption: string;
  drosteSource: 'camera' | 'art';
  recording: boolean;
  replaying: boolean;
  zen: boolean;
  panel: 'help' | 'settings' | null;
  canUndo: boolean;
  canRedo: boolean;
  toast: { text: string; id: number } | null;
}

export const useUI = create<UIState>(() => ({
  screen: 'landing',
  useCamera: true,
  status: 'loading',
  error: null,

  brush: 'neon',
  lastInk: 'neon',
  color: PALETTE[1],
  rainbow: false,
  size: 10,
  symmetry: 0,

  cameraOpacity: 0.55,
  smoothness: 0.6,
  sensitivity: 0.5,
  grip: 3,
  showSkeleton: true,
  sound: true,
  volume: 0.6,
  debug: false,
  cameras: [],
  cameraId: null,

  zoom: null,
  holo: false,
  dive: false,
  diveWorld: 'museum',
  autoDive: true,
  diveMusic: true,
  diveDepth: 0,
  diveCaption: '',
  drosteSource: 'camera',
  recording: false,
  replaying: false,
  zen: false,
  panel: null,
  canUndo: false,
  canRedo: false,
  toast: null,
}));

export const set = useUI.setState;
export const get = useUI.getState;

let toastId = 0;
export function toast(text: string) {
  set({ toast: { text, id: ++toastId } });
}

export function setBrush(brush: Brush) {
  set(brush === 'eraser' ? { brush } : { brush, lastInk: brush });
}

export function toggleEraser() {
  const s = get();
  setBrush(s.brush === 'eraser' ? s.lastInk : 'eraser');
}
