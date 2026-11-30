import { applyXfade, isActive, visualAt, xfadeLead, type Visual } from '../core/anim';
import { filterById } from '../core/filters';
import { lutStore } from '../core/lut';
import type { Clip, Project, ShapeStyle, TextStyle } from '../core/types';
import type { Compositor, LayerParams } from './compositor';

export interface FrameSource { src: TexImageSource; w: number; h: number; version: string | null }

/** Pistas visuales de abajo (fondo) a arriba (primer plano). */
export function visualOrder(p: Project) {
  return p.tracks.filter((t) => t.kind !== 'audio' && !t.hidden).reverse();
}

const hash = (n: number) => { const x = Math.sin(n * 127.1) * 43758.5453; return x - Math.floor(x); };

/** Modificadores de la animación de entrada del texto. */
function textAnim(c: Clip, local: number, v: Visual): { chars: number } {
  const s = c.text!;
  const k = Math.min(1, Math.max(0, local) / Math.max(0.01, s.animDur));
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

// ——— Texto y formas (Canvas2D → textura) ———
const gfxCache = new Map<string, { canvas: HTMLCanvasElement; key: string }>();
/** Tamaño lógico (px de proyecto) de la última representación de cada capa: lo usa la manipulación directa. */
export const layerSize = new Map<string, { w: number; h: number }>();

function canvasFor(id: string) {
  return gfxCache.get(id)?.canvas ?? document.createElement('canvas');
}

export function renderText(id: string, s: TextStyle, chars: number, scale: number): FrameSource {
  const content = chars === Infinity ? s.content : s.content.slice(0, chars);
  const key = JSON.stringify([s, content, scale]);
  const hit = gfxCache.get(id);
  if (hit && hit.key === key) return { src: hit.canvas, w: hit.canvas.width, h: hit.canvas.height, version: key };

  const canvas = canvasFor(id);
  const ctx = canvas.getContext('2d')!;
  const size = s.size * scale;
  const font = `${s.weight} ${size}px "${s.font}", "Geist Variable", system-ui, sans-serif`;
  ctx.font = font;
  const all = s.content.split('\n');
  const lines = (content || ' ').split('\n');
  const lh = size * 1.15;
  const tracking = s.tracking * scale;
  ctx.letterSpacing = `${tracking}px`;
  const measure = (l: string) => ctx.measureText(l).width;
  const pad = Math.ceil(size * 0.25 + s.glow * size * 0.6 + s.stroke * scale * 2 + (s.shadow ?? 0) * size * 0.3 + 8);
  // Medimos el texto completo: la caja no "salta" durante la animación de máquina de escribir
  const tw = Math.max(1, ...all.map(measure));
  canvas.width = Math.ceil(tw + pad * 2);
  canvas.height = Math.ceil(lh * all.length + pad * 2);

  ctx.font = font;
  ctx.textBaseline = 'middle';
  ctx.letterSpacing = `${tracking}px`;
  if (s.box) {
    ctx.fillStyle = s.boxColor;
    const r = size * 0.18, bx = pad - size * 0.3, by = pad - size * 0.15, bw = tw + size * 0.6, bh = lh * all.length + size * 0.3;
    ctx.beginPath();
    ctx.roundRect(bx, by, bw, bh, r);
    ctx.fill();
  }
  const xFor = (l: string, i: number) => {
    const full = measure(all[i] ?? l);
    const base = s.align === 'left' ? pad : s.align === 'right' ? pad + tw - full : pad + (tw - full) / 2;
    return base;
  };
  const each = (fn: (l: string, x: number, y: number) => void) => lines.forEach((l, i) => fn(l, xFor(l, i), pad + lh * i + lh / 2));

  if ((s.shadow ?? 0) > 0) {
    ctx.save();
    ctx.shadowColor = s.shadowColor;
    ctx.shadowBlur = size * 0.25 * s.shadow;
    ctx.shadowOffsetX = ctx.shadowOffsetY = size * 0.06 * s.shadow;
    ctx.fillStyle = s.shadowColor;
    each((l, x, y) => ctx.fillText(l, x, y));
    ctx.restore();
  }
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

  gfxCache.set(id, { canvas, key });
  return { src: canvas, w: canvas.width, h: canvas.height, version: key };
}

function shapePath(ctx: CanvasRenderingContext2D, s: ShapeStyle, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  switch (s.shape) {
    case 'rect': ctx.roundRect(x, y, w, h, Math.min(r, w / 2, h / 2)); break;
    case 'ellipse': ctx.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2); break;
    case 'triangle': ctx.moveTo(x + w / 2, y); ctx.lineTo(x + w, y + h); ctx.lineTo(x, y + h); ctx.closePath(); break;
    case 'line': ctx.moveTo(x, y + h / 2); ctx.lineTo(x + w, y + h / 2); break;
    case 'star': {
      const cx = x + w / 2, cy = y + h / 2;
      for (let i = 0; i < 10; i++) {
        const a = -Math.PI / 2 + (i * Math.PI) / 5, rr = i % 2 ? 0.42 : 1;
        const px = cx + Math.cos(a) * (w / 2) * rr, py = cy + Math.sin(a) * (h / 2) * rr;
        if (i) ctx.lineTo(px, py); else ctx.moveTo(px, py);
      }
      ctx.closePath();
      break;
    }
    case 'heart': {
      const cx = x + w / 2;
      ctx.moveTo(cx, y + h * 0.3);
      ctx.bezierCurveTo(cx, y, x, y, x, y + h * 0.32);
      ctx.bezierCurveTo(x, y + h * 0.62, cx, y + h * 0.8, cx, y + h);
      ctx.bezierCurveTo(cx, y + h * 0.8, x + w, y + h * 0.62, x + w, y + h * 0.32);
      ctx.bezierCurveTo(x + w, y, cx, y, cx, y + h * 0.3);
      ctx.closePath();
      break;
    }
  }
}

export function renderShape(id: string, s: ShapeStyle, scale: number): FrameSource {
  const key = JSON.stringify([s, scale]);
  const hit = gfxCache.get(id);
  if (hit && hit.key === key) return { src: hit.canvas, w: hit.canvas.width, h: hit.canvas.height, version: key };
  const canvas = canvasFor(id);
  const w = Math.max(2, s.width * scale), h = Math.max(2, s.height * scale);
  const pad = Math.ceil(s.glow * Math.min(w, h) * 0.5 + s.stroke * scale * 2 + 12 * scale + 4);
  canvas.width = Math.ceil(w + pad * 2);
  canvas.height = Math.ceil(h + pad * 2);
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  const paint = () => {
    shapePath(ctx, s, pad, pad, w, h, s.radius * scale);
    if (s.fillOn && s.shape !== 'line') ctx.fill();
    if (s.stroke > 0 || s.shape === 'line') { ctx.lineWidth = Math.max(1, s.stroke * scale); ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.stroke(); }
  };
  ctx.fillStyle = s.fill;
  ctx.strokeStyle = s.strokeColor;
  if (s.glow > 0) {
    ctx.shadowColor = s.glowColor;
    for (const k of [0.6, 0.25]) { ctx.shadowBlur = Math.min(w, h) * k * s.glow + 8 * scale; paint(); }
    ctx.shadowBlur = 0;
    ctx.shadowColor = 'transparent';
  }
  paint();
  gfxCache.set(id, { canvas, key });
  return { src: canvas, w: canvas.width, h: canvas.height, version: key };
}

export const dropGfx = (id: string) => { gfxCache.delete(id); layerSize.delete(id); };

const solids = new Map<string, HTMLCanvasElement>();
function solid(color: string) {
  let c = solids.get(color);
  if (!c) { c = document.createElement('canvas'); c.width = c.height = 2; const x = c.getContext('2d')!; x.fillStyle = color; x.fillRect(0, 0, 2, 2); solids.set(color, c); }
  return c;
}

function ensureLut(comp: Compositor, id: string | undefined) {
  if (!id || comp.hasLut(id)) return;
  const l = lutStore.get(id);
  if (l) comp.setLut(id, l.n, l.data);
}

/**
 * Dibuja el cuadro en el tiempo t. `source(clip)` aporta el frame del medio (preview: <video>, export: CanvasSink).
 * Compartido entre vista previa y exportación: lo que ves es exactamente lo que exportas.
 */
export function drawScene(comp: Compositor, p: Project, t: number, source: (c: Clip) => FrameSource | null) {
  comp.projectW = p.width;
  comp.projectH = p.height;
  comp.begin(p.background);
  const rs = comp.canvas.width / p.width;
  const PW = p.width, PH = p.height;

  for (const track of visualOrder(p)) {
    const clips = p.clips.filter((c) => c.trackId === track.id).sort((a, b) => a.start - b.start);
    const active = clips.filter((c) => isActive(c, t));
    if (!active.length) continue;

    // Transiciones entre clips: el entrante (B) modifica también al saliente (A)
    const visuals = new Map<string, Visual>();
    for (const c of active) visuals.set(c.id, visualAt(c, t - c.start, PW));
    for (const b of active) {
      const lead = xfadeLead(b);
      if (!lead || t >= b.start) continue;
      const k = (t - (b.start - lead)) / lead;
      const a = active.find((x) => x !== b && Math.abs(x.start + x.duration - b.start) < 0.02);
      applyXfade(b.xfade.type, k, a ? visuals.get(a.id)! : null, visuals.get(b.id)!, PW);
    }

    for (const c of active) {
      const local = t - c.start;
      const v = visuals.get(c.id)!;

      if (c.kind === 'effect' && c.effect) {
        const g = filterById(c.filter);
        ensureLut(comp, c.lut?.id);
        comp.effect(c.effect, v.opacity, Math.max(0, local), c.adjust, g, c.filterAmount, c.lut);
        continue;
      }

      let fs: FrameSource | null;
      let fit: LayerParams['fit'] = 'contain';
      if (c.kind === 'text' && c.text) {
        const { chars } = textAnim(c, local, v);
        fs = renderText(c.id, c.text, chars, rs);
        fit = 'pixel';
      } else if (c.kind === 'shape' && c.shape) {
        fs = renderShape(c.id, c.shape, rs);
        fit = 'pixel';
      } else {
        fs = source(c);
      }
      if (!fs) continue;

      // Tamaño lógico para los controles de la vista previa
      const cw = 1 - c.crop.l - c.crop.r, ch = 1 - c.crop.t - c.crop.b;
      if (fit === 'pixel') layerSize.set(c.id, { w: (fs.w * cw) / rs, h: (fs.h * ch) / rs });
      else { const f = Math.min(PW / (fs.w * cw), PH / (fs.h * ch)); layerSize.set(c.id, { w: fs.w * cw * f, h: fs.h * ch * f }); }

      ensureLut(comp, c.lut?.id);
      const params: LayerParams = {
        srcW: fs.w, srcH: fs.h, fit, visual: v, flipX: c.transform.flipX, flipY: c.transform.flipY,
        adjust: c.adjust, grade: filterById(c.filter), amount: c.filterAmount, lut: c.lut,
        chroma: c.chroma, crop: c.crop, mask: c.mask, blend: c.blend, time: t,
      };
      let reuse = false;
      if (c.kind === 'media' && c.bgFill === 'blur') { comp.drawBlurFill(c.id, fs.src, params, fs.version, 1); reuse = true; }
      else if (c.kind === 'media' && c.bgFill === 'color') {
        comp.draw(`${c.id}:bg`, solid(c.bgColor), {
          ...params, srcW: 2, srcH: 2, fit: 'cover', visual: { ...v, x: 0, y: 0, scale: 1.01, rotation: 0, wipe: -1 },
          adjust: { ...params.adjust, vignette: 0 }, grade: filterById('none'), lut: null,
          mask: { ...c.mask, type: 'none' }, crop: { l: 0, t: 0, r: 0, b: 0 }, chroma: { ...c.chroma, enabled: false },
        }, c.bgColor);
      }
      comp.draw(c.id, fs.src, params, fs.version, reuse);
    }
  }
  comp.end();
}
