import type { Adjust, Chroma, Clip, Project, TextStyle, Track, Transform } from './types';

export const uid = (p = '') => p + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

export const ASPECTS = {
  '16:9': [1920, 1080],
  '9:16': [1080, 1920],
  '1:1': [1080, 1080],
  '4:5': [1080, 1350],
  '21:9': [2560, 1080],
} as const;
export type AspectKey = keyof typeof ASPECTS;

export const defaultTransform = (): Transform => ({ x: 0, y: 0, scale: 1, rotation: 0, opacity: 1, flipX: false });
export const defaultAdjust = (): Adjust => ({ brightness: 0, contrast: 0, saturation: 0, temperature: 0, tint: 0, hue: 0, vignette: 0, fade: 0, sharpen: 0 });
export const defaultChroma = (): Chroma => ({ enabled: false, color: [0, 1, 0], similarity: 0.32, smoothness: 0.08, spill: 0.5 });
export const defaultText = (): TextStyle => ({
  content: 'NEON', font: 'Geist Variable', size: 120, weight: 700, color: '#ffffff',
  glow: 0.6, glowColor: '#00f0ff', stroke: 0, strokeColor: '#000000',
  align: 'center', box: false, boxColor: 'rgba(0,0,0,0.55)', tracking: 0, anim: 'fade', animDur: 0.5,
});

export function baseClip(trackId: string, start: number, duration: number): Clip {
  return {
    id: uid('c_'), trackId, kind: 'media', start, in: 0, duration, speed: 1,
    transform: defaultTransform(), blend: 'normal', volume: 1, fadeIn: 0, fadeOut: 0,
    adjust: defaultAdjust(), filter: 'none', filterAmount: 1, chroma: defaultChroma(),
    tIn: { type: 'none', duration: 0.5 }, tOut: { type: 'none', duration: 0.5 }, kf: {},
  };
}

export function newProject(name = 'Proyecto sin título'): Project {
  const tracks: Track[] = [
    { id: uid('t_'), kind: 'text', name: 'Texto', muted: false, hidden: false, locked: false },
    { id: uid('t_'), kind: 'video', name: 'Overlay', muted: false, hidden: false, locked: false },
    { id: uid('t_'), kind: 'video', name: 'Principal', muted: false, hidden: false, locked: false },
    { id: uid('t_'), kind: 'audio', name: 'Música', muted: false, hidden: false, locked: false },
    { id: uid('t_'), kind: 'audio', name: 'Voz', muted: false, hidden: false, locked: false },
  ];
  return { format: 'neon-project', version: 1, name, width: 1920, height: 1080, fps: 30, background: '#000000', tracks, clips: [], markers: [] };
}

export const projectDuration = (p: Project) => p.clips.reduce((m, c) => Math.max(m, c.start + c.duration), 0);
