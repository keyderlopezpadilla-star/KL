/** Modelo de datos de NEON Studio. Formato .neon versionado (compartible con la futura app iOS). */

export type TrackKind = 'video' | 'audio' | 'text';
export type AssetKind = 'video' | 'audio' | 'image';
export type ClipKind = 'media' | 'text' | 'shape' | 'effect';
export type Ease = 'linear' | 'easeIn' | 'easeOut' | 'easeInOut' | 'hold';
export type AnimProp = 'x' | 'y' | 'scale' | 'rotation' | 'opacity' | 'volume';
export type BlendMode = 'normal' | 'screen' | 'add' | 'multiply';
export type TransitionType = 'none' | 'fade' | 'zoom' | 'slide' | 'spin' | 'glitch' | 'flash' | 'blur';
export type XfadeType = 'none' | 'dissolve' | 'dip' | 'push' | 'wipe' | 'zoom' | 'spin' | 'glitch' | 'flash' | 'blur';
export type TextAnim = 'none' | 'fade' | 'pop' | 'rise' | 'type' | 'flicker';
export type MaskType = 'none' | 'linear' | 'mirror' | 'circle' | 'rect';
export type BgFill = 'none' | 'blur' | 'color';
export type ShapeType = 'rect' | 'ellipse' | 'triangle' | 'line' | 'star' | 'heart';
export type EffectType =
  | 'shake' | 'rgb' | 'glitch' | 'vhs' | 'pulse' | 'pixel' | 'mirror' | 'kaleido' | 'grain'
  | 'bloom' | 'strobe' | 'wave' | 'bulge' | 'blur' | 'bw' | 'adjust';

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
export interface Transform { x: number; y: number; scale: number; rotation: number; opacity: number; flipX: boolean; flipY: boolean }
export interface Adjust {
  brightness: number; contrast: number; saturation: number; temperature: number;
  tint: number; hue: number; vignette: number; fade: number; sharpen: number;
  highlights: number; shadows: number;
}
export interface Chroma { enabled: boolean; color: [number, number, number]; similarity: number; smoothness: number; spill: number }
export interface Transition { type: TransitionType; duration: number }
export interface Xfade { type: XfadeType; duration: number }
/** Fracciones recortadas de cada lado (0..1) */
export interface Crop { l: number; t: number; r: number; b: number }
/** Coordenadas en el espacio del clip: centro (-0.5..0.5), tamaño relativo, difuminado 0..1 */
export interface Mask { type: MaskType; x: number; y: number; rotation: number; width: number; height: number; feather: number; invert: boolean }
/** Curva de velocidad: multiplicadores equiespaciados a lo largo del clip (interpolación suave) */
export interface SpeedCurve { preset: string; points: number[] }
export interface LutRef { id: string; amount: number }

export interface TextStyle {
  content: string; font: string; size: number; weight: number; color: string;
  glow: number; glowColor: string; stroke: number; strokeColor: string;
  shadow: number; shadowColor: string;
  align: 'left' | 'center' | 'right'; box: boolean; boxColor: string; tracking: number;
  anim: TextAnim; animDur: number;
}

export interface ShapeStyle {
  shape: ShapeType; width: number; height: number; radius: number;
  fill: string; fillOn: boolean; stroke: number; strokeColor: string; glow: number; glowColor: string;
}

export interface EffectStyle { type: EffectType; intensity: number; speed: number }

export interface Clip {
  id: string;
  trackId: string;
  kind: ClipKind;
  assetId?: string;
  /** Inicio en la línea de tiempo (s) */
  start: number;
  /** Punto de entrada en el medio fuente (s) */
  in: number;
  /** Duración en la línea de tiempo (s) */
  duration: number;
  speed: number;
  curve: SpeedCurve | null;
  transform: Transform;
  blend: BlendMode;
  volume: number;
  muted: boolean;
  fadeIn: number;
  fadeOut: number;
  adjust: Adjust;
  filter: string;
  filterAmount: number;
  lut: LutRef | null;
  chroma: Chroma;
  crop: Crop;
  mask: Mask;
  bgFill: BgFill;
  bgColor: string;
  tIn: Transition;
  tOut: Transition;
  /** Transición desde el clip anterior de la misma pista */
  xfade: Xfade;
  kf: Partial<Record<AnimProp, Keyframe[]>>;
  text?: TextStyle;
  shape?: ShapeStyle;
  effect?: EffectStyle;
  /** Si el clip usa una versión invertida, referencia al original para poder deshacerlo */
  reversedFrom?: { assetId: string; in: number } | null;
  label?: string;
}

export interface Track { id: string; kind: TrackKind; name: string; muted: boolean; hidden: boolean; locked: boolean }

export interface LutFile { id: string; name: string; path?: string }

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
  luts: LutFile[];
}

export interface ProjectFile extends Project { assets: Omit<Asset, 'url' | 'thumbs'>[] }
