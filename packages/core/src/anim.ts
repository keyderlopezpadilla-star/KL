import type { AnimProp, Clip, Ease, Keyframe, SpeedCurve } from './types';

export const EASE: Record<Ease, (x: number) => number> = {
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

// ═══ Curvas de velocidad ═══

export const CURVE_PRESETS: { id: string; name: string; points: number[] }[] = [
  { id: 'montage', name: 'Montaje', points: [3, 2.5, 0.6, 0.35, 0.6, 2.5, 3] },
  { id: 'hero', name: 'Héroe', points: [1, 1, 0.25, 0.2, 0.25, 1, 1] },
  { id: 'bullet', name: 'Bala', points: [4, 3, 0.15, 0.1, 0.15, 3, 4] },
  { id: 'jump', name: 'Salto', points: [0.5, 0.5, 4, 5, 4, 0.5, 0.5] },
  { id: 'flashIn', name: 'Flash in', points: [5, 3, 1, 1, 1, 1, 1] },
  { id: 'flashOut', name: 'Flash out', points: [1, 1, 1, 1, 1, 3, 5] },
  { id: 'custom', name: 'Libre', points: [1, 1, 1, 1, 1, 1, 1] },
];

/** Velocidad relativa en x ∈ [0,1] (Catmull-Rom sobre puntos equiespaciados). */
export function curveAt(points: number[], x: number): number {
  const n = points.length;
  if (n === 1) return points[0];
  const f = Math.min(Math.max(x, 0), 1) * (n - 1);
  const i = Math.min(n - 2, Math.floor(f));
  const t = f - i;
  const p0 = points[Math.max(0, i - 1)], p1 = points[i], p2 = points[i + 1], p3 = points[Math.min(n - 1, i + 2)];
  const v = 0.5 * (2 * p1 + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t * t + (-p0 + 3 * p1 - 3 * p2 + p3) * t * t * t);
  return Math.min(16, Math.max(0.05, v));
}

const SAMPLES = 512;
const integralCache = new Map<string, Float64Array>();
/** Tabla F(x) = ∫₀ˣ v(u) du, cacheada por curva. */
function integral(points: number[]): Float64Array {
  const key = points.join(',');
  let tab = integralCache.get(key);
  if (tab) return tab;
  tab = new Float64Array(SAMPLES + 1);
  let acc = 0;
  for (let i = 1; i <= SAMPLES; i++) {
    const a = curveAt(points, (i - 1) / SAMPLES), b = curveAt(points, i / SAMPLES);
    acc += ((a + b) / 2) / SAMPLES;
    tab[i] = acc;
  }
  if (integralCache.size > 64) integralCache.clear();
  integralCache.set(key, tab);
  return tab;
}

export function curveIntegral(curve: SpeedCurve, x: number): number {
  const tab = integral(curve.points);
  const f = Math.min(Math.max(x, 0), 1) * SAMPLES;
  const i = Math.min(SAMPLES - 1, Math.floor(f));
  return tab[i] + (tab[i + 1] - tab[i]) * (f - i);
}

/** Factor medio de la curva (F(1)). */
export const curveMean = (c: Clip) => (c.curve ? curveIntegral(c.curve, 1) : 1);

/** Segundos de material fuente que consume el clip. */
export const sourceSpan = (c: Clip) => c.speed * c.duration * curveMean(c);

/** Duración en la timeline necesaria para consumir `span` segundos de fuente. */
export const durationForSpan = (c: Clip, span: number) => span / (c.speed * curveMean(c));

/** Re-muestrea un tramo [a,b] de la curva (para dividir clips sin alterar el movimiento). */
export function resampleCurve(curve: SpeedCurve, a: number, b: number): SpeedCurve {
  const n = curve.points.length;
  return { preset: curve.preset, points: Array.from({ length: n }, (_, i) => +curveAt(curve.points, a + ((b - a) * i) / (n - 1)).toFixed(4)) };
}

/** Segundos de pre-roll por la transición con el clip anterior. */
export const xfadeLead = (c: Clip) => (c.xfade && c.xfade.type !== 'none' ? Math.min(c.xfade.duration, c.duration) : 0);

export function sourceTime(c: Clip, t: number): number {
  const local = t - c.start;
  if (!c.curve) return c.in + local * c.speed;
  if (local <= 0) return c.in + local * c.speed * curveAt(c.curve.points, 0);
  return c.in + c.speed * c.duration * curveIntegral(c.curve, local / c.duration);
}

/** Velocidad instantánea (fuente/timeline) en el tiempo t. */
export const rateAt = (c: Clip, t: number) => (c.curve ? c.speed * curveAt(c.curve.points, (t - c.start) / c.duration) : c.speed);

export const isActive = (c: Clip, t: number) => t >= c.start - xfadeLead(c) && t < c.start + c.duration;

// ═══ Estado visual ═══

export interface Visual {
  x: number; y: number; scale: number; rotation: number; opacity: number;
  glitch: number; flash: number; blur: number;
  /** Barrido (transición wipe): 0..1 revelado de izquierda a derecha; -1 = sin barrido */
  wipe: number;
}

export function visualAt(c: Clip, local: number, frameW: number): Visual {
  const v: Visual = {
    x: valueAt(c, 'x', local), y: valueAt(c, 'y', local), scale: valueAt(c, 'scale', local),
    rotation: valueAt(c, 'rotation', local), opacity: valueAt(c, 'opacity', local), glitch: 0, flash: 0, blur: 0, wipe: -1,
  };
  const apply = (type: string, k: number, dir: 1 | -1) => {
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
  if (c.tIn.type !== 'none' && local >= 0 && local < c.tIn.duration) apply(c.tIn.type, EASE.easeOut(local / c.tIn.duration), 1);
  const toEnd = c.duration - local;
  if (c.tOut.type !== 'none' && toEnd < c.tOut.duration) apply(c.tOut.type, EASE.easeIn(Math.max(0, toEnd) / c.tOut.duration), -1);
  return v;
}

/**
 * Transición entre clips: modifica el clip entrante (B) y el saliente (A).
 * k ∈ [0,1] progreso dentro de la ventana [B.start - d, B.start].
 */
export function applyXfade(type: string, k: number, a: Visual | null, b: Visual, frameW: number) {
  const e = EASE.easeInOut(k);
  switch (type) {
    case 'dissolve': b.opacity *= e; break;
    case 'dip':
      if (a) a.opacity *= Math.max(0, 1 - e * 2);
      b.opacity *= Math.max(0, e * 2 - 1);
      break;
    case 'push':
      if (a) a.x -= frameW * e;
      b.x += frameW * (1 - e);
      break;
    case 'wipe': b.wipe = e; break;
    case 'zoom':
      if (a) { a.scale *= 1 + e * 1.2; a.opacity *= 1 - e; }
      b.scale *= 0.6 + 0.4 * e; b.opacity *= e;
      break;
    case 'spin':
      if (a) { a.rotation -= 90 * e; a.scale *= 1 - 0.5 * e; a.opacity *= 1 - e; }
      b.rotation += 90 * (1 - e); b.scale *= 0.5 + 0.5 * e; b.opacity *= e;
      break;
    case 'glitch':
      if (a) a.glitch = Math.max(a.glitch, e);
      b.glitch = Math.max(b.glitch, 1 - e);
      b.opacity *= k > 0.5 ? 1 : 0;
      break;
    case 'flash': {
      const peak = 1 - Math.abs(k - 0.5) * 2;
      if (a) a.flash = Math.max(a.flash, peak);
      b.flash = Math.max(b.flash, peak);
      b.opacity *= k > 0.5 ? 1 : 0;
      break;
    }
    case 'blur':
      if (a) a.blur = Math.max(a.blur, e);
      b.blur = Math.max(b.blur, 1 - e);
      b.opacity *= e;
      break;
  }
}

/** Ganancia de audio (volumen × keyframes × fades). */
export function gainAt(c: Clip, local: number): number {
  if (c.muted || local < 0) return 0;
  let g = valueAt(c, 'volume', local);
  if (c.fadeIn > 0 && local < c.fadeIn) g *= local / c.fadeIn;
  const toEnd = c.duration - local;
  if (c.fadeOut > 0 && toEnd < c.fadeOut) g *= Math.max(0, toEnd) / c.fadeOut;
  return Math.max(0, g);
}
