import { isActive, visualAt, type Visual } from '../core/anim';
import { filterById } from '../core/filters';
import type { Clip, Project, TextStyle } from '../core/types';
import type { Compositor } from './compositor';

export interface FrameSource { src: TexImageSource; w: number; h: number; version: string | null }

/** Pistas visuales de abajo (fondo) a arriba (primer plano). */
export function visualOrder(p: Project) {
  return p.tracks.filter((t) => t.kind !== 'audio' && !t.hidden).reverse();
}

const hash = (n: number) => { const x = Math.sin(n * 127.1) * 43758.5453; return x - Math.floor(x); };

/** Modificadores de la animación de entrada del texto. */
function textAnim(c: Clip, local: number, v: Visual): { chars: number } {
  const s = c.text!;
  const k = Math.min(1, local / Math.max(0.01, s.animDur));
  const out = { chars: Infinity };
  switch (s.anim) {
    case 'fade': v.opacity *= k; break;
    case 'pop': {
      const c1 = 1.70158, c3 = c1 + 1;
      v.scale *= k >= 1 ? 1 : 1 + c3 * Math.pow(k - 1, 3) + c1 * Math.pow(k - 1, 2);
      v.opacity *= Math.min(1, k * 3);
      break;
    }
    case 'rise': v.y += 80 * Math.pow(1 - k, 3); v.opacity *= k; break;
    case 'type': out.chars = Math.floor(s.content.length * k); break;
    case 'flicker':
      if (local < s.animDur * 2) v.opacity *= hash(Math.floor(local * 30)) > 0.45 ? 1 : 0.15;
      break;
  }
  return out;
}

// ——— Texto ———
const textCache = new Map<string, { canvas: HTMLCanvasElement; key: string }>();

export function renderText(id: string, s: TextStyle, chars: number, scale: number): FrameSource {
  const content = chars === Infinity ? s.content : s.content.slice(0, chars);
  const key = JSON.stringify([s, content, scale]);
  const hit = textCache.get(id);
  if (hit && hit.key === key) return { src: hit.canvas, w: hit.canvas.width, h: hit.canvas.height, version: key };

  const canvas = hit?.canvas ?? document.createElement('canvas');
  const ctx = canvas.getContext('2d')!;
  const size = s.size * scale;
  const font = `${s.weight} ${size}px "${s.font}", "Geist Variable", system-ui, sans-serif`;
  ctx.font = font;
  const lines = (content || ' ').split('\n');
  const lh = size * 1.15;
  const tracking = s.tracking * scale;
  const measure = (l: string) => ctx.measureText(l).width + Math.max(0, l.length - 1) * tracking;
  const pad = Math.ceil(size * 0.25 + s.glow * size * 0.6 + s.stroke * scale * 2 + 8);
  const tw = Math.max(1, ...lines.map(measure));
  canvas.width = Math.ceil(tw + pad * 2);
  canvas.height = Math.ceil(lh * lines.length + pad * 2);

  ctx.font = font;
  ctx.textBaseline = 'middle';
  ctx.letterSpacing = `${tracking}px`;
  if (s.box) {
    ctx.fillStyle = s.boxColor;
    const r = size * 0.18, bx = pad - size * 0.3, by = pad - size * 0.15, bw = tw + size * 0.6, bh = lh * lines.length + size * 0.3;
    ctx.beginPath();
    ctx.roundRect(bx, by, bw, bh, r);
    ctx.fill();
  }
  const xFor = (l: string) => (s.align === 'left' ? pad : s.align === 'right' ? pad + tw - measure(l) : pad + (tw - measure(l)) / 2);
  const each = (fn: (l: string, x: number, y: number) => void) => lines.forEach((l, i) => fn(l, xFor(l), pad + lh * i + lh / 2));

  if (s.glow > 0) {
    ctx.shadowColor = s.glowColor;
    ctx.fillStyle = s.glowColor;
    for (const blur of [size * 0.9 * s.glow, size * 0.35 * s.glow, size * 0.12 * s.glow]) {
      ctx.shadowBlur = blur;
      each((l, x, y) => ctx.fillText(l, x, y));
    }
    ctx.shadowBlur = 0;
    ctx.shadowColor = 'transparent';
  }
  if (s.stroke > 0) {
    ctx.lineWidth = s.stroke * scale * 2;
    ctx.lineJoin = 'round';
    ctx.strokeStyle = s.strokeColor;
    each((l, x, y) => ctx.strokeText(l, x, y));
  }
  ctx.fillStyle = s.color;
  each((l, x, y) => ctx.fillText(l, x, y));

  textCache.set(id, { canvas, key });
  return { src: canvas, w: canvas.width, h: canvas.height, version: key };
}

export const dropText = (id: string) => textCache.delete(id);

/**
 * Dibuja el cuadro en el tiempo t. `source(clip)` aporta el frame del medio (preview: <video>, export: CanvasSink).
 * Compartido entre vista previa y exportación: lo que ves es exactamente lo que exportas.
 */
export function drawScene(comp: Compositor, p: Project, t: number, source: (c: Clip) => FrameSource | null, extraTextScale = 1) {
  comp.projectW = p.width;
  comp.projectH = p.height;
  comp.clear(p.background);
  const rs = comp.canvas.width / p.width;
  for (const track of visualOrder(p)) {
    for (const c of p.clips) {
      if (c.trackId !== track.id || !isActive(c, t)) continue;
      const local = t - c.start;
      const v = visualAt(c, local, p.width);
      let fs: FrameSource | null;
      let fit: 'contain' | 'pixel' = 'contain';
      if (c.kind === 'text' && c.text) {
        const { chars } = textAnim(c, local, v);
        fs = renderText(c.id, c.text, chars, rs * extraTextScale);
        fit = 'pixel';
      } else {
        fs = source(c);
      }
      if (!fs) continue;
      comp.draw(c.id, fs.src, {
        srcW: fs.w, srcH: fs.h, fit, visual: v, flipX: c.transform.flipX,
        adjust: c.adjust, grade: filterById(c.filter), amount: c.filterAmount,
        chroma: c.chroma, blend: c.blend, time: t,
      }, fs.version);
    }
  }
}
