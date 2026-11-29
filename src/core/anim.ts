import type { AnimProp, Clip, Ease, Keyframe } from './types';

const EASE: Record<Ease, (x: number) => number> = {
  linear: (x) => x,
  easeIn: (x) => x * x * x,
  easeOut: (x) => 1 - Math.pow(1 - x, 3),
  easeInOut: (x) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2),
  hold: () => 0,
};

export function staticValue(c: Clip, p: AnimProp): number {
  return p === 'volume' ? c.volume : c.transform[p];
}

/** Valor de una propiedad en el tiempo local del clip (s). Interpola con el easing del keyframe de origen. */
export function valueAt(c: Clip, p: AnimProp, local: number): number {
  const ks = c.kf[p];
  if (!ks || ks.length === 0) return staticValue(c, p);
  if (local <= ks[0].t) return ks[0].v;
  const last = ks[ks.length - 1];
  if (local >= last.t) return last.v;
  for (let i = 0; i < ks.length - 1; i++) {
    const a = ks[i], b = ks[i + 1];
    if (local >= a.t && local <= b.t) {
      const x = (local - a.t) / Math.max(1e-6, b.t - a.t);
      return a.v + (b.v - a.v) * EASE[a.ease](x);
    }
  }
  return last.v;
}

export function upsertKeyframe(list: Keyframe[] | undefined, t: number, v: number, ease: Ease = 'easeInOut'): Keyframe[] {
  const out = (list ?? []).filter((k) => Math.abs(k.t - t) > 1 / 120);
  out.push({ t, v, ease });
  return out.sort((a, b) => a.t - b.t);
}

export const keyframeAt = (list: Keyframe[] | undefined, t: number) => list?.find((k) => Math.abs(k.t - t) <= 1 / 60);

/** Estado visual resultante de keyframes + transiciones de entrada/salida. */
export interface Visual { x: number; y: number; scale: number; rotation: number; opacity: number; glitch: number; flash: number; blur: number }

export function visualAt(c: Clip, local: number, frameW: number): Visual {
  const v: Visual = {
    x: valueAt(c, 'x', local), y: valueAt(c, 'y', local), scale: valueAt(c, 'scale', local),
    rotation: valueAt(c, 'rotation', local), opacity: valueAt(c, 'opacity', local), glitch: 0, flash: 0, blur: 0,
  };
  const apply = (type: string, k: number, dir: 1 | -1) => {
    // k: 0 = totalmente fuera, 1 = totalmente dentro
    const inv = 1 - k;
    switch (type) {
      case 'fade': v.opacity *= k; break;
      case 'zoom': v.scale *= 1 + 0.35 * inv * dir; v.opacity *= k; break;
      case 'slide': v.x += frameW * inv * (dir === 1 ? 1 : -1); break;
      case 'spin': v.rotation += 180 * inv * dir; v.scale *= 0.4 + 0.6 * k; v.opacity *= k; break;
      case 'glitch': v.glitch = Math.max(v.glitch, inv); v.opacity *= Math.min(1, k * 1.6); break;
      case 'flash': v.flash = Math.max(v.flash, inv); break;
      case 'blur': v.blur = Math.max(v.blur, inv); v.opacity *= Math.min(1, 0.3 + k); break;
    }
  };
  if (c.tIn.type !== 'none' && local < c.tIn.duration) apply(c.tIn.type, EASE.easeOut(local / c.tIn.duration), 1);
  const toEnd = c.duration - local;
  if (c.tOut.type !== 'none' && toEnd < c.tOut.duration) apply(c.tOut.type, EASE.easeIn(Math.max(0, toEnd) / c.tOut.duration), -1);
  return v;
}

/** Ganancia de audio (volumen × keyframes × fades). */
export function gainAt(c: Clip, local: number): number {
  let g = valueAt(c, 'volume', local);
  if (c.fadeIn > 0 && local < c.fadeIn) g *= local / c.fadeIn;
  const toEnd = c.duration - local;
  if (c.fadeOut > 0 && toEnd < c.fadeOut) g *= Math.max(0, toEnd) / c.fadeOut;
  return Math.max(0, g);
}

export const sourceTime = (c: Clip, t: number) => c.in + (t - c.start) * c.speed;
export const isActive = (c: Clip, t: number) => t >= c.start && t < c.start + c.duration;
