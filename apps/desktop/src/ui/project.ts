import { migrateProject, newProject } from '@neon/core';
import { loadLut } from '../core/lut';
import { importWritten, rehydrate } from '../core/media';
import { native } from '../core/native';
import { useStore } from '../core/store';
import type { ProjectFile } from '@neon/core';

export async function saveProject(as = false) {
  const s = useStore.getState();
  if (!native) return s.notify('Guardar requiere la app de escritorio', 'error');
  let path = s.projectPath;
  if (!path || as) {
    const dir = await native.fs.userDir('Proyectos');
    path = await native.dialog.save({ title: 'Guardar proyecto', defaultPath: `${dir}/${s.project.name}.neon`, filters: [{ name: 'Proyecto NEON', extensions: ['neon'] }] });
    if (!path) return;
  }
  const unsaved = Object.values(s.assets).filter((a) => !a.path);
  const file: ProjectFile = {
    ...s.project,
    name: path.split(/[\\/]/).pop()!.replace(/\.neon$/, ''),
    assets: Object.values(s.assets).filter((a) => a.path).map(({ url: _u, thumbs: _t, ...rest }) => rest),
  };
  await native.fs.writeText(path, JSON.stringify(file, null, 1));
  useStore.setState({ project: { ...s.project, name: file.name } });
  s.setProjectPath(path);
  native.mcp.setProjectDir(path.replace(/[\\/][^\\/]*$/, ''));
  s.notify(unsaved.length ? `Guardado · ${unsaved.length} medio(s) sin archivo en disco no se incluyen` : `Guardado · ${file.name}`);
}

export async function openProject() {
  if (!native) return;
  const r = await native.dialog.openProject();
  if (!r) return;
  try {
    const f = JSON.parse(r.json) as ProjectFile;
    if (f.format !== 'neon-project') throw new Error('No es un proyecto NEON');
    const { assets, ...project } = f;
    const map = await rehydrate(assets);
    const p = migrateProject(project);
    for (const l of p.luts) if (l.path) await loadLut(l.path, l.id).catch(() => useStore.getState().notify(`LUT no encontrado: ${l.name}`, 'error'));
    useStore.getState().loadProject(p, map, r.path);
    native.mcp.setProjectDir(r.path.replace(/[\\/][^\\/]*$/, ''));
  } catch (e) {
    useStore.getState().notify(`No se pudo abrir: ${(e as Error).message}`, 'error');
  }
}

export function newDocument() {
  const s = useStore.getState();
  if (s.dirty && !confirm('Hay cambios sin guardar. ¿Crear un proyecto nuevo?')) return;
  s.loadProject(newProject(), {}, null);
}

/** Graba voz en off desde el micrófono y la coloca en el cabezal. */
export class VoiceOver {
  private rec: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private at = 0;
  get active() { return !!this.rec; }
  async start() {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: true, autoGainControl: false } });
    this.at = useStore.getState().playhead;
    this.chunks = [];
    this.rec = new MediaRecorder(stream, { mimeType: 'audio/webm;codecs=opus', audioBitsPerSecond: 192000 });
    this.rec.ondataavailable = (e) => e.data.size && this.chunks.push(e.data);
    this.rec.start(250);
  }
  async stop() {
    const rec = this.rec;
    if (!rec) return;
    this.rec = null;
    await new Promise<void>((res) => { rec.onstop = () => res(); rec.stop(); });
    rec.stream.getTracks().forEach((t) => t.stop());
    const blob = new Blob(this.chunks, { type: 'audio/webm' });
    if (!native) return;
    const dir = await native.fs.userDir('Voz');
    const path = `${dir}/voz-${new Date().toISOString().replace(/[:.]/g, '-')}.webm`;
    const id = await native.sink.open(path);
    await native.sink.write(id, 0, new Uint8Array(await blob.arrayBuffer()));
    await native.sink.close(id);
    const [a] = await importWritten(path);
    const s = useStore.getState();
    const voice = [...s.project.tracks].reverse().find((t) => t.kind === 'audio');
    if (a) s.addClipFromAsset(a.id, this.at, voice?.id);
  }
}
export const voiceOver = new VoiceOver();
