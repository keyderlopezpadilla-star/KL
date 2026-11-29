/** Modelo de datos de NEON Studio. Formato .neon versionado (compartible con la futura app iOS). */

export type TrackKind = 'video' | 'audio' | 'text';
export type AssetKind = 'video' | 'audio' | 'image';
export type Ease = 'linear' | 'easeIn' | 'easeOut' | 'easeInOut' | 'hold';
export type AnimProp = 'x' | 'y' | 'scale' | 'rotation' | 'opacity' | 'volume';
export type BlendMode = 'normal' | 'screen' | 'add' | 'multiply';
export type TransitionType = 'none' | 'fade' | 'zoom' | 'slide' | 'spin' | 'glitch' | 'flash' | 'blur';
export type TextAnim = 'none' | 'fade' | 'pop' | 'rise' | 'type' | 'flicker';

export interface Asset {
  id: string;
  kind: AssetKind;
  name: string;
  /** URL reproducible (neon-media:// o blob:) */
  url: string;
  /** Ruta absoluta en disco (persistencia del proyecto) */
  path?: string;
  duration: number;
  width: number;
  height: number;
  hasAudio: boolean;
  thumbs: string[];
  /** Picos de audio normalizados 0..1 */
  peaks: number[];
  peaksRate: number;
}

export interface Keyframe { t: number; v: number; ease: Ease }

export interface Transform { x: number; y: number; scale: number; rotation: number; opacity: number; flipX: boolean }

export interface Adjust {
  brightness: number; contrast: number; saturation: number; temperature: number;
  tint: number; hue: number; vignette: number; fade: number; sharpen: number;
}

export interface Chroma { enabled: boolean; color: [number, number, number]; similarity: number; smoothness: number; spill: number }

export interface Transition { type: TransitionType; duration: number }

export interface TextStyle {
  content: string; font: string; size: number; weight: number; color: string;
  glow: number; glowColor: string; stroke: number; strokeColor: string;
  align: 'left' | 'center' | 'right'; box: boolean; boxColor: string; tracking: number;
  anim: TextAnim; animDur: number;
}

export interface Clip {
  id: string;
  trackId: string;
  kind: 'media' | 'text';
  assetId?: string;
  /** Inicio en la línea de tiempo (s) */
  start: number;
  /** Punto de entrada en el medio fuente (s) */
  in: number;
  /** Duración en la línea de tiempo (s) */
  duration: number;
  speed: number;
  transform: Transform;
  blend: BlendMode;
  volume: number;
  fadeIn: number;
  fadeOut: number;
  adjust: Adjust;
  filter: string;
  filterAmount: number;
  chroma: Chroma;
  tIn: Transition;
  tOut: Transition;
  kf: Partial<Record<AnimProp, Keyframe[]>>;
  text?: TextStyle;
  label?: string;
}

export interface Track { id: string; kind: TrackKind; name: string; muted: boolean; hidden: boolean; locked: boolean }

export interface Project {
  format: 'neon-project';
  version: 1;
  name: string;
  width: number;
  height: number;
  fps: number;
  background: string;
  tracks: Track[];
  clips: Clip[];
  markers: number[];
}

export interface ProjectFile extends Project { assets: Omit<Asset, 'url' | 'thumbs'>[] }
