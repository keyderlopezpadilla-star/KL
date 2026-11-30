import { current, isDraft } from 'immer';
import { z } from 'zod';
import { keyframeAt, resampleCurve, sourceTime, upsertKeyframe, valueAt } from './anim';
import { ASPECTS, baseClip, defaultEffect, defaultShape, defaultText, mainTrackId } from './defaults';
import { NeonError } from './errors';
import type { AssetMeta } from './invariants';
import { AnimPropSchema, ClipPatchSchema, ClipSchema, EaseSchema, EffectStyleSchema, ShapeStyleSchema, TrackSchema } from './schema';
import { compactMain, firstGap, fits, lastTrackOfKind, trackEnd } from './timeline';
import type { AnimProp, Clip, EffectType, Project, ShapeType, Track, TrackKind } from './types';

/**
 * Comandos del editor: la única forma de cambiar un proyecto.
 * Los usa la UI y los usará el servidor MCP: misma validación, mismo historial.
 * `apply` recibe un borrador immer y devuelve un resultado serializable.
 */

export interface CommandContext {
  assets: Record<string, AssetMeta>;
  /** Pista principal magnética activa */
  magnet: boolean;
  newId(prefix: string): string;
}

export interface Command<S extends z.ZodType = z.ZodType, R = unknown, N extends string = string> {
  name: N;
  /** Una línea: qué hace (se mostrará en el historial y en el catálogo MCP) */
  summary: string;
  args: S;
  mutates: boolean;
  label(args: z.infer<S>): string;
  apply(d: Project, args: z.infer<S>, ctx: CommandContext): R;
}

const define = <const N extends string, S extends z.ZodType, R>(c: Command<S, R, N>) => c;
/** Copia profunda segura también de borradores immer. */
export const snapshot = <T,>(v: T): T => structuredClone(isDraft(v) ? current(v) : v);
const t = z.number().finite().min(0);
const ids = z.array(z.string().min(1)).min(1).max(500);

const SHAPE_NAMES: Record<ShapeType, string> = { rect: 'Rectángulo', ellipse: 'Elipse', triangle: 'Triángulo', line: 'Línea', star: 'Estrella', heart: 'Corazón' };
export const EFFECT_NAMES: Record<EffectType, string> = {
  shake: 'Shake', rgb: 'RGB', glitch: 'Glitch', vhs: 'VHS', pulse: 'Pulso', pixel: 'Píxel', mirror: 'Espejo', kaleido: 'Caleido',
  grain: 'Grano', bloom: 'Bloom', strobe: 'Estrobo', wave: 'Ondas', bulge: 'Ojo de pez', blur: 'Desenfoque', bw: 'B/N', adjust: 'Ajuste',
};

function clipOf(d: Project, id: string) {
  const c = d.clips.find((x) => x.id === id);
  if (!c) throw new NeonError('NOT_FOUND', `No existe el clip ${id}`, 'Lee los ids actuales del proyecto antes de editar');
  return c;
}
function trackOf(d: Project, id: string) {
  const tr = d.tracks.find((x) => x.id === id);
  if (!tr) throw new NeonError('NOT_FOUND', `No existe la pista ${id}`, 'Lee las pistas del proyecto');
  return tr;
}
function deepAssign(target: Record<string, unknown>, patch: Record<string, unknown>) {
  for (const [k, v] of Object.entries(patch)) {
    if (v && typeof v === 'object' && !Array.isArray(v) && target[k] && typeof target[k] === 'object') deepAssign(target[k] as Record<string, unknown>, v as Record<string, unknown>);
    else target[k] = v as unknown;
  }
}

// ═══ Medios y clips ═══

export const clipAdd = define({
  name: 'clip.add', summary: 'Añade un medio importado a la línea de tiempo', mutates: true,
  args: z.object({ assetId: z.string(), at: t.optional(), trackId: z.string().optional() }),
  label: () => 'Añadir clip',
  apply(d, a, ctx) {
    const asset = ctx.assets[a.assetId];
    if (!asset) throw new NeonError('NOT_FOUND', `No existe el medio ${a.assetId}`, 'Importa el medio primero');
    const kind: TrackKind = asset.kind === 'audio' ? 'audio' : 'video';
    const dur = asset.kind === 'image' ? 4 : Math.max(1 / d.fps, asset.duration);
    let track: Track | null = a.trackId ? d.tracks.find((x) => x.id === a.trackId && x.kind === kind) ?? null : null;
    if (!track) {
      // Vídeo → pista principal (la más baja). Audio → la primera pista de audio con hueco en ese punto.
      const pool = d.tracks.filter((x) => x.kind === kind && !x.locked);
      const ordered = kind === 'video' ? [...pool].reverse() : pool;
      track = (a.at !== undefined ? ordered.find((x) => fits(d, x.id, a.at!, dur)) : undefined) ?? ordered[0] ?? lastTrackOfKind(d, kind);
    }
    if (!track) throw new NeonError('NOT_FOUND', `No hay pista de ${kind}`, 'Añade una pista con track.add');
    // Como VN: el primer clip visual define el formato del proyecto
    if (!d.clips.length && asset.kind !== 'audio' && asset.width && asset.height) {
      const r = asset.width / asset.height;
      const [w, h] = Object.values(ASPECTS).reduce((best, cur) => (Math.abs(Math.log(cur[0] / cur[1] / r)) < Math.abs(Math.log(best[0] / best[1] / r)) ? cur : best));
      d.width = w; d.height = h;
    }
    const from = a.at ?? trackEnd(d, track.id);
    const start = fits(d, track.id, from, dur) ? from : firstGap(d, track.id, from, dur);
    const c = baseClip(track.id, start, dur);
    c.id = ctx.newId('c_');
    c.assetId = asset.id;
    c.label = asset.name;
    d.clips.push(c);
    if (ctx.magnet && track.id === mainTrackId(d)) compactMain(d);
    return { clipId: c.id, trackId: track.id };
  },
});

export const textAdd = define({
  name: 'text.add', summary: 'Añade un texto en un tiempo', mutates: true,
  args: z.object({ at: t, content: z.string().max(5000).optional(), duration: z.number().positive().max(3600).optional() }),
  label: () => 'Añadir texto',
  apply(d, a, ctx) {
    let track = lastTrackOfKind(d, 'text');
    if (!track) { track = { id: ctx.newId('t_'), kind: 'text', name: 'Texto', muted: false, hidden: false, locked: false }; d.tracks.unshift(track); }
    const dur = a.duration ?? 3;
    const c = baseClip(track.id, firstGap(d, track.id, a.at, dur), dur);
    c.id = ctx.newId('c_');
    c.kind = 'text';
    c.text = { ...defaultText(), ...(a.content !== undefined ? { content: a.content } : {}) };
    c.label = a.content?.split('\n')[0] || 'Texto';
    c.tIn = { type: 'none', duration: 0.4 };
    d.clips.push(c);
    return { clipId: c.id };
  },
});

export const graphicAdd = define({
  name: 'graphic.add', summary: 'Añade una forma, un sticker o una capa de efecto', mutates: true,
  args: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('shape'), shape: ShapeStyleSchema.shape.shape, at: t }),
    z.object({ kind: z.literal('sticker'), emoji: z.string().min(1).max(16), at: t }),
    z.object({ kind: z.literal('effect'), effect: EffectStyleSchema.shape.type, at: t, duration: z.number().positive().max(3600).optional() }),
  ]),
  label: (a) => (a.kind === 'shape' ? 'Añadir forma' : a.kind === 'sticker' ? 'Añadir sticker' : 'Añadir efecto'),
  apply(d, a, ctx) {
    const video = d.tracks.filter((x) => x.kind === 'video');
    let track = a.kind === 'effect'
      ? video.find((x) => x.name === 'Efectos') ?? video[0]
      : video.find((x) => x.name === 'Overlay') ?? video[0];
    if (!track) { track = { id: ctx.newId('t_'), kind: 'video', name: 'Overlay', muted: false, hidden: false, locked: false }; d.tracks.unshift(track); }
    const dur = a.kind === 'effect' ? a.duration ?? 2 : 3;
    const c = baseClip(track.id, firstGap(d, track.id, a.at, dur), dur);
    c.id = ctx.newId('c_');
    if (a.kind === 'shape') { c.kind = 'shape'; c.shape = defaultShape(a.shape); c.label = SHAPE_NAMES[a.shape]; }
    else if (a.kind === 'sticker') { c.kind = 'text'; c.text = { ...defaultText(), content: a.emoji, size: 220, glow: 0, anim: 'pop', animDur: 0.4 }; c.label = a.emoji; }
    else { c.kind = 'effect'; c.effect = defaultEffect(a.effect); c.label = EFFECT_NAMES[a.effect]; }
    d.clips.push(c);
    return { clipId: c.id };
  },
});

export const clipSplit = define({
  name: 'clip.split', summary: 'Divide clips en un tiempo (todos los que lo crucen, o solo los indicados)', mutates: true,
  args: z.object({ at: t, clipIds: z.array(z.string()).max(500).optional() }),
  label: () => 'Dividir',
  apply(d, a, ctx) {
    const at = a.at;
    const targets = d.clips.filter((c) => at > c.start + 0.02 && at < c.start + c.duration - 0.02 && (!a.clipIds?.length || a.clipIds.includes(c.id)));
    const created: string[] = [];
    for (const c of targets) {
      const cut = at - c.start;
      const right: Clip = snapshot(c);
      right.id = ctx.newId('c_');
      right.start = at;
      right.in = sourceTime(c, at);
      right.duration = c.duration - cut;
      right.tIn = { ...right.tIn, type: 'none' };
      right.xfade = { ...right.xfade, type: 'none' };
      right.fadeIn = 0;
      if (c.curve) {
        const x = cut / c.duration;
        right.curve = resampleCurve(c.curve, x, 1);
        c.curve = resampleCurve(c.curve, 0, x);
      }
      for (const k of Object.keys(right.kf) as AnimProp[]) {
        const list = snapshot(c.kf[k]!);
        const vAtCut = valueAt(c, k, cut);
        right.kf[k] = upsertKeyframe(list.filter((x) => x.t > cut).map((x) => ({ ...x, t: x.t - cut })), 0, vAtCut);
        c.kf[k] = upsertKeyframe(list.filter((x) => x.t < cut), cut, vAtCut);
      }
      c.duration = cut;
      c.tOut = { ...c.tOut, type: 'none' };
      c.fadeOut = 0;
      d.clips.push(right);
      created.push(right.id);
    }
    return { clipIds: created };
  },
});

export const clipDelete = define({
  name: 'clip.delete', summary: 'Borra clips; ripple cierra el hueco en su pista', mutates: true,
  args: z.object({ ids, ripple: z.boolean().default(false) }),
  label: (a) => (a.ripple ? 'Borrar y cerrar hueco' : 'Borrar'),
  apply(d, a, ctx) {
    const removed = d.clips.filter((c) => a.ids.includes(c.id)).map((c) => ({ trackId: c.trackId, start: c.start, duration: c.duration }));
    d.clips = d.clips.filter((c) => !a.ids.includes(c.id));
    if (a.ripple) for (const r of removed) for (const c of d.clips) if (c.trackId === r.trackId && c.start >= r.start + r.duration - 1e-6) c.start -= r.duration;
    if (ctx.magnet) compactMain(d);
    return { removed: removed.length };
  },
});

export const clipDuplicate = define({
  name: 'clip.duplicate', summary: 'Duplica clips justo después de sí mismos', mutates: true,
  args: z.object({ ids }),
  label: () => 'Duplicar',
  apply(d, a, ctx) {
    const created: string[] = [];
    for (const id of a.ids) {
      const c = d.clips.find((x) => x.id === id);
      if (!c) continue;
      const dup: Clip = snapshot(c);
      dup.id = ctx.newId('c_');
      if (ctx.magnet && c.trackId === mainTrackId(d)) {
        for (const o of d.clips) if (o.trackId === c.trackId && o.start > c.start) o.start += c.duration;
        dup.start = c.start + c.duration;
      } else dup.start = firstGap(d, c.trackId, c.start + c.duration, c.duration);
      d.clips.push(dup);
      created.push(dup.id);
    }
    if (ctx.magnet) compactMain(d);
    return { clipIds: created };
  },
});

export const clipPaste = define({
  name: 'clip.paste', summary: 'Pega clips copiados a partir de un tiempo, conservando su separación', mutates: true,
  args: z.object({ clips: z.array(ClipSchema).min(1).max(500), at: t }),
  label: () => 'Pegar',
  apply(d, a, ctx) {
    const base = Math.min(...a.clips.map((c) => c.start));
    const created: string[] = [];
    for (const src of a.clips) {
      if (!d.tracks.some((x) => x.id === src.trackId)) continue;
      const c: Clip = structuredClone(src);
      c.id = ctx.newId('c_');
      const want = a.at + (src.start - base);
      c.start = fits(d, c.trackId, want, c.duration) ? want : firstGap(d, c.trackId, want, c.duration);
      d.clips.push(c);
      created.push(c.id);
    }
    if (ctx.magnet) compactMain(d);
    return { clipIds: created };
  },
});

export const clipPasteAttributes = define({
  name: 'clip.pasteAttributes', summary: 'Copia color, filtros, LUT, croma, máscara, fusión, transiciones y fondo de un clip a otros', mutates: true,
  args: z.object({ from: ClipSchema, ids }),
  label: () => 'Pegar efectos',
  apply(d, a) {
    let n = 0;
    for (const c of d.clips) {
      if (!a.ids.includes(c.id) || c.id === a.from.id) continue;
      const f = structuredClone(a.from);
      c.adjust = f.adjust; c.filter = f.filter; c.filterAmount = f.filterAmount; c.lut = f.lut;
      c.chroma = f.chroma; c.mask = f.mask; c.blend = f.blend; c.tIn = f.tIn; c.tOut = f.tOut;
      c.bgFill = f.bgFill; c.bgColor = f.bgColor;
      n++;
    }
    return { updated: n };
  },
});

export const clipExtractAudio = define({
  name: 'clip.extractAudio', summary: 'Separa el audio de un clip de vídeo a una pista de audio y silencia el original', mutates: true,
  args: z.object({ id: z.string() }),
  label: () => 'Separar audio',
  apply(d, a, ctx) {
    const orig = clipOf(d, a.id);
    const asset = orig.assetId ? ctx.assets[orig.assetId] : undefined;
    if (!asset || asset.kind !== 'video' || !asset.hasAudio) throw new NeonError('BAD_ARGS', 'El clip no es un vídeo con audio');
    const audioTracks = d.tracks.filter((x) => x.kind === 'audio');
    let track = audioTracks.find((x) => fits(d, x.id, orig.start, orig.duration));
    if (!track) { track = { id: ctx.newId('t_'), kind: 'audio', name: `Audio ${audioTracks.length + 1}`, muted: false, hidden: false, locked: false }; d.tracks.push(track); }
    const ac: Clip = snapshot(orig);
    ac.id = ctx.newId('c_');
    ac.trackId = track.id;
    ac.label = `${orig.label ?? asset.name} · audio`;
    ac.muted = false;
    ac.xfade = { ...ac.xfade, type: 'none' };
    orig.muted = true;
    d.clips.push(ac);
    return { clipId: ac.id, trackId: track.id };
  },
});

export const clipSet = define({
  name: 'clip.set', summary: 'Cambia propiedades de un clip (parche parcial validado)', mutates: true,
  args: z.object({ id: z.string(), patch: ClipPatchSchema }),
  label: () => 'Editar clip',
  apply(d, a) {
    const c = clipOf(d, a.id);
    deepAssign(c as unknown as Record<string, unknown>, a.patch as Record<string, unknown>);
    return { clipId: c.id };
  },
});

export const clipMove = define({
  name: 'clip.move', summary: 'Mueve clips a otro tiempo y, opcionalmente, a otra pista del mismo tipo', mutates: true,
  args: z.object({ items: z.array(z.object({ id: z.string(), start: t, trackId: z.string().optional() })).min(1).max(500) }),
  label: () => 'Mover',
  apply(d, a, ctx) {
    for (const it of a.items) {
      const c = clipOf(d, it.id);
      if (it.trackId && it.trackId !== c.trackId) {
        const from = trackOf(d, c.trackId), to = trackOf(d, it.trackId);
        if (from.kind !== to.kind) throw new NeonError('BAD_ARGS', `No se puede mover de una pista ${from.kind} a una ${to.kind}`);
        c.trackId = to.id;
      }
      c.start = it.start;
    }
    if (ctx.magnet) compactMain(d);
    return { moved: a.items.length };
  },
});

// ═══ Keyframes ═══

const kfArgs = z.object({ id: z.string(), prop: AnimPropSchema, at: z.number().finite() });

export const keyframeToggle = define({
  name: 'keyframe.toggle', summary: 'Crea o quita un keyframe de una propiedad en un tiempo local del clip', mutates: true,
  args: kfArgs, label: () => 'Keyframe',
  apply(d, a) {
    const c = clipOf(d, a.id);
    const local = Math.min(Math.max(0, a.at), c.duration);
    const before = snapshot(c);
    const list = c.kf[a.prop];
    if (keyframeAt(list, local)) {
      const rest = list!.filter((k) => Math.abs(k.t - local) > 1 / 60);
      if (rest.length) c.kf[a.prop] = rest;
      else {
        delete c.kf[a.prop];
        if (a.prop === 'volume') c.volume = valueAt(before, a.prop, local);
        else c.transform[a.prop] = valueAt(before, a.prop, local);
      }
      return { added: false };
    }
    c.kf[a.prop] = upsertKeyframe(snapshot(list), local, valueAt(before, a.prop, local));
    return { added: true };
  },
});

export const keyframeSetValue = define({
  name: 'keyframe.setValue', summary: 'Fija el valor de una propiedad animable: actualiza el keyframe del tiempo si está animada, si no el valor estático', mutates: true,
  args: kfArgs.extend({ value: z.number().finite() }),
  label: () => 'Cambiar valor',
  apply(d, a) {
    const c = clipOf(d, a.id);
    const local = Math.min(Math.max(0, a.at), c.duration);
    const list = c.kf[a.prop];
    if (list?.length) c.kf[a.prop] = upsertKeyframe(snapshot(list), local, a.value, keyframeAt(list, local)?.ease);
    else if (a.prop === 'volume') c.volume = a.value;
    else c.transform[a.prop] = a.value;
    return { clipId: c.id };
  },
});

export const keyframeEase = define({
  name: 'keyframe.ease', summary: 'Cambia la curva de interpolación del keyframe en un tiempo local', mutates: true,
  args: kfArgs.extend({ ease: EaseSchema }),
  label: () => 'Curva de keyframe',
  apply(d, a) {
    const k = keyframeAt(clipOf(d, a.id).kf[a.prop], a.at);
    if (!k) throw new NeonError('NOT_FOUND', 'No hay keyframe en ese tiempo');
    k.ease = a.ease;
    return {};
  },
});

// ═══ Pistas, marcas, proyecto ═══

export const trackAdd = define({
  name: 'track.add', summary: 'Añade una pista de vídeo, audio o texto', mutates: true,
  args: z.object({ kind: z.enum(['video', 'audio', 'text']) }),
  label: () => 'Añadir pista',
  apply(d, a, ctx) {
    const n = d.tracks.filter((x) => x.kind === a.kind).length + 1;
    const tr: Track = { id: ctx.newId('t_'), kind: a.kind, name: `${a.kind === 'video' ? 'Vídeo' : a.kind === 'audio' ? 'Audio' : 'Texto'} ${n}`, muted: false, hidden: false, locked: false };
    if (a.kind === 'audio') d.tracks.push(tr);
    else { const i = d.tracks.findIndex((x) => x.kind === a.kind); d.tracks.splice(i < 0 ? 0 : i, 0, tr); }
    return { trackId: tr.id };
  },
});

export const trackSet = define({
  name: 'track.set', summary: 'Cambia nombre, oculta, silencia o bloquea una pista', mutates: true,
  args: z.object({ id: z.string(), patch: TrackSchema.pick({ name: true, muted: true, hidden: true, locked: true }).partial().strict() }),
  label: () => 'Editar pista',
  apply(d, a) { Object.assign(trackOf(d, a.id), a.patch); return {}; },
});

export const markerToggle = define({
  name: 'marker.toggle', summary: 'Pone o quita una marca de ritmo en un tiempo', mutates: true,
  args: z.object({ t }), label: () => 'Marca',
  apply(d, a) {
    const v = Math.round(a.t * 100) / 100;
    const i = d.markers.findIndex((m) => Math.abs(m - v) < 0.05);
    if (i >= 0) d.markers.splice(i, 1); else d.markers.push(v);
    d.markers.sort((x, y) => x - y);
    return { added: i < 0 };
  },
});

export const projectSet = define({
  name: 'project.set', summary: 'Cambia nombre, resolución, fps o fondo del proyecto', mutates: true,
  args: z.object({ patch: z.object({
    name: z.string().max(200), width: z.number().int().min(16).max(8192), height: z.number().int().min(16).max(8192),
    fps: z.number().int().min(1).max(240), background: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  }).partial().strict() }),
  label: () => 'Ajustes del proyecto',
  apply(d, a) { Object.assign(d, a.patch); return {}; },
});

export const timelineCompact = define({
  name: 'timeline.compact', summary: 'Junta los clips de la pista principal sin huecos', mutates: true,
  args: z.object({}), label: () => 'Compactar',
  apply(d) { compactMain(d); return {}; },
});

export const COMMANDS = [
  clipAdd, textAdd, graphicAdd, clipSplit, clipDelete, clipDuplicate, clipPaste, clipPasteAttributes, clipExtractAudio,
  clipSet, clipMove, keyframeToggle, keyframeSetValue, keyframeEase, trackAdd, trackSet, markerToggle, projectSet, timelineCompact,
] as const;

export type CommandName = (typeof COMMANDS)[number]['name'];
export type ArgsOf<N extends CommandName> = z.input<Extract<(typeof COMMANDS)[number], { name: N }>['args']>;
export type ResultOf<N extends CommandName> = ReturnType<Extract<(typeof COMMANDS)[number], { name: N }>['apply']>;

export const commandRegistry: ReadonlyMap<string, Command> = new Map(COMMANDS.map((c) => [c.name, c as unknown as Command]));
