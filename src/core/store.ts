import { create } from 'zustand';
import { ASPECTS, baseClip, defaultText, newProject, projectDuration, uid } from './defaults';
import { keyframeAt, upsertKeyframe, valueAt } from './anim';
import type { AnimProp, Asset, Clip, Project, Track, TrackKind } from './types';

type Mutator = (p: Project) => void;
export type Panel = 'media' | 'text' | 'audio' | 'filters' | 'transitions';
export type Mode = 'cut' | 'live';
export type Accent = 'cyan' | 'magenta' | 'acid';

interface State {
  project: Project;
  assets: Record<string, Asset>;
  projectPath: string | null;
  dirty: boolean;
  past: Project[];
  future: Project[];
  selection: string[];
  playhead: number;
  playing: boolean;
  zoom: number; // px por segundo
  snap: boolean;
  mode: Mode;
  panel: Panel;
  accent: Accent;
  toast: { id: number; text: string; tone: 'info' | 'error' } | null;
}

interface Actions {
  mutate(fn: Mutator, history?: boolean): void;
  checkpoint(): void;
  undo(): void;
  redo(): void;
  loadProject(p: Project, assets: Record<string, Asset>, path: string | null): void;
  setProjectPath(p: string | null): void;
  addAsset(a: Asset): void;
  addClipFromAsset(assetId: string, at?: number, trackId?: string): string | null;
  addTextClip(at?: number): string;
  updateClip(id: string, patch: (c: Clip) => void, history?: boolean): void;
  splitAtPlayhead(): void;
  deleteSelected(ripple?: boolean): void;
  duplicateSelected(): void;
  toggleKeyframe(id: string, prop: AnimProp): void;
  setAnimated(id: string, prop: AnimProp, v: number): void;
  addTrack(kind: TrackKind): void;
  patchTrack(id: string, patch: Partial<Track>): void;
  toggleMarker(): void;
  select(ids: string[]): void;
  setPlayhead(t: number): void;
  setPlaying(v: boolean): void;
  setZoom(z: number): void;
  set<K extends keyof State>(k: K, v: State[K]): void;
  notify(text: string, tone?: 'info' | 'error'): void;
}

const clone = <T,>(v: T): T => structuredClone(v);
const trackFor = (p: Project, kind: TrackKind) => [...p.tracks].reverse().find((t) => t.kind === kind) ?? null;

/** ¿Cabe [start, start+dur) en la pista sin solaparse? */
export function fits(p: Project, trackId: string, start: number, dur: number, ignore: string[] = []) {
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

export const useStore = create<State & Actions>((set, get) => ({
  project: newProject(),
  assets: {},
  projectPath: null,
  dirty: false,
  past: [],
  future: [],
  selection: [],
  playhead: 0,
  playing: false,
  zoom: 80,
  snap: true,
  mode: 'cut',
  panel: 'media',
  accent: (localStorage.getItem('neon.accent') as Accent) || 'cyan',
  toast: null,

  mutate(fn, history = true) {
    const s = get();
    const next = clone(s.project);
    fn(next);
    set({
      project: next,
      dirty: true,
      past: history ? [...s.past, s.project].slice(-150) : s.past,
      future: history ? [] : s.future,
    });
  },
  checkpoint() {
    const s = get();
    set({ past: [...s.past, s.project].slice(-150), future: [] });
  },
  undo() {
    const s = get();
    const prev = s.past[s.past.length - 1];
    if (!prev) return;
    set({ project: prev, past: s.past.slice(0, -1), future: [s.project, ...s.future], dirty: true });
  },
  redo() {
    const s = get();
    const next = s.future[0];
    if (!next) return;
    set({ project: next, future: s.future.slice(1), past: [...s.past, s.project], dirty: true });
  },
  loadProject(project, assets, path) {
    set({ project, assets, projectPath: path, past: [], future: [], selection: [], playhead: 0, playing: false, dirty: false });
  },
  setProjectPath(p) { set({ projectPath: p, dirty: false }); },
  addAsset(a) { set({ assets: { ...get().assets, [a.id]: a } }); },

  addClipFromAsset(assetId, at, trackId) {
    const s = get();
    const a = s.assets[assetId];
    if (!a) return null;
    const kind: TrackKind = a.kind === 'audio' ? 'audio' : 'video';
    let track = trackId ? s.project.tracks.find((t) => t.id === trackId && t.kind === kind) : null;
    if (!track) {
      // Vídeo → pista principal (la más baja). Audio → la primera pista de audio con hueco en ese punto.
      const pool = s.project.tracks.filter((t) => t.kind === kind && !t.locked);
      const ordered = kind === 'video' ? [...pool].reverse() : pool;
      const dur0 = a.kind === 'image' ? 4 : a.duration;
      track = (at !== undefined ? ordered.find((t) => fits(s.project, t.id, at, dur0)) : undefined) ?? ordered[0] ?? trackFor(s.project, kind);
    }
    if (!track) return null;
    const dur = a.kind === 'image' ? 4 : a.duration;
    const id = uid('c_');
    s.mutate((p) => {
      // Como VN: el primer clip visual define el formato del proyecto (vertical → 9:16, etc.)
      if (!p.clips.length && a.kind !== 'audio' && a.width && a.height) {
        const r = a.width / a.height;
        const [w, h] = Object.values(ASPECTS).reduce((best, cur) => (Math.abs(Math.log(cur[0] / cur[1] / r)) < Math.abs(Math.log(best[0] / best[1] / r)) ? cur : best));
        p.width = w; p.height = h;
      }
      const tid = track!.id;
      const from = at ?? (s.project.clips.some((c) => c.trackId === tid) ? projectDuration({ ...p, clips: p.clips.filter((c) => c.trackId === tid) }) : 0);
      const start = fits(p, tid, from, dur) ? from : firstGap(p, tid, from, dur);
      const c = baseClip(tid, start, dur);
      c.id = id;
      c.assetId = assetId;
      c.label = a.name;
      p.clips.push(c);
    });
    set({ selection: [id] });
    return id;
  },

  addTextClip(at) {
    const s = get();
    let track = trackFor(s.project, 'text');
    const id = uid('c_');
    s.mutate((p) => {
      if (!track) {
        track = { id: uid('t_'), kind: 'text', name: 'Texto', muted: false, hidden: false, locked: false };
        p.tracks.unshift(track);
      }
      const from = at ?? s.playhead;
      const start = firstGap(p, track.id, from, 3);
      const c = baseClip(track.id, start, 3);
      c.id = id;
      c.kind = 'text';
      c.text = defaultText();
      c.label = 'Texto';
      c.tIn = { type: 'none', duration: 0.4 };
      p.clips.push(c);
    });
    set({ selection: [id] });
    return id;
  },

  updateClip(id, patch, history = true) {
    get().mutate((p) => {
      const c = p.clips.find((x) => x.id === id);
      if (c) patch(c);
    }, history);
  },

  splitAtPlayhead() {
    const s = get();
    const t = s.playhead;
    const targets = s.project.clips.filter((c) => t > c.start + 0.02 && t < c.start + c.duration - 0.02 && (s.selection.length === 0 || s.selection.includes(c.id)));
    if (!targets.length) return;
    const newIds: string[] = [];
    s.mutate((p) => {
      for (const src of targets) {
        const c = p.clips.find((x) => x.id === src.id)!;
        const cut = t - c.start;
        const right = clone(c);
        right.id = uid('c_');
        right.start = t;
        right.in = c.in + cut * c.speed;
        right.duration = c.duration - cut;
        right.tIn = { ...right.tIn, type: 'none' };
        right.fadeIn = 0;
        for (const k of Object.keys(right.kf) as AnimProp[]) {
          const list = c.kf[k]!;
          const vAtCut = valueAt(c, k, cut);
          right.kf[k] = upsertKeyframe(list.filter((x) => x.t > cut).map((x) => ({ ...x, t: x.t - cut })), 0, vAtCut);
          c.kf[k] = upsertKeyframe(list.filter((x) => x.t < cut), cut, vAtCut);
        }
        c.duration = cut;
        c.tOut = { ...c.tOut, type: 'none' };
        c.fadeOut = 0;
        p.clips.push(right);
        newIds.push(right.id);
      }
    });
    set({ selection: newIds });
  },

  deleteSelected(ripple = false) {
    const s = get();
    if (!s.selection.length) return;
    s.mutate((p) => {
      const removed = p.clips.filter((c) => s.selection.includes(c.id));
      p.clips = p.clips.filter((c) => !s.selection.includes(c.id));
      if (ripple) {
        for (const r of removed) {
          for (const c of p.clips) if (c.trackId === r.trackId && c.start >= r.start + r.duration - 1e-6) c.start -= r.duration;
        }
      }
    });
    set({ selection: [] });
  },

  duplicateSelected() {
    const s = get();
    const ids: string[] = [];
    s.mutate((p) => {
      for (const id of s.selection) {
        const c = p.clips.find((x) => x.id === id);
        if (!c) continue;
        const d = clone(c);
        d.id = uid('c_');
        d.start = firstGap(p, c.trackId, c.start + c.duration, c.duration);
        p.clips.push(d);
        ids.push(d.id);
      }
    });
    set({ selection: ids });
  },

  toggleKeyframe(id, prop) {
    const s = get();
    const c = s.project.clips.find((x) => x.id === id);
    if (!c) return;
    const local = Math.min(Math.max(0, s.playhead - c.start), c.duration);
    s.updateClip(id, (cl) => {
      const list = cl.kf[prop];
      if (keyframeAt(list, local)) {
        const rest = list!.filter((k) => Math.abs(k.t - local) > 1 / 60);
        if (rest.length) cl.kf[prop] = rest;
        else {
          delete cl.kf[prop];
          if (prop === 'volume') cl.volume = valueAt(c, prop, local);
          else cl.transform[prop] = valueAt(c, prop, local);
        }
      } else {
        cl.kf[prop] = upsertKeyframe(list, local, valueAt(c, prop, local));
      }
    });
  },

  /** Cambia una propiedad animable: si tiene keyframes, crea/actualiza el del cabezal. */
  setAnimated(id, prop, v) {
    const s = get();
    const c = s.project.clips.find((x) => x.id === id);
    if (!c) return;
    const local = Math.min(Math.max(0, s.playhead - c.start), c.duration);
    s.updateClip(id, (cl) => {
      if (cl.kf[prop]?.length) cl.kf[prop] = upsertKeyframe(cl.kf[prop], local, v, keyframeAt(cl.kf[prop], local)?.ease);
      else if (prop === 'volume') cl.volume = v;
      else cl.transform[prop] = v;
    }, false);
  },

  addTrack(kind) {
    get().mutate((p) => {
      const n = p.tracks.filter((t) => t.kind === kind).length + 1;
      const t: Track = { id: uid('t_'), kind, name: `${kind === 'video' ? 'Vídeo' : kind === 'audio' ? 'Audio' : 'Texto'} ${n}`, muted: false, hidden: false, locked: false };
      if (kind === 'audio') p.tracks.push(t);
      else {
        const firstOfKind = p.tracks.findIndex((x) => x.kind === kind);
        p.tracks.splice(firstOfKind < 0 ? 0 : firstOfKind, 0, t);
      }
    });
  },
  patchTrack(id, patch) { get().mutate((p) => { const t = p.tracks.find((x) => x.id === id); if (t) Object.assign(t, patch); }); },
  toggleMarker() {
    const t = Math.round(get().playhead * 100) / 100;
    get().mutate((p) => {
      const i = p.markers.findIndex((m) => Math.abs(m - t) < 0.05);
      if (i >= 0) p.markers.splice(i, 1); else p.markers.push(t);
      p.markers.sort((a, b) => a - b);
    });
  },
  select(ids) { set({ selection: ids }); },
  setPlayhead(t) { set({ playhead: Math.max(0, t) }); },
  setPlaying(v) { set({ playing: v }); },
  setZoom(z) { set({ zoom: Math.min(800, Math.max(8, z)) }); },
  set(k, v) {
    if (k === 'accent') localStorage.setItem('neon.accent', String(v));
    set({ [k]: v } as Partial<State>);
  },
  notify(text, tone = 'info') {
    const id = Date.now();
    set({ toast: { id, text, tone } });
    setTimeout(() => { if (get().toast?.id === id) set({ toast: null }); }, 3200);
  },
}));

export const selectedClip = (s: State) => (s.selection.length === 1 ? s.project.clips.find((c) => c.id === s.selection[0]) ?? null : null);
