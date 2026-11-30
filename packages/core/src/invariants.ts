import { sourceSpan } from './anim';
import type { Project } from './types';

/** Medios conocidos por el motor: lo mínimo para validar límites de material fuente. */
export interface AssetMeta { id: string; kind: 'video' | 'audio' | 'image'; duration: number; width: number; height: number; hasAudio: boolean; name: string }

export interface Violation { code: string; ref: string; message: string }

const finiteDeep = (v: unknown): boolean => {
  if (typeof v === 'number') return Number.isFinite(v);
  if (Array.isArray(v)) return v.every(finiteDeep);
  if (v && typeof v === 'object') return Object.values(v).every(finiteDeep);
  return true;
};

/**
 * Reglas que todo commit debe respetar (venga de la UI o de un agente).
 * Devuelve la lista de violaciones; el motor rechaza un commit que introduzca alguna nueva.
 */
export function validateProject(p: Project, assets: Record<string, AssetMeta> = {}): Violation[] {
  const out: Violation[] = [];
  const frame = 1 / Math.max(1, p.fps);
  const tracks = new Map(p.tracks.map((t) => [t.id, t]));
  if (tracks.size !== p.tracks.length) out.push({ code: 'DUPLICATE_TRACK', ref: 'tracks', message: 'Ids de pista repetidos' });
  const ids = new Set<string>();
  for (const c of p.clips) {
    if (ids.has(c.id)) out.push({ code: 'DUPLICATE_CLIP', ref: c.id, message: 'Id de clip repetido' });
    ids.add(c.id);
    const tr = tracks.get(c.trackId);
    if (!tr) { out.push({ code: 'ORPHAN_CLIP', ref: c.id, message: `La pista ${c.trackId} no existe` }); continue; }
    if (tr.kind === 'audio' && c.kind !== 'media') out.push({ code: 'TRACK_KIND', ref: c.id, message: `Un clip «${c.kind}» no puede ir en una pista de audio` });
    if (tr.kind !== 'audio' && c.kind === 'media' && c.assetId && assets[c.assetId]?.kind === 'audio') out.push({ code: 'TRACK_KIND', ref: c.id, message: 'Un audio solo puede ir en una pista de audio' });
    if (!finiteDeep(c)) out.push({ code: 'NOT_FINITE', ref: c.id, message: 'Valores numéricos no finitos' });
    if (c.start < -1e-6) out.push({ code: 'NEGATIVE_START', ref: c.id, message: 'Empieza antes de 0' });
    if (c.duration < frame - 1e-6) out.push({ code: 'TOO_SHORT', ref: c.id, message: 'Dura menos de un frame' });
    if (c.in < -1e-6) out.push({ code: 'NEGATIVE_IN', ref: c.id, message: 'Punto de entrada negativo' });
    if (c.kind === 'text' && !c.text) out.push({ code: 'MISSING_STYLE', ref: c.id, message: 'Texto sin estilo' });
    if (c.kind === 'shape' && !c.shape) out.push({ code: 'MISSING_STYLE', ref: c.id, message: 'Forma sin estilo' });
    if (c.kind === 'effect' && !c.effect) out.push({ code: 'MISSING_STYLE', ref: c.id, message: 'Efecto sin parámetros' });
    if (c.kind === 'media') {
      if (!c.assetId) out.push({ code: 'MISSING_ASSET', ref: c.id, message: 'Clip de medio sin assetId' });
      const a = c.assetId ? assets[c.assetId] : undefined;
      if (a && a.kind !== 'image' && a.duration > 0 && c.in + sourceSpan(c) > a.duration + frame * 2 + 1e-3) {
        out.push({ code: 'SOURCE_OVERRUN', ref: c.id, message: `Usa ${(c.in + sourceSpan(c)).toFixed(2)} s de un medio de ${a.duration.toFixed(2)} s` });
      }
    }
  }
  // Solapes dentro de cada pista
  for (const t of p.tracks) {
    const cs = p.clips.filter((c) => c.trackId === t.id).sort((a, b) => a.start - b.start);
    for (let i = 1; i < cs.length; i++) {
      if (cs[i].start < cs[i - 1].start + cs[i - 1].duration - 1e-3) out.push({ code: 'OVERLAP', ref: `${cs[i - 1].id}|${cs[i].id}`, message: `«${cs[i - 1].label ?? cs[i - 1].id}» y «${cs[i].label ?? cs[i].id}» se solapan en «${t.name}»` });
    }
  }
  return out;
}

/** Violaciones de `after` que no existían en `before` (los proyectos antiguos no bloquean ediciones nuevas). */
export function newViolations(before: Violation[], after: Violation[]): Violation[] {
  const seen = new Set(before.map((v) => `${v.code}:${v.ref}`));
  return after.filter((v) => !seen.has(`${v.code}:${v.ref}`));
}
