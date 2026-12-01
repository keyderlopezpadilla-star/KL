import { describe, expect, it } from 'vitest';
import {
  DocumentEngine, NeonError, ProjectSchema, mainTrackId, migrateProject, newProject, sourceSpan, sourceTime, validateProject,
  type AssetMeta, type CommandContext, type Project,
} from '../src';

const ASSETS: Record<string, AssetMeta> = {
  v1: { id: 'v1', kind: 'video', duration: 6, width: 1920, height: 1080, hasAudio: true, name: 'a.mp4' },
  v2: { id: 'v2', kind: 'video', duration: 4, width: 1280, height: 720, hasAudio: false, name: 'b.mp4' },
  vert: { id: 'vert', kind: 'video', duration: 5, width: 1080, height: 1920, hasAudio: true, name: 'v.mp4' },
  mus: { id: 'mus', kind: 'audio', duration: 8, width: 0, height: 0, hasAudio: true, name: 'm.mp3' },
  img: { id: 'img', kind: 'image', duration: 4, width: 800, height: 600, hasAudio: false, name: 'i.png' },
};

function setup(magnet = true) {
  let n = 0;
  const ctx: CommandContext = { assets: ASSETS, magnet, newId: (p) => `${p}${++n}` };
  const e = new DocumentEngine(newProject('test'), () => ctx);
  return { e, ctx };
}
const snap = (p: Project) => JSON.parse(JSON.stringify(p));
const err = (fn: () => unknown): NeonError => { try { fn(); } catch (x) { return x as NeonError; } throw new Error('no lanzó'); };

describe('comandos e historial', () => {
  it('añadir → deshacer → rehacer es exacto', () => {
    const { e } = setup();
    const s0 = snap(e.doc);
    const { result } = e.run('clip.add', { assetId: 'v1' });
    const s1 = snap(e.doc);
    expect(e.doc.clips).toHaveLength(1);
    expect(e.doc.clips[0].trackId).toBe(mainTrackId(e.doc));
    e.undo();
    expect(snap(e.doc)).toEqual(s0);
    e.redo();
    expect(snap(e.doc)).toEqual(s1);
    expect(result.clipId).toBe(e.doc.clips[0].id);
  });

  it('el primer clip vertical pone el proyecto en 9:16', () => {
    const { e } = setup();
    e.run('clip.add', { assetId: 'vert' });
    expect([e.doc.width, e.doc.height]).toEqual([1080, 1920]);
  });

  it('la pista magnética encadena clips sin huecos y los cierra al borrar', () => {
    const { e } = setup();
    const a = e.run('clip.add', { assetId: 'v1' }).result.clipId;
    e.run('clip.add', { assetId: 'v2' });
    e.run('clip.add', { assetId: 'img' });
    const main = e.doc.clips.filter((c) => c.trackId === mainTrackId(e.doc)).sort((x, y) => x.start - y.start).map((c) => [c.start, c.duration]);
    expect(main).toEqual([[0, 6], [6, 4], [10, 4]]);
    e.run('clip.delete', { ids: [a] });
    expect(e.doc.clips.map((c) => c.start).sort((x, y) => x - y)).toEqual([0, 4]);
  });

  it('dividir conserva la continuidad del material, también con curva de velocidad', () => {
    const { e } = setup();
    const id = e.run('clip.add', { assetId: 'v1' }).result.clipId;
    e.run('clip.set', { id, patch: { curve: { preset: 'hero', points: [1, 1, 0.25, 0.2, 0.25, 1, 1] } } });
    const c0 = e.doc.clips[0];
    // Ajusta la duración para consumir los 6 s con la curva
    e.run('clip.set', { id, patch: { duration: 6 / sourceSpan({ ...c0, duration: 1 }) } });
    const before = structuredClone(e.doc.clips[0]);
    const at = before.duration * 0.4;
    const { result } = e.run('clip.split', { at });
    const [l, r] = [e.doc.clips.find((c) => c.id === id)!, e.doc.clips.find((c) => c.id === result.clipIds[0])!];
    expect(r.in).toBeCloseTo(sourceTime(before, at), 6);
    expect(l.in + sourceSpan(l)).toBeCloseTo(r.in, 1);
    expect(r.in + sourceSpan(r)).toBeCloseTo(before.in + sourceSpan(before), 1);
  });

  it('rechaza un cambio que solapa clips y deja el proyecto intacto', () => {
    const { e } = setup(false);
    e.run('clip.add', { assetId: 'v1' });
    const b = e.run('clip.add', { assetId: 'v2' }).result.clipId;
    const rev = e.rev;
    const s = snap(e.doc);
    const x = err(() => e.run('clip.move', { items: [{ id: b, start: 2 }] }));
    expect(x.code).toBe('INVARIANT');
    expect(snap(e.doc)).toEqual(s);
    expect(e.rev).toBe(rev);
  });

  it('rechaza consumir más material del que existe', () => {
    const { e } = setup(false);
    const id = e.run('clip.add', { assetId: 'v2' }).result.clipId;
    expect(err(() => e.run('clip.set', { id, patch: { duration: 10 } })).code).toBe('INVARIANT');
  });

  it('valida argumentos con zod (campos desconocidos, tiempos negativos)', () => {
    const { e } = setup();
    const id = e.run('clip.add', { assetId: 'v1' }).result.clipId;
    expect(err(() => e.run('clip.set', { id, patch: { evil: 1 } as never })).code).toBe('BAD_ARGS');
    expect(err(() => e.run('clip.split', { at: -1 })).code).toBe('BAD_ARGS');
    expect(err(() => e.run('clip.set', { id: 'nope', patch: { volume: 1 } })).code).toBe('NOT_FOUND');
    expect(err(() => e.run('nope' as never, {} as never)).code).toBe('UNKNOWN_COMMAND');
  });

  it('detecta conflictos de revisión (edición concurrente)', () => {
    const { e } = setup();
    const rev = e.rev;
    e.run('clip.add', { assetId: 'v1' });
    const x = err(() => e.run('clip.add', { assetId: 'v2' }, { expectedRev: rev }));
    expect(x.code).toBe('REVISION_CONFLICT');
    expect((x.details as { currentRev: number }).currentRev).toBe(e.rev);
  });

  it('dry_run valida sin cambiar nada', () => {
    const { e } = setup();
    const r = e.run('clip.add', { assetId: 'v1' }, { dryRun: true });
    expect(r.applied).toBe(false);
    expect(e.doc.clips).toHaveLength(0);
  });

  it('registra el origen de cada cambio', () => {
    const { e } = setup();
    e.run('clip.add', { assetId: 'v1' });
    e.run('text.add', { at: 1, content: 'Hola' }, { origin: { kind: 'agent', client: 'claude-code' } });
    expect(e.history().map((h) => h.origin.kind)).toEqual(['user', 'agent']);
  });
});

describe('transacciones', () => {
  it('un gesto con muchos cambios es un solo paso de deshacer', () => {
    const { e } = setup();
    const id = e.run('clip.add', { assetId: 'img' }).result.clipId;
    const s = snap(e.doc);
    e.begin('Arrastrar');
    for (let i = 1; i <= 20; i++) e.edit('x', (d) => { d.clips[0].transform.x = i * 10; }, { mode: 'tx' });
    e.end();
    expect(e.doc.clips.find((c) => c.id === id)!.transform.x).toBe(200);
    e.undo();
    expect(snap(e.doc)).toEqual(s);
  });

  it('una transacción que acaba en estado inválido se revierte entera', () => {
    const { e } = setup(false);
    e.run('clip.add', { assetId: 'v1' });
    const b = e.run('clip.add', { assetId: 'v2' }).result.clipId;
    const s = snap(e.doc);
    e.begin('Mover');
    e.edit('m', (d) => { d.clips.find((c) => c.id === b)!.start = 3; }, { mode: 'tx' });
    const r = e.end();
    expect(r.committed).toBe(false);
    expect(r.reverted?.code).toBe('INVARIANT');
    expect(snap(e.doc)).toEqual(s);
  });

  it('solapes transitorios durante el gesto se permiten si el final es válido', () => {
    const { e } = setup(false);
    e.run('clip.add', { assetId: 'v1' });
    const b = e.run('clip.add', { assetId: 'v2' }).result.clipId;
    e.begin('Mover');
    e.edit('m', (d) => { d.clips.find((c) => c.id === b)!.start = 3; }, { mode: 'tx' });
    e.edit('m', (d) => { d.clips.find((c) => c.id === b)!.start = 7; }, { mode: 'tx' });
    expect(e.end().committed).toBe(true);
  });
});

describe('herramientas de clip', () => {
  it('separar audio silencia el vídeo y crea un clip en una pista de audio', () => {
    const { e } = setup();
    const id = e.run('clip.add', { assetId: 'v1' }).result.clipId;
    const { result } = e.run('clip.extractAudio', { id });
    const v = e.doc.clips.find((c) => c.id === id)!;
    const a = e.doc.clips.find((c) => c.id === result.clipId)!;
    expect(v.muted).toBe(true);
    expect(e.doc.tracks.find((t) => t.id === a.trackId)!.kind).toBe('audio');
    expect([a.start, a.duration, a.in]).toEqual([v.start, v.duration, v.in]);
  });

  it('keyframes: crear, animar, cambiar curva y quitar', () => {
    const { e } = setup();
    const id = e.run('clip.add', { assetId: 'img' }).result.clipId;
    e.run('keyframe.toggle', { id, prop: 'scale', at: 0 });
    e.run('keyframe.setValue', { id, prop: 'scale', at: 2, value: 2 });
    e.run('keyframe.ease', { id, prop: 'scale', at: 0, ease: 'linear' });
    const kf = e.doc.clips[0].kf.scale!;
    expect(kf.map((k) => [k.t, k.v])).toEqual([[0, 1], [2, 2]]);
    expect(kf[0].ease).toBe('linear');
    e.run('keyframe.toggle', { id, prop: 'scale', at: 2 });
    e.run('keyframe.toggle', { id, prop: 'scale', at: 0 });
    expect(e.doc.clips[0].kf.scale).toBeUndefined();
  });

  it('pegar efectos copia el aspecto, no la posición', () => {
    const { e } = setup();
    const a = e.run('clip.add', { assetId: 'v1' }).result.clipId;
    const b = e.run('clip.add', { assetId: 'v2' }).result.clipId;
    e.run('clip.set', { id: a, patch: { filter: 'neon', adjust: { contrast: 0.4 }, transform: { x: 300 } } });
    e.run('clip.pasteAttributes', { from: e.doc.clips.find((c) => c.id === a)!, ids: [b] });
    const cb = e.doc.clips.find((c) => c.id === b)!;
    expect([cb.filter, cb.adjust.contrast, cb.transform.x]).toEqual(['neon', 0.4, 0]);
  });
});

describe('formato y esquema', () => {
  it('un proyecto nuevo cumple el esquema y las invariantes', () => {
    const { e } = setup();
    e.run('clip.add', { assetId: 'v1' });
    e.run('graphic.add', { kind: 'effect', effect: 'vhs', at: 0 });
    e.run('graphic.add', { kind: 'shape', shape: 'star', at: 0 });
    e.run('text.add', { at: 0 });
    expect(ProjectSchema.safeParse(e.doc).success).toBe(true);
    expect(validateProject(e.doc, ASSETS)).toEqual([]);
  });

  it('migra un proyecto v1 sin campos nuevos', () => {
    const v1 = {
      format: 'neon-project', version: 1, name: 'viejo', width: 1920, height: 1080, fps: 30, background: '#000000',
      tracks: [{ id: 't1', kind: 'video', name: 'Principal', muted: false, hidden: false, locked: false }],
      clips: [{ id: 'c1', trackId: 't1', kind: 'media', assetId: 'v1', start: 0, in: 0, duration: 2, speed: 1,
        transform: { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1, flipX: false }, blend: 'normal', volume: 1, fadeIn: 0, fadeOut: 0,
        adjust: { brightness: 0, contrast: 0, saturation: 0, temperature: 0, tint: 0, hue: 0, vignette: 0, fade: 0, sharpen: 0 },
        filter: 'none', filterAmount: 1, chroma: { enabled: false, color: [0, 1, 0], similarity: 0.3, smoothness: 0.1, spill: 0.5 },
        tIn: { type: 'none', duration: 0.5 }, tOut: { type: 'none', duration: 0.5 }, kf: {} }],
      markers: [],
    } as unknown as Project;
    const p = migrateProject(v1);
    const r = ProjectSchema.safeParse(p);
    expect(r.success).toBe(true);
    expect(p.version).toBe(2);
    expect(p.clips[0].transform.flipY).toBe(false);
  });

  it('fuzz: cualquier secuencia de comandos se deshace hasta el estado inicial', () => {
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const { e } = setup();
    const s0 = snap(e.doc);
    let applied = 0;
    for (let i = 0; i < 300; i++) {
      const ids = e.doc.clips.map((c) => c.id);
      const pick = () => ids[Math.floor(rnd() * ids.length)];
      const ops: (() => void)[] = [
        () => e.run('clip.add', { assetId: ['v1', 'v2', 'img', 'mus'][Math.floor(rnd() * 4)] }),
        () => e.run('text.add', { at: rnd() * 10 }),
        () => e.run('clip.split', { at: rnd() * 15 }),
        () => ids.length && e.run('clip.delete', { ids: [pick()], ripple: rnd() > 0.5 }),
        () => ids.length && e.run('clip.duplicate', { ids: [pick()] }),
        () => ids.length && e.run('clip.set', { id: pick(), patch: { transform: { x: rnd() * 500 }, adjust: { saturation: rnd() - 0.5 } } }),
        () => ids.length && e.run('keyframe.toggle', { id: pick(), prop: 'opacity', at: rnd() * 2 }),
        () => e.run('marker.toggle', { t: rnd() * 20 }),
        () => e.run('graphic.add', { kind: 'effect', effect: 'glitch', at: rnd() * 10 }),
      ];
      try { ops[Math.floor(rnd() * ops.length)](); applied++; } catch (x) { if (!(x instanceof NeonError)) throw x; }
      expect(validateProject(e.doc, ASSETS)).toEqual([]);
    }
    expect(applied).toBeGreaterThan(150);
    while (e.canUndo) e.undo();
    expect(snap(e.doc)).toEqual(s0);
  });
});

describe('lotes y sesiones', () => {
  it('abort deshace una transacción a medias sin dejar rastro', () => {
    const { e } = setup();
    e.run('clip.add', { assetId: 'v1' });
    const s = snap(e.doc), h = e.historySize;
    e.begin('Lote');
    e.run('text.add', { at: 0 }, { mode: 'tx' });
    e.run('marker.toggle', { t: 1 }, { mode: 'tx' });
    e.abort();
    expect(snap(e.doc)).toEqual(s);
    expect(e.historySize).toBe(h);
  });

  it('undoTo revierte todo lo hecho desde una marca', () => {
    const { e } = setup();
    e.run('clip.add', { assetId: 'v1' });
    const s = snap(e.doc), mark = e.historySize;
    for (let i = 0; i < 5; i++) e.run('text.add', { at: i }, { origin: { kind: 'agent', client: 'test' } });
    expect(e.undoTo(mark)).toBe(5);
    expect(snap(e.doc)).toEqual(s);
  });
});
