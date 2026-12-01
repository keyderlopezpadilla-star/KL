import { z } from 'zod';
import {
  AnimPropSchema, ClipPatchSchema, EaseSchema, EffectStyleSchema, NeonError, ShapeStyleSchema, TextStyleSchema, projectDuration,
  sourceSpan, type ArgsOf, type Clip, type CommandName, type Origin, type Project,
} from '@neon/core';
import { importPaths } from '../core/media';
import { loadLut } from '../core/lut';
import type { McpToolResult } from '../core/native';
import { engine, useStore } from '../core/store';
import { detectBeats, freezeFrame, toggleReverse } from '../engine/tools';

/**
 * Catálogo MCP de NEON Studio.
 * Superficie compacta (≈20 herramientas con lotes), tiempos en microsegundos ajustados a frame,
 * cada mutación pasa por los comandos del núcleo con origen `agent{cliente}` → validación, invariantes e historial.
 */

export interface ToolCtx { client: string; session?: string; origin: Origin; batch: boolean }
interface Tool<S extends z.ZodObject = z.ZodObject> {
  name: string;
  title: string;
  description: string;
  input: S;
  annotations: { readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean };
  batchable?: boolean;
  run(args: z.infer<S>, ctx: ToolCtx): unknown | Promise<unknown>;
}
const tool = <S extends z.ZodObject>(t: Tool<S>) => t as unknown as Tool;

// ——— Tiempo: µs en la frontera, segundos en el rejilla de frames dentro ———
const US = 1_000_000;
const fps = () => useStore.getState().project.fps;
export const toUs = (s: number) => Math.round(s * US);
export const fromUs = (us: number) => { const f = fps(); return Math.round((us / US) * f) / f; };
const usField = z.number().int().min(0).max(24 * 3600 * US);
const usPos = z.number().int().positive().max(24 * 3600 * US);
const id = z.string().min(1).max(64);
const expectedRev = z.number().int().optional().describe('Revisión leída; si el proyecto cambió desde entonces la llamada se rechaza');

// ——— Vistas compactas (eficientes en tokens) ———
function clipView(c: Clip, full = false) {
  const base: Record<string, unknown> = {
    id: c.id, track_id: c.trackId, kind: c.kind, label: c.label ?? null,
    start_us: toUs(c.start), duration_us: toUs(c.duration), end_us: toUs(c.start + c.duration),
  };
  if (c.kind === 'media') Object.assign(base, { asset_id: c.assetId, src_in_us: toUs(c.in), src_span_us: toUs(sourceSpan(c)), speed: c.speed });
  if (c.curve) base.speed_curve = c.curve;
  if (c.muted) base.muted = true;
  if (c.volume !== 1) base.volume = c.volume;
  if (c.filter !== 'none') base.filter = c.filter;
  if (c.lut) base.lut = c.lut;
  if (c.mask.type !== 'none') base.mask = c.mask.type;
  if (c.xfade.type !== 'none') base.transition_from_previous = { type: c.xfade.type, duration_s: c.xfade.duration };
  if (c.text) base.text = c.text.content.slice(0, 120);
  if (c.effect) base.effect = c.effect;
  if (c.shape) base.shape = c.shape.shape;
  const kf = Object.entries(c.kf).filter(([, l]) => l?.length).map(([p, l]) => `${p}:${l!.length}`);
  if (kf.length) base.keyframes = kf;
  if (c.reversedFrom) base.reversed = true;
  if (!full) return base;
  return {
    ...base, transform: c.transform, blend: c.blend, fade_in_us: toUs(c.fadeIn), fade_out_us: toUs(c.fadeOut), adjust: c.adjust, filter_amount: c.filterAmount,
    chroma: c.chroma, crop: c.crop, mask: c.mask, background: { fill: c.bgFill, color: c.bgColor }, transition_in: c.tIn, transition_out: c.tOut, xfade: c.xfade,
    kf: Object.fromEntries(Object.entries(c.kf).map(([p, l]) => [p, l!.map((k) => ({ t_us: toUs(k.t), value: k.v, ease: k.ease }))])),
    text_style: c.text, shape_style: c.shape,
  };
}

function summary(p: Project) {
  const s = useStore.getState();
  return {
    rev: engine.rev, name: p.name, width: p.width, height: p.height, fps: p.fps, background: p.background,
    duration_us: toUs(projectDuration(p)),
    tracks: p.tracks.map((t) => ({ id: t.id, kind: t.kind, name: t.name, muted: t.muted, hidden: t.hidden, locked: t.locked, clips: p.clips.filter((c) => c.trackId === t.id).length })),
    clips: [...p.clips].sort((a, b) => a.start - b.start).slice(0, 200).map((c) => clipView(c)),
    clips_total: p.clips.length,
    assets: Object.values(s.assets).map((a) => ({ id: a.id, name: a.name, kind: a.kind, duration_us: toUs(a.duration), width: a.width, height: a.height, has_audio: a.hasAudio })),
    markers_us: p.markers.map(toUs),
    luts: p.luts.map((l) => ({ id: l.id, name: l.name })),
    playhead_us: toUs(s.playhead),
    selection: s.selection,
    can_undo: engine.canUndo,
    session: s.agentSession,
  };
}

// ——— Ejecución de comandos con origen de agente ———
function exec<N extends CommandName>(ctx: ToolCtx, name: N, args: ArgsOf<N>) {
  const r = engine.run(name, args, { origin: ctx.origin, mode: ctx.batch ? 'tx' : 'commit' });
  const s = useStore.getState();
  if (r.applied && s.agentSession && !s.agentSession.ended) useStore.setState({ agentSession: { ...s.agentSession, changes: s.agentSession.changes + 1 } });
  return r.result;
}
function checkRev(rev: number | undefined) {
  if (rev !== undefined && rev !== engine.rev) throw new NeonError('REVISION_CONFLICT', `El proyecto cambió (rev ${engine.rev}, esperabas ${rev})`, 'Vuelve a leer con project_read y reaplica', { current_rev: engine.rev });
}
const clipById = (cid: string) => {
  const c = useStore.getState().project.clips.find((x) => x.id === cid);
  if (!c) throw new NeonError('NOT_FOUND', `No existe el clip ${cid}`, 'Lee los ids con project_read');
  return c;
};

/** Parche de clip con tiempos en µs en la frontera. */
const ClipSetSchema = ClipPatchSchema.omit({ start: true, in: true, duration: true, fadeIn: true, fadeOut: true, kf: true }).extend({
  start_us: usField, src_in_us: usField, duration_us: usPos, fade_in_us: usField, fade_out_us: usField,
}).partial().strict();

function patchFromSet(set: z.infer<typeof ClipSetSchema>) {
  const { start_us, src_in_us, duration_us, fade_in_us, fade_out_us, ...rest } = set;
  const patch: Record<string, unknown> = { ...rest };
  if (start_us !== undefined) patch.start = fromUs(start_us);
  if (src_in_us !== undefined) patch.in = src_in_us / US;
  if (duration_us !== undefined) patch.duration = Math.max(1 / fps(), fromUs(duration_us));
  if (fade_in_us !== undefined) patch.fadeIn = fade_in_us / US;
  if (fade_out_us !== undefined) patch.fadeOut = fade_out_us / US;
  return patch as ArgsOf<'clip.set'>['patch'];
}

// ═══ Herramientas ═══

const TOOLS: Tool[] = [
  tool({
    name: 'project_read', title: 'Leer proyecto',
    description: 'Lee el proyecto abierto. view: summary (pistas, clips compactos, medios, marcas, rev), clips (página de clips, filtrable por pista/rango), clip (detalle completo de clip_ids), history (últimos pasos con su origen), session (sesión de agente). Tiempos en µs.',
    input: z.object({
      view: z.enum(['summary', 'clips', 'clip', 'history', 'session']).default('summary'),
      clip_ids: z.array(id).max(50).optional(), track_id: id.optional(), range_us: z.tuple([usField, usField]).optional(),
      limit: z.number().int().min(1).max(500).default(100), offset: z.number().int().min(0).default(0),
    }),
    annotations: { readOnlyHint: true, idempotentHint: true },
    run(a) {
      const p = useStore.getState().project;
      if (a.view === 'summary') return summary(p);
      if (a.view === 'clip') return { rev: engine.rev, clips: (a.clip_ids ?? []).map((x) => clipView(clipById(x), true)) };
      if (a.view === 'history') return { rev: engine.rev, steps: engine.history(30) };
      if (a.view === 'session') return { rev: engine.rev, session: useStore.getState().agentSession };
      let cs = [...p.clips].sort((x, y) => x.start - y.start);
      if (a.track_id) cs = cs.filter((c) => c.trackId === a.track_id);
      if (a.range_us) { const [r0, r1] = a.range_us.map((u) => u / US); cs = cs.filter((c) => c.start < r1 && c.start + c.duration > r0); }
      return { rev: engine.rev, total: cs.length, offset: a.offset, clips: cs.slice(a.offset, a.offset + a.limit).map((c) => clipView(c)) };
    },
  }),

  tool({
    name: 'frame_snapshot', title: 'Ver fotograma',
    description: 'Renderiza el fotograma de un tiempo (con todos los efectos) y lo devuelve como imagen PNG para comprobarlo visualmente.',
    input: z.object({ t_us: usField, width: z.number().int().min(64).max(768).default(512) }),
    annotations: { readOnlyHint: true, idempotentHint: true },
    async run(a) {
      const s = useStore.getState();
      const p = s.project;
      const w = a.width - (a.width % 2), h = Math.max(2, Math.round((w * p.height) / p.width / 2) * 2);
      const { exportFrame } = await import('../engine/export');
      const blob = await exportFrame(p, s.assets, a.t_us / US, w, h);
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let bin = '';
      for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      return { __image: btoa(bin), t_us: a.t_us, width: w, height: h };
    },
  }),

  tool({
    name: 'media_import', title: 'Importar medios',
    description: 'Importa vídeo, audio o imágenes por ruta absoluta (solo carpetas de medios del usuario o del proyecto). Los archivos originales nunca se modifican.',
    input: z.object({ paths: z.array(z.string().min(1)).min(1).max(100) }),
    annotations: { idempotentHint: false },
    async run(a) {
      const assets = await importPaths(a.paths);
      return { imported: assets.map((x) => ({ id: x.id, name: x.name, kind: x.kind, duration_us: toUs(x.duration), width: x.width, height: x.height, has_audio: x.hasAudio })) };
    },
  }),

  tool({
    name: 'clips_add', title: 'Añadir clips', batchable: true,
    description: 'Añade medios importados a la línea de tiempo. Sin at_us se colocan al final de su pista (vídeo → pista principal, audio → primera pista de audio libre).',
    input: z.object({ items: z.array(z.object({ asset_id: id, at_us: usField.optional(), track_id: id.optional() })).min(1).max(50), expected_rev: expectedRev }),
    annotations: {},
    run(a, ctx) {
      checkRev(a.expected_rev);
      const ids = a.items.map((it) => exec(ctx, 'clip.add', { assetId: it.asset_id, at: it.at_us !== undefined ? fromUs(it.at_us) : undefined, trackId: it.track_id }).clipId);
      return { rev: engine.rev, clips: ids.map((x) => clipView(clipById(x))) };
    },
  }),

  tool({
    name: 'clips_update', title: 'Editar clips', batchable: true,
    description: 'Cambia propiedades de clips con un parche parcial: start_us, src_in_us, duration_us, fade_in_us, fade_out_us, speed, speed curve (curve), transform {x,y,scale,rotation,opacity,flipX,flipY}, volume, muted, adjust {brightness,contrast,saturation,temperature,tint,hue,vignette,fade,sharpen,highlights,shadows} (−1..1), filter (none|neon|cyber|teal|noir|film|moody|vivid|warm|cold|vhs), filterAmount, lut, chroma, crop {l,t,r,b}, mask, bgFill (none|blur|color), blend, tIn/tOut/xfade {type,duration en s}, text, shape, effect, label.',
    input: z.object({ items: z.array(z.object({ clip_id: id, set: ClipSetSchema })).min(1).max(100), expected_rev: expectedRev }),
    annotations: { idempotentHint: true },
    run(a, ctx) {
      checkRev(a.expected_rev);
      for (const it of a.items) exec(ctx, 'clip.set', { id: it.clip_id, patch: patchFromSet(it.set) });
      return { rev: engine.rev, clips: a.items.map((it) => clipView(clipById(it.clip_id))) };
    },
  }),

  tool({
    name: 'clips_move', title: 'Mover clips', batchable: true,
    description: 'Mueve clips a otro tiempo y, opcionalmente, a otra pista del mismo tipo. Se rechaza si se solapan con otros clips.',
    input: z.object({ items: z.array(z.object({ clip_id: id, start_us: usField, track_id: id.optional() })).min(1).max(200), expected_rev: expectedRev }),
    annotations: { idempotentHint: true },
    run(a, ctx) {
      checkRev(a.expected_rev);
      exec(ctx, 'clip.move', { items: a.items.map((it) => ({ id: it.clip_id, start: fromUs(it.start_us), trackId: it.track_id })) });
      return { rev: engine.rev, clips: a.items.map((it) => clipView(clipById(it.clip_id))) };
    },
  }),

  tool({
    name: 'clips_split', title: 'Dividir', batchable: true,
    description: 'Divide en at_us todos los clips que lo crucen, o solo clip_ids. Conserva keyframes y curvas de velocidad.',
    input: z.object({ at_us: usField, clip_ids: z.array(id).max(200).optional(), expected_rev: expectedRev }),
    annotations: {},
    run(a, ctx) {
      checkRev(a.expected_rev);
      const r = exec(ctx, 'clip.split', { at: fromUs(a.at_us), clipIds: a.clip_ids });
      return { rev: engine.rev, created: r.clipIds.map((x) => clipView(clipById(x))) };
    },
  }),

  tool({
    name: 'clips_delete', title: 'Borrar clips', batchable: true,
    description: 'Borra clips. ripple: true cierra el hueco en su pista. dry_run: true valida sin borrar. Más de 10 clips fuera de una sesión de agente requiere confirm: true.',
    input: z.object({ clip_ids: z.array(id).min(1).max(500), ripple: z.boolean().default(false), dry_run: z.boolean().default(false), confirm: z.boolean().default(false), expected_rev: expectedRev }),
    annotations: { destructiveHint: true },
    run(a, ctx) {
      checkRev(a.expected_rev);
      const s = useStore.getState();
      if (a.clip_ids.length > 10 && !a.confirm && !(s.agentSession && !s.agentSession.ended)) {
        throw new NeonError('CONFIRM_REQUIRED', `Vas a borrar ${a.clip_ids.length} clips`, 'Pide confirmación al usuario y repite con confirm: true, o abre una agent_session');
      }
      for (const x of a.clip_ids) clipById(x);
      if (a.dry_run) {
        engine.run('clip.delete', { ids: a.clip_ids, ripple: a.ripple }, { dryRun: true, origin: ctx.origin });
        return { rev: engine.rev, would_delete: a.clip_ids.length };
      }
      exec(ctx, 'clip.delete', { ids: a.clip_ids, ripple: a.ripple });
      return { rev: engine.rev, deleted: a.clip_ids.length };
    },
  }),

  tool({
    name: 'clips_duplicate', title: 'Duplicar clips', batchable: true,
    description: 'Duplica clips justo detrás de sí mismos.',
    input: z.object({ clip_ids: z.array(id).min(1).max(100), expected_rev: expectedRev }),
    annotations: {},
    run(a, ctx) {
      checkRev(a.expected_rev);
      const r = exec(ctx, 'clip.duplicate', { ids: a.clip_ids });
      return { rev: engine.rev, created: r.clipIds.map((x) => clipView(clipById(x))) };
    },
  }),

  tool({
    name: 'keyframes_set', title: 'Animar con keyframes', batchable: true,
    description: 'Sustituye los keyframes de una propiedad (x, y, scale, rotation, opacity, volume). t_us es tiempo LOCAL del clip (0 = su inicio). keys vacío quita la animación.',
    input: z.object({ clip_id: id, prop: AnimPropSchema, keys: z.array(z.object({ t_us: usField, value: z.number().finite(), ease: EaseSchema.default('easeInOut') })).max(500), expected_rev: expectedRev }),
    annotations: { idempotentHint: true },
    run(a, ctx) {
      checkRev(a.expected_rev);
      const c = clipById(a.clip_id);
      const keys = [...a.keys].sort((x, y) => x.t_us - y.t_us).map((k) => ({ t: Math.min(c.duration, fromUs(k.t_us)), v: k.value, ease: k.ease }));
      const kf = { ...c.kf, [a.prop]: keys };
      if (!keys.length) delete (kf as Record<string, unknown>)[a.prop];
      exec(ctx, 'clip.set', { id: c.id, patch: { kf } });
      return { rev: engine.rev, clip: clipView(clipById(c.id), true) };
    },
  }),

  tool({
    name: 'text_add', title: 'Añadir texto', batchable: true,
    description: 'Añade un texto. style acepta: font, size, weight, color, glow (0..3), glowColor, stroke, strokeColor, shadow, align, box, boxColor, tracking, anim (none|fade|pop|rise|type|flicker), animDur (s). x/y en píxeles del proyecto desde el centro.',
    input: z.object({ at_us: usField, content: z.string().min(1).max(5000), duration_us: usPos.optional(), style: TextStyleSchema.partial().optional(), x: z.number().finite().optional(), y: z.number().finite().optional(), expected_rev: expectedRev }),
    annotations: {},
    run(a, ctx) {
      checkRev(a.expected_rev);
      const { clipId } = exec(ctx, 'text.add', { at: fromUs(a.at_us), content: a.content, duration: a.duration_us ? fromUs(a.duration_us) : undefined });
      if (a.style || a.x !== undefined || a.y !== undefined) {
        exec(ctx, 'clip.set', { id: clipId, patch: { ...(a.style ? { text: a.style } : {}), transform: { ...(a.x !== undefined ? { x: a.x } : {}), ...(a.y !== undefined ? { y: a.y } : {}) } } });
      }
      return { rev: engine.rev, clip: clipView(clipById(clipId)) };
    },
  }),

  tool({
    name: 'graphic_add', title: 'Añadir forma, sticker o efecto', batchable: true,
    description: 'kind shape (rect|ellipse|triangle|line|star|heart), sticker (emoji) o effect: capa que procesa todo lo que hay debajo (shake|rgb|glitch|vhs|pulse|pixel|mirror|kaleido|grain|bloom|strobe|wave|bulge|blur|bw|adjust).',
    input: z.object({
      kind: z.enum(['shape', 'sticker', 'effect']), at_us: usField, duration_us: usPos.optional(),
      shape: ShapeStyleSchema.shape.shape.optional(), emoji: z.string().max(16).optional(), effect: EffectStyleSchema.shape.type.optional(),
      intensity: z.number().min(0).max(1).optional(), expected_rev: expectedRev,
    }),
    annotations: {},
    run(a, ctx) {
      checkRev(a.expected_rev);
      const at = fromUs(a.at_us);
      const r = a.kind === 'shape' ? exec(ctx, 'graphic.add', { kind: 'shape', shape: a.shape ?? 'rect', at })
        : a.kind === 'sticker' ? exec(ctx, 'graphic.add', { kind: 'sticker', emoji: a.emoji ?? '✨', at })
        : exec(ctx, 'graphic.add', { kind: 'effect', effect: a.effect ?? 'glitch', at, duration: a.duration_us ? fromUs(a.duration_us) : undefined });
      if (a.duration_us && a.kind !== 'effect') exec(ctx, 'clip.set', { id: r.clipId, patch: { duration: fromUs(a.duration_us) } });
      if (a.intensity !== undefined && a.kind === 'effect') exec(ctx, 'clip.set', { id: r.clipId, patch: { effect: { intensity: a.intensity } } });
      return { rev: engine.rev, clip: clipView(clipById(r.clipId)) };
    },
  }),

  tool({
    name: 'tracks', title: 'Pistas', batchable: true,
    description: 'action add (kind video|audio|text) o update (track_id + set {name, muted, hidden, locked}).',
    input: z.object({ action: z.enum(['add', 'update']), kind: z.enum(['video', 'audio', 'text']).optional(), track_id: id.optional(), set: z.object({ name: z.string().max(80), muted: z.boolean(), hidden: z.boolean(), locked: z.boolean() }).partial().optional(), expected_rev: expectedRev }),
    annotations: {},
    run(a, ctx) {
      checkRev(a.expected_rev);
      if (a.action === 'add') return { rev: engine.rev, ...exec(ctx, 'track.add', { kind: a.kind ?? 'video' }) };
      if (!a.track_id || !a.set) throw new NeonError('BAD_ARGS', 'update requiere track_id y set');
      exec(ctx, 'track.set', { id: a.track_id, patch: a.set });
      return { rev: engine.rev };
    },
  }),

  tool({
    name: 'project_update', title: 'Ajustes del proyecto', batchable: true,
    description: 'Cambia name, width, height (p. ej. 1080×1920 para 9:16), fps (entero) o background (#rrggbb).',
    input: z.object({ name: z.string().max(200).optional(), width: z.number().int().min(16).max(8192).optional(), height: z.number().int().min(16).max(8192).optional(), fps: z.number().int().min(1).max(240).optional(), background: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(), expected_rev: expectedRev }),
    annotations: { idempotentHint: true },
    run(a, ctx) {
      checkRev(a.expected_rev);
      const { expected_rev: _r, ...patch } = a;
      exec(ctx, 'project.set', { patch });
      return { rev: engine.rev };
    },
  }),

  tool({
    name: 'markers', title: 'Marcas de ritmo', batchable: true,
    description: 'action add/remove (t_us), clear o list. Las marcas imantan los clips al arrastrar.',
    input: z.object({ action: z.enum(['add', 'remove', 'clear', 'list']), t_us: usField.optional() }),
    annotations: {},
    run(a, ctx) {
      const p = useStore.getState().project;
      if (a.action === 'list') return { markers_us: p.markers.map(toUs) };
      if (a.action === 'clear') { for (const m of [...p.markers]) exec(ctx, 'marker.toggle', { t: m }); return { rev: engine.rev, markers_us: [] }; }
      if (a.t_us === undefined) throw new NeonError('BAD_ARGS', 't_us es obligatorio');
      const t = a.t_us / US;
      const has = p.markers.some((m) => Math.abs(m - t) < 0.05);
      if ((a.action === 'add') !== has) exec(ctx, 'marker.toggle', { t });
      return { rev: engine.rev, markers_us: useStore.getState().project.markers.map(toUs) };
    },
  }),

  tool({
    name: 'clip_tools', title: 'Herramientas de clip',
    description: 'action freeze (congela el fotograma at_us e inserta hold_us de imagen fija), reverse (invierte o vuelve al original; procesa el vídeo), extract_audio (separa el audio a una pista de audio), detect_beats (añade marcas en los golpes de un clip con audio).',
    input: z.object({ action: z.enum(['freeze', 'reverse', 'extract_audio', 'detect_beats']), clip_id: id, at_us: usField.optional(), hold_us: usPos.max(30 * US).optional(), sensitivity: z.number().min(0).max(1).default(0.5) }),
    annotations: {},
    async run(a, ctx) {
      clipById(a.clip_id);
      const before = engine.historySize;
      const s = useStore.getState();
      if (a.action === 'extract_audio') exec(ctx, 'clip.extractAudio', { id: a.clip_id });
      else if (a.action === 'detect_beats') detectBeats(a.clip_id, a.sensitivity, ctx.origin);
      else if (a.action === 'reverse') await toggleReverse(a.clip_id, () => {}, ctx.origin);
      else {
        if (a.at_us !== undefined) s.setPlayhead(a.at_us / US);
        await freezeFrame(a.clip_id, a.hold_us ? a.hold_us / US : 2, ctx.origin);
      }
      return { rev: engine.rev, steps: engine.historySize - before, clip: useStore.getState().project.clips.some((c) => c.id === a.clip_id) ? clipView(clipById(a.clip_id)) : null };
    },
  }),

  tool({
    name: 'lut_import', title: 'Importar LUT',
    description: 'Importa un LUT 3D .cube y, opcionalmente, lo aplica a clip_ids.',
    input: z.object({ path: z.string().min(1), clip_ids: z.array(id).max(200).optional(), amount: z.number().min(0).max(1).default(1) }),
    annotations: {},
    async run(a, ctx) {
      const l = await loadLut(a.path);
      engine.edit('Importar LUT', (d) => {
        d.luts.push(l);
        for (const c of d.clips) if (a.clip_ids?.includes(c.id)) c.lut = { id: l.id, amount: a.amount };
      }, { origin: ctx.origin });
      return { rev: engine.rev, lut: { id: l.id, name: l.name } };
    },
  }),

  tool({
    name: 'history', title: 'Historial',
    description: 'action undo/redo (steps veces) o list. Durante una agent_session ajena, deshacer está bloqueado para los demás.',
    input: z.object({ action: z.enum(['undo', 'redo', 'list']), steps: z.number().int().min(1).max(50).default(1) }),
    annotations: {},
    run(a, ctx) {
      const s = useStore.getState().agentSession;
      if (a.action !== 'list' && s && !s.ended && s.client !== ctx.client) throw new NeonError('LOCKED', `${s.client} tiene una sesión abierta («${s.reason}»)`, 'Espera a que termine o pide al usuario que la cierre');
      const done: string[] = [];
      for (let i = 0; a.action !== 'list' && i < a.steps; i++) {
        try { done.push((a.action === 'undo' ? engine.undo() : engine.redo()).label); } catch (e) { if (e instanceof NeonError && /NOTHING/.test(e.code)) break; throw e; }
      }
      return { rev: engine.rev, done, steps: engine.history(20) };
    },
  }),

  tool({
    name: 'agent_session', title: 'Sesión de agente',
    description: 'begin (reason): crea un punto de restauración, bloquea el deshacer del usuario y le muestra lo que haces para que lo apruebe o revierta. end: cierra la sesión (llámalo también si fallas). status: estado actual. force: true toma una sesión abandonada.',
    input: z.object({ action: z.enum(['begin', 'end', 'status']), reason: z.string().max(200).optional(), force: z.boolean().default(false) }),
    annotations: {},
    run(a, ctx) {
      const st = useStore.getState();
      const cur = st.agentSession;
      if (a.action === 'status') return { session: cur };
      if (a.action === 'begin') {
        if (cur && !cur.ended && cur.client !== ctx.client && !a.force) throw new NeonError('LOCKED', `Ya hay una sesión de ${cur.client}`, 'Espera o usa force: true si está abandonada');
        engine.end();
        const session = { client: ctx.client, sessionId: ctx.session, reason: a.reason || 'Edición', mark: engine.historySize, startRev: engine.rev, startedAt: Date.now(), ended: false, changes: 0 };
        useStore.setState({ agentSession: session });
        return { session };
      }
      if (!cur || cur.ended) return { session: cur };
      if (cur.client !== ctx.client && !a.force) throw new NeonError('LOCKED', `La sesión es de ${cur.client}`);
      const session = { ...cur, ended: true };
      useStore.setState({ agentSession: session });
      return { session, note: 'El usuario verá los cambios para aprobarlos o revertirlos.' };
    },
  }),

  tool({
    name: 'export_start', title: 'Exportar',
    description: 'Inicia una exportación: kind video (MP4 H.264+AAC), frame (PNG del t_us) o audio (M4A). Sin path se guarda en Vídeos/NEON Studio/Exportaciones. Nunca sobrescribe salvo overwrite: true. Devuelve job_id; consulta con export_status.',
    input: z.object({
      kind: z.enum(['video', 'frame', 'audio']).default('video'), path: z.string().optional(), name: z.string().max(80).optional(), overwrite: z.boolean().default(false),
      height: z.number().int().min(144).max(4320).default(1080), fps: z.number().int().min(1).max(120).optional(), quality: z.enum(['medium', 'high', 'max']).default('high'), t_us: usField.optional(),
    }),
    annotations: {},
    run(a) {
      if (!a.path) throw new NeonError('BAD_ARGS', 'Falta la ruta resuelta por el host');
      return { job: startJob(a as Required<Pick<typeof a, 'path'>> & typeof a) };
    },
  }),

  tool({
    name: 'export_status', title: 'Estado de exportación',
    description: 'Estado de un trabajo de exportación. wait_s (≤60) espera hasta que cambie o termine.',
    input: z.object({ job_id: id, wait_s: z.number().min(0).max(60).default(0) }),
    annotations: { readOnlyHint: true },
    async run(a) {
      const j = jobs.get(a.job_id);
      if (!j) throw new NeonError('NOT_FOUND', `No existe el trabajo ${a.job_id}`);
      const t0 = performance.now(), from = j.progress;
      while (a.wait_s > 0 && j.state === 'running' && j.progress === from && performance.now() - t0 < a.wait_s * 1000) await new Promise((r) => setTimeout(r, 250));
      return { job: publicJob(j) };
    },
  }),
];

// ——— Trabajos de exportación ———
interface Job { id: string; kind: string; state: 'running' | 'done' | 'error'; progress: number; info: string; path: string; error?: string; startedAt: number; endedAt?: number }
const jobs = new Map<string, Job>();
const publicJob = (j: Job) => ({ job_id: j.id, kind: j.kind, state: j.state, progress: Math.round(j.progress * 1000) / 1000, info: j.info, output_path: j.state === 'done' ? j.path : null, error: j.error ?? null });

function startJob(a: { kind: 'video' | 'frame' | 'audio'; path: string; height: number; fps?: number; quality: 'medium' | 'high' | 'max'; t_us?: number }) {
  const s = useStore.getState();
  const p = s.project, assets = s.assets;
  const j: Job = { id: `job_${Date.now().toString(36)}`, kind: a.kind, state: 'running', progress: 0, info: 'Preparando', path: a.path, startedAt: Date.now() };
  jobs.set(j.id, j);
  const H = a.height - (a.height % 2), W = Math.round((H * p.width) / p.height / 2) * 2;
  void (async () => {
    try {
      const m = await import('../engine/export');
      if (a.kind === 'video') {
        await m.exportProject(p, assets, { width: W, height: H, fps: a.fps ?? p.fps, quality: a.quality, path: a.path, signal: new AbortController().signal, onProgress: (v, info) => { j.progress = v; j.info = info; } });
      } else if (a.kind === 'frame') {
        const blob = await m.exportFrame(p, assets, (a.t_us ?? toUs(s.playhead)) / US, W, H);
        const { native } = await import('../core/native');
        const fid = await native!.sink.open(a.path);
        await native!.sink.write(fid, 0, new Uint8Array(await blob.arrayBuffer()));
        await native!.sink.close(fid);
      } else {
        await m.exportAudio(p, assets, a.path, new AbortController().signal);
      }
      j.state = 'done'; j.progress = 1; j.info = 'Listo';
    } catch (e) {
      j.state = 'error'; j.error = String((e as Error)?.message ?? e);
    }
    j.endedAt = Date.now();
  })();
  return publicJob(j);
}

// ——— Catálogo y despacho ———
const byName = new Map(TOOLS.map((t) => [t.name, t]));

/** Lote todo-o-nada: un solo paso de deshacer. */
const batchTool = tool({
  name: 'edit_batch', title: 'Lote de ediciones',
  description: `Ejecuta varias ediciones como UN paso de deshacer, todo o nada: si una falla, no se aplica ninguna. ops: [{tool, args}] con tool ∈ ${TOOLS.filter((t) => t.batchable).map((t) => t.name).join(', ')}.`,
  input: z.object({ ops: z.array(z.object({ tool: z.string(), args: z.record(z.string(), z.unknown()) })).min(1).max(100), label: z.string().max(80).optional(), expected_rev: expectedRev }),
  annotations: {},
  async run(a, ctx) {
    checkRev(a.expected_rev);
    engine.begin(a.label || `Lote (${ctx.client})`, ctx.origin);
    const results: unknown[] = [];
    for (let i = 0; i < a.ops.length; i++) {
      const op = a.ops[i];
      const t = byName.get(op.tool);
      try {
        if (!t?.batchable) throw new NeonError('BAD_ARGS', `«${op.tool}» no se puede usar en un lote`);
        const parsed = t.input.safeParse(op.args);
        if (!parsed.success) throw new NeonError('BAD_ARGS', parsed.error.issues.map((x) => `${x.path.join('.')}: ${x.message}`).join('; '));
        results.push(await t.run(parsed.data, { ...ctx, batch: true }));
      } catch (e) {
        engine.abort();
        const ne = e instanceof NeonError ? e : new NeonError('BAD_ARGS', String((e as Error).message));
        throw new NeonError(ne.code, `op ${i} (${op.tool}): ${ne.message}`, `${ne.fix ?? ''} · No se ha aplicado nada del lote`.trim(), { failed_index: i, ...(ne.details ? { details: ne.details } : {}) });
      }
    }
    const end = engine.end();
    if (end.reverted) throw end.reverted;
    return { rev: engine.rev, results };
  },
});
TOOLS.push(batchTool);
byName.set(batchTool.name, batchTool);

export function listTools() {
  return TOOLS.map((t) => ({
    name: t.name,
    title: t.title,
    description: t.description,
    inputSchema: z.toJSONSchema(t.input, { io: 'input', unrepresentable: 'any' }),
    annotations: { title: t.title, ...t.annotations },
  }));
}

const log = (client: string, toolName: string, ok: boolean, detail: string) => {
  const s = useStore.getState();
  useStore.setState({ activity: [...s.activity.slice(-199), { at: Date.now(), client, tool: toolName, ok, detail: detail.slice(0, 200) }] });
};

export async function callTool(name: string, args: Record<string, unknown>, client: string, session?: string): Promise<McpToolResult> {
  const t = byName.get(name);
  const ctx: ToolCtx = { client, session, origin: { kind: 'agent', client, session }, batch: false };
  try {
    if (!t) throw new NeonError('UNKNOWN_COMMAND', `Herramienta desconocida: ${name}`);
    const parsed = t.input.safeParse(args ?? {});
    if (!parsed.success) throw new NeonError('BAD_ARGS', parsed.error.issues.map((x) => `${x.path.join('.') || 'args'}: ${x.message}`).join('; '), 'Revisa el inputSchema de la herramienta');
    const out = (await t.run(parsed.data, ctx)) as Record<string, unknown>;
    log(client, name, true, t.annotations.readOnlyHint ? 'lectura' : engine.last()?.label ?? 'ok');
    if (out && typeof out.__image === 'string') {
      const { __image, ...meta } = out;
      return { content: [{ type: 'image', data: __image, mimeType: 'image/png' }, { type: 'text', text: JSON.stringify(meta) }] };
    }
    return { content: [{ type: 'text', text: JSON.stringify(out) }], structuredContent: out };
  } catch (e) {
    const ne = e instanceof NeonError ? e : new NeonError('BAD_ARGS', String((e as Error)?.message ?? e));
    log(client, name, false, ne.message);
    return { isError: true, content: [{ type: 'text', text: JSON.stringify(ne.toJSON()) }] };
  }
}
