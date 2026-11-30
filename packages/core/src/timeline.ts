import { mainTrackId } from './defaults';
import type { Project, TrackKind } from './types';

/** Utilidades puras sobre la línea de tiempo (sin estado, sin efectos). */

export const EPS = 1e-4;

/** ¿Cabe [start, start+dur) en la pista sin solaparse? */
export function fits(p: Project, trackId: string, start: number, dur: number, ignore: readonly string[] = []) {
  return !p.clips.some((c) => c.trackId === trackId && !ignore.includes(c.id) && start < c.start + c.duration - 1e-6 && start + dur > c.start + 1e-6);
}

/** Primer hueco libre en la pista a partir de `from`. */
export function firstGap(p: Project, trackId: string, from: number, dur: number) {
  const cs = p.clips.filter((c) => c.trackId === trackId).sort((a, b) => a.start - b.start);
  let t = from;
  for (const c of cs) {
    if (t + dur <= c.start + 1e-6) break;
    if (t < c.start + c.duration) t = Math.max(t, c.start + c.duration);
  }
  return t;
}

/** Pista principal magnética: ordena y junta los clips sin huecos. */
export function compactMain(p: Project) {
  const main = mainTrackId(p);
  if (!main) return;
  let t = 0;
  for (const c of p.clips.filter((x) => x.trackId === main).sort((a, b) => a.start - b.start)) { c.start = t; t += c.duration; }
}

export const lastTrackOfKind = (p: Project, kind: TrackKind) => [...p.tracks].reverse().find((t) => t.kind === kind) ?? null;

export const trackEnd = (p: Project, trackId: string) => p.clips.reduce((m, c) => (c.trackId === trackId ? Math.max(m, c.start + c.duration) : m), 0);

/** Ajusta un tiempo a la rejilla de frames. */
export const snapToFrame = (t: number, fps: number) => Math.round(t * fps) / fps;
