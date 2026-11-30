import type { Adjust, Chroma, Clip, Crop, EffectStyle, EffectType, Mask, Project, ShapeStyle, ShapeType, TextStyle, Track, Transform } from './types';

export const uid = (p = '') => p + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

export const ASPECTS = {
  '16:9': [1920, 1080],
  '9:16': [1080, 1920],
  '1:1': [1080, 1080],
  '4:5': [1080, 1350],
  '4:3': [1440, 1080],
  '21:9': [2560, 1080],
} as const;
export type AspectKey = keyof typeof ASPECTS;

export const defaultTransform = (): Transform => ({ x: 0, y: 0, scale: 1, rotation: 0, opacity: 1, flipX: false, flipY: false });
export const defaultAdjust = (): Adjust => ({ brightness: 0, contrast: 0, saturation: 0, temperature: 0, tint: 0, hue: 0, vignette: 0, fade: 0, sharpen: 0, highlights: 0, shadows: 0 });
export const defaultChroma = (): Chroma => ({ enabled: false, color: [0, 1, 0], similarity: 0.32, smoothness: 0.08, spill: 0.5 });
export const defaultCrop = (): Crop => ({ l: 0, t: 0, r: 0, b: 0 });
export const defaultMask = (): Mask => ({ type: 'none', x: 0, y: 0, rotation: 0, width: 0.6, height: 0.6, feather: 0.15, invert: false });
export const defaultText = (): TextStyle => ({
  content: 'NEON', font: 'Geist Variable', size: 120, weight: 700, color: '#ffffff',
  glow: 0.6, glowColor: '#00f0ff', stroke: 0, strokeColor: '#000000', shadow: 0, shadowColor: '#000000',
  align: 'center', box: false, boxColor: 'rgba(0,0,0,0.55)', tracking: 0, anim: 'fade', animDur: 0.5,
});
export const defaultShape = (shape: ShapeType = 'rect'): ShapeStyle => ({
  shape, width: shape === 'line' ? 600 : 420, height: shape === 'line' ? 10 : 420, radius: 24,
  fill: '#00f0ff', fillOn: shape !== 'line', stroke: shape === 'line' ? 10 : 0, strokeColor: '#ffffff', glow: 0.6, glowColor: '#00f0ff',
});
export const defaultEffect = (type: EffectType): EffectStyle => ({ type, intensity: 0.6, speed: 1 });

export function baseClip(trackId: string, start: number, duration: number): Clip {
  return {
    id: uid('c_'), trackId, kind: 'media', start, in: 0, duration, speed: 1, curve: null,
    transform: defaultTransform(), blend: 'normal', volume: 1, muted: false, fadeIn: 0, fadeOut: 0,
    adjust: defaultAdjust(), filter: 'none', filterAmount: 1, lut: null, chroma: defaultChroma(),
    crop: defaultCrop(), mask: defaultMask(), bgFill: 'none', bgColor: '#000000',
    tIn: { type: 'none', duration: 0.5 }, tOut: { type: 'none', duration: 0.5 }, xfade: { type: 'none', duration: 0.6 },
    kf: {}, reversedFrom: null,
  };
}

/** Completa campos de proyectos guardados con versiones anteriores. */
export function migrateProject(input: Project): Project {
  const p = input as Project & { version: number };
  // v1 → v2: mismos campos de tiempo (segundos en rejilla de frames), más luts/mask/crop/xfade
  p.version = 2;
  p.luts ??= [];
  p.markers ??= [];
  p.clips = p.clips.map((c) => {
    const b = baseClip(c.trackId, c.start, c.duration);
    const m: Clip = { ...b, ...c, id: c.id };
    m.transform = { ...b.transform, ...c.transform };
    m.adjust = { ...b.adjust, ...c.adjust };
    m.crop = { ...b.crop, ...(c.crop ?? {}) };
    m.mask = { ...b.mask, ...(c.mask ?? {}) };
    m.xfade = { ...b.xfade, ...(c.xfade ?? {}) };
    if (m.text) m.text = { ...defaultText(), ...m.text };
    return m;
  });
  return p;
}

export function newProject(name = 'Proyecto sin título'): Project {
  const tracks: Track[] = [
    { id: uid('t_'), kind: 'text', name: 'Texto', muted: false, hidden: false, locked: false },
    { id: uid('t_'), kind: 'video', name: 'Efectos', muted: false, hidden: false, locked: false },
    { id: uid('t_'), kind: 'video', name: 'Overlay', muted: false, hidden: false, locked: false },
    { id: uid('t_'), kind: 'video', name: 'Principal', muted: false, hidden: false, locked: false },
    { id: uid('t_'), kind: 'audio', name: 'Música', muted: false, hidden: false, locked: false },
    { id: uid('t_'), kind: 'audio', name: 'Voz', muted: false, hidden: false, locked: false },
  ];
  return { format: 'neon-project', version: 2, name, width: 1920, height: 1080, fps: 30, background: '#000000', tracks, clips: [], markers: [], luts: [] };
}

export const projectDuration = (p: Project) => p.clips.reduce((m, c) => Math.max(m, c.start + c.duration), 0);

/** Pista principal: la pista de vídeo más baja (magnética, como en VN). */
export const mainTrackId = (p: Project) => [...p.tracks].reverse().find((t) => t.kind === 'video')?.id ?? null;
