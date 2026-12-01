import { create } from 'zustand';
import {
  DocumentEngine, NeonError, newProject, snapshot, uid,
  type AnimProp, type ArgsOf, type Asset, type Clip, type CommandName, type Ease, type EffectType, type Origin, type Project,
  type ResultOf, type ShapeType, type Track, type TrackKind,
} from '@neon/core';

export { compactMain, firstGap, fits, EFFECT_NAMES } from '@neon/core';

type Mutator = (p: Project) => void;
export type Panel = 'media' | 'text' | 'elements' | 'effects' | 'audio' | 'filters' | 'transitions';
export type Mode = 'cut' | 'live';
export type Accent = 'cyan' | 'magenta' | 'acid';

interface State {
  /** Espejo del documento del motor (solo lectura para la UI) */
  project: Project;
  rev: number;
  canUndo: boolean;
  canRedo: boolean;
  assets: Record<string, Asset>;
  projectPath: string | null;
  dirty: boolean;
  selection: string[];
  playhead: number;
  playing: boolean;
  zoom: number; // px por segundo
  snap: boolean;
  /** Pista principal magnética (sin huecos), como en VN */
  magnet: boolean;
  clipboard: Clip[];
  attrClipboard: Clip | null;
  mode: Mode;
  panel: Panel;
  accent: Accent;
  toast: { id: number; text: string; tone: 'info' | 'error' } | null;
  /** Sesión de trabajo de un agente: punto de restauración + bloqueo del deshacer del usuario */
  agentSession: AgentSession | null;
  /** Registro de llamadas MCP (más reciente al final) */
  activity: ActivityEntry[];
  mcpClients: { id: string; client: string; since: number }[];
}

export interface AgentSession { client: string; sessionId?: string; reason: string; mark: number; startRev: number; startedAt: number; ended: boolean; changes: number }
export interface ActivityEntry { at: number; client: string; tool: string; ok: boolean; detail: string }

interface Actions {
  /** Ejecuta un comando del núcleo; devuelve null si se rechaza (y lo notifica). */
  run<N extends CommandName>(name: N, args: ArgsOf<N>, opts?: { mode?: 'commit' | 'tx'; origin?: Origin }): ResultOf<N> | null;
  /** Edición ad hoc de la UI: history=true → un paso; false → se suma al gesto en curso. */
  mutate(fn: Mutator, history?: boolean, label?: string, origin?: Origin): void;
  /** Empieza un gesto (arrastrar, deslizar): todo lo que siga hasta soltar es un solo paso de deshacer. */
  checkpoint(label?: unknown): void;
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
  patchTrack(id: string, patch: Partial<Pick<Track, 'name' | 'muted' | 'hidden' | 'locked'>>): void;
  toggleMarker(): void;
  addShape(shape: ShapeType): string;
  addEffect(type: EffectType): string;
  addSticker(emoji: string): string;
  setKeyframeEase(id: string, prop: AnimProp, ease: Ease): void;
  copySelected(): void;
  paste(): void;
  copyAttributes(): void;
  pasteAttributes(): void;
  extractAudio(id: string): void;
  compact(): void;
  select(ids: string[]): void;
  setPlayhead(t: number): void;
  setPlaying(v: boolean): void;
  setZoom(z: number): void;
  set<K extends keyof State>(k: K, v: State[K]): void;
  notify(text: string, tone?: 'info' | 'error'): void;
}

/** Motor único del documento: la UI y (en M2) los agentes MCP escriben solo a través de él. */
export const engine = new DocumentEngine(newProject(), () => {
  const s = useStore.getState();
  return { assets: s.assets, magnet: s.magnet, newId: uid };
});

// Cierre diferido de gestos: tras soltar el ratón o la tecla, cuando todos los manejadores ya han actuado.
let closeTimer: ReturnType<typeof setTimeout> | null = null;
function scheduleClose() {
  if (closeTimer) return;
  closeTimer = setTimeout(() => {
    closeTimer = null;
    const r = engine.end();
    if (r.reverted) useStore.getState().notify(r.reverted.message, 'error');
  }, 0);
}
if (typeof window !== 'undefined') {
  for (const ev of ['pointerup', 'pointercancel', 'focusout'] as const) window.addEventListener(ev, () => { if (engine.inTransaction) scheduleClose(); }, true);
}

function report(e: unknown) {
  const msg = e instanceof NeonError ? e.message : String((e as Error)?.message ?? e);
  useStore.getState().notify(msg, 'error');
  if (!(e instanceof NeonError)) console.error(e);
}

export const useStore = create<State & Actions>((set, get) => ({
  project: engine.doc,
  rev: engine.rev,
  canUndo: false,
  canRedo: false,
  assets: {},
  projectPath: null,
  dirty: false,
  selection: [],
  playhead: 0,
  playing: false,
  zoom: 80,
  snap: true,
  magnet: localStorage.getItem('neon.magnet') !== '0',
  clipboard: [],
  attrClipboard: null,
  mode: 'cut',
  panel: 'media',
  accent: (localStorage.getItem('neon.accent') as Accent) || 'cyan',
  toast: null,
  agentSession: null,
  activity: [],
  mcpClients: [],

  run(name, args, opts = {}) {
    try {
      const implicit = opts.mode === 'tx' && !engine.inTransaction;
      const r = engine.run(name, args, { mode: opts.mode, origin: opts.origin });
      if (implicit) scheduleClose();
      return r.result;
    } catch (e) {
      report(e);
      return null;
    }
  },
  mutate(fn, history = true, label = 'Editar', origin) {
    try {
      const implicit = !history && !engine.inTransaction;
      engine.edit(label, fn, { mode: history ? 'commit' : 'tx', origin });
      if (implicit) scheduleClose();
    } catch (e) {
      report(e);
    }
  },
  // Se usa también como manejador de eventos: solo un string cuenta como etiqueta
  checkpoint(label?: unknown) { engine.begin(typeof label === 'string' ? label : 'Editar'); },
  undo() {
    const a = get().agentSession;
    if (a && !a.ended) { get().notify(`${a.client} está trabajando («${a.reason}»). Revisa o desbloquea la sesión antes de deshacer.`, 'error'); return; }
    try { engine.undo(); } catch (e) { if (!(e instanceof NeonError && e.code === 'NOTHING_TO_UNDO')) report(e); }
  },
  redo() { try { engine.redo(); } catch (e) { if (!(e instanceof NeonError && e.code === 'NOTHING_TO_REDO')) report(e); } },
  loadProject(project, assets, path) {
    set({ assets, projectPath: path, selection: [], playhead: 0, playing: false });
    engine.load(project);
    set({ dirty: false });
  },
  setProjectPath(p) { set({ projectPath: p, dirty: false }); },
  addAsset(a) { set({ assets: { ...get().assets, [a.id]: a } }); },

  addClipFromAsset(assetId, at, trackId) {
    const r = get().run('clip.add', { assetId, at, trackId });
    if (r) set({ selection: [r.clipId] });
    return r?.clipId ?? null;
  },
  addTextClip(at) {
    const r = get().run('text.add', { at: at ?? get().playhead });
    if (r) set({ selection: [r.clipId] });
    return r?.clipId ?? '';
  },
  updateClip(id, patch, history = true) {
    get().mutate((p) => { const c = p.clips.find((x) => x.id === id); if (c) patch(c); }, history, 'Editar clip');
  },
  splitAtPlayhead() {
    const s = get();
    const r = s.run('clip.split', { at: s.playhead, clipIds: s.selection.length ? s.selection : undefined });
    if (r?.clipIds.length) set({ selection: r.clipIds });
  },
  deleteSelected(ripple = false) {
    const s = get();
    if (!s.selection.length) return;
    if (s.run('clip.delete', { ids: s.selection, ripple })) set({ selection: [] });
  },
  duplicateSelected() {
    const s = get();
    if (!s.selection.length) return;
    const r = s.run('clip.duplicate', { ids: s.selection });
    if (r) set({ selection: r.clipIds });
  },
  addShape(shape) { return graphic(get, set, { kind: 'shape', shape, at: get().playhead }); },
  addSticker(emoji) { return graphic(get, set, { kind: 'sticker', emoji, at: get().playhead }); },
  addEffect(effect) { return graphic(get, set, { kind: 'effect', effect, at: get().playhead }); },
  setKeyframeEase(id, prop, ease) {
    const s = get();
    const c = s.project.clips.find((x) => x.id === id);
    if (c) s.run('keyframe.ease', { id, prop, at: s.playhead - c.start, ease });
  },
  copySelected() {
    const st = get();
    set({ clipboard: st.project.clips.filter((c) => st.selection.includes(c.id)).map(snapshot) });
    if (st.selection.length) st.notify(`${st.selection.length} clip(s) copiado(s)`);
  },
  paste() {
    const st = get();
    if (!st.clipboard.length) return;
    const r = st.run('clip.paste', { clips: st.clipboard, at: st.playhead });
    if (r) set({ selection: r.clipIds });
  },
  copyAttributes() {
    const st = get();
    const c = st.project.clips.find((x) => x.id === st.selection[0]);
    if (c) { set({ attrClipboard: snapshot(c) }); st.notify('Efectos copiados'); }
  },
  pasteAttributes() {
    const st = get();
    if (!st.attrClipboard || !st.selection.length) return;
    if (st.run('clip.pasteAttributes', { from: st.attrClipboard, ids: st.selection })) st.notify('Efectos pegados');
  },
  extractAudio(id) {
    if (get().run('clip.extractAudio', { id })) get().notify('Audio separado');
  },
  compact() { get().run('timeline.compact', {}, { mode: 'tx' }); },
  toggleKeyframe(id, prop) {
    const s = get();
    const c = s.project.clips.find((x) => x.id === id);
    if (c) s.run('keyframe.toggle', { id, prop, at: Math.min(Math.max(0, s.playhead - c.start), c.duration) });
  },
  /** Cambia una propiedad animable: si tiene keyframes, crea/actualiza el del cabezal. Forma parte del gesto. */
  setAnimated(id, prop, v) {
    const s = get();
    const c = s.project.clips.find((x) => x.id === id);
    if (c) s.run('keyframe.setValue', { id, prop, at: Math.min(Math.max(0, s.playhead - c.start), c.duration), value: v }, { mode: 'tx' });
  },
  addTrack(kind) { get().run('track.add', { kind }); },
  patchTrack(id, patch) { get().run('track.set', { id, patch }); },
  toggleMarker() { get().run('marker.toggle', { t: get().playhead }); },
  select(ids) { set({ selection: ids }); },
  setPlayhead(t) { set({ playhead: Math.max(0, t) }); },
  setPlaying(v) { set({ playing: v }); },
  setZoom(z) { set({ zoom: Math.min(800, Math.max(8, z)) }); },
  set(k, v) {
    if (k === 'accent') localStorage.setItem('neon.accent', String(v));
    if (k === 'magnet') localStorage.setItem('neon.magnet', v ? '1' : '0');
    set({ [k]: v } as Partial<State>);
  },
  notify(text, tone = 'info') {
    const id = Date.now();
    set({ toast: { id, text, tone } });
    setTimeout(() => { if (get().toast?.id === id) set({ toast: null }); }, 3200);
  },
}));

// El store refleja el documento del motor en cada cambio
engine.subscribe((doc, rev) => {
  const s = useStore.getState();
  const ids = new Set(doc.clips.map((c) => c.id));
  useStore.setState({
    project: doc, rev, canUndo: engine.canUndo, canRedo: engine.canRedo, dirty: true,
    selection: s.selection.every((id) => ids.has(id)) ? s.selection : s.selection.filter((id) => ids.has(id)),
  });
});

export const selectedClip = (s: State) => (s.selection.length === 1 ? s.project.clips.find((c) => c.id === s.selection[0]) ?? null : null);

type Get = () => State & Actions;
type Set = (p: Partial<State>) => void;
function graphic(get: Get, set: Set, args: ArgsOf<'graphic.add'>) {
  const r = get().run('graphic.add', args);
  if (r) set({ selection: [r.clipId] });
  return r?.clipId ?? '';
}
