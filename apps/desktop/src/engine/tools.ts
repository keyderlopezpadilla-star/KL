import {
  ALL_FORMATS, AudioBufferSink, AudioBufferSource, BufferTarget, CanvasSink, CanvasSource, Input, Mp4OutputFormat, Output,
  QUALITY_HIGH, StreamTarget, getFirstEncodableAudioCodec, getFirstEncodableVideoCodec,
} from 'mediabunny';
import { registerAacEncoder } from '@mediabunny/aac-encoder';
import { snapshot, sourceSpan, sourceTime, valueAt } from '@neon/core';
import { uid } from '@neon/core';
import { loadLut } from '../core/lut';
import { blobFor, importWritten, sourceFor } from '../core/media';
import { diskWritable, native } from '../core/native';
import { useStore } from '../core/store';
import type { Asset, Clip, Origin } from '@neon/core';

/** Herramientas de clip que procesan medios: invertir, congelar, ritmo, LUT. */

let aac = false;
const stamp = () => new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');

async function writeBlob(path: string, blob: Blob) {
  const id = await native!.sink.open(path);
  await native!.sink.write(id, 0, new Uint8Array(await blob.arrayBuffer()));
  await native!.sink.close(id);
}

const reversedCache = new Map<string, string>(); // assetId → assetId invertido

/** Genera una copia invertida (vídeo y audio) del medio. Procesa por bloques para acotar memoria. */
async function reverseAsset(a: Asset, onProgress: (p: number) => void): Promise<Asset> {
  if (!aac) { registerAacEncoder(); aac = true; }
  const input = new Input({ formats: ALL_FORMATS, source: sourceFor({ url: a.url, file: blobFor(a.id) }) });
  const vt = await input.getPrimaryVideoTrack();
  if (!vt || !(await vt.canDecode())) throw new Error('No se puede decodificar el vídeo');
  const at = a.hasAudio ? await input.getPrimaryAudioTrack() : null;
  const dur = await input.computeDuration();
  const W = vt.displayWidth - (vt.displayWidth % 2), H = vt.displayHeight - (vt.displayHeight % 2);
  const codec = await getFirstEncodableVideoCodec(['avc', 'hevc', 'vp9', 'av1'], { width: W, height: H, quality: QUALITY_HIGH });
  if (!codec) throw new Error('Sin codificador de vídeo');

  let path: string | null = null;
  let disk: Awaited<ReturnType<typeof diskWritable>> | null = null;
  const buffer = new BufferTarget();
  if (native) {
    const dir = await native.fs.userDir('Procesado');
    path = `${dir}/${a.name.replace(/\.[^.]+$/, '')}-invertido-${stamp()}.mp4`;
    disk = await diskWritable(path);
  }
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: disk ? false : 'in-memory' }), target: disk ? new StreamTarget(disk.stream, { chunked: true }) : buffer });
  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d')!;
  const vsrc = new CanvasSource(canvas, { codec, quality: QUALITY_HIGH, keyFrameInterval: 1 });
  output.addVideoTrack(vsrc);
  const acodec = at ? await getFirstEncodableAudioCodec(['aac', 'opus'], { numberOfChannels: 2, sampleRate: 48000 }) : null;
  const asrc = at && acodec ? new AudioBufferSource({ codec: acodec, quality: QUALITY_HIGH }) : null;
  if (asrc) output.addAudioTrack(asrc);
  await output.start();

  try {
    if (asrc && at) {
      let buf: AudioBuffer | null = null;
      for await (const w of new AudioBufferSink(at).buffers()) {
        if (!buf) buf = new AudioBuffer({ numberOfChannels: 2, length: Math.ceil(dur * w.buffer.sampleRate) + 1, sampleRate: w.buffer.sampleRate });
        const off = Math.round(w.timestamp * buf.sampleRate);
        for (let ch = 0; ch < 2; ch++) {
          const src = w.buffer.getChannelData(Math.min(ch, w.buffer.numberOfChannels - 1));
          const n = Math.min(src.length, buf.length - off);
          if (n > 0 && off >= 0) buf.getChannelData(ch).set(src.subarray(0, n), off);
        }
      }
      if (buf) { for (let ch = 0; ch < 2; ch++) buf.getChannelData(ch).reverse(); await asrc.add(buf); }
    }
    const sink = new CanvasSink(vt, { width: W, height: H, fit: 'fill', poolSize: 0 });
    const chunk = 0.35;
    let tOut = 0;
    for (let end = dur; end > 1e-4; end -= chunk) {
      const start = Math.max(0, end - chunk);
      const frames: { c: HTMLCanvasElement | OffscreenCanvas; d: number }[] = [];
      for await (const w of sink.canvases(start, end)) frames.push({ c: w.canvas, d: w.duration });
      for (let i = frames.length - 1; i >= 0; i--) {
        ctx.drawImage(frames[i].c as CanvasImageSource, 0, 0, W, H);
        const d = frames[i].d || 1 / 30;
        await vsrc.add(tOut, d);
        tOut += d;
      }
      onProgress(1 - start / dur);
    }
    await output.finalize();
  } catch (e) {
    await output.cancel().catch(() => {});
    throw e;
  } finally {
    await disk?.done();
    input.dispose();
  }
  if (path) {
    const [r] = await importWritten(path);
    return r;
  }
  const { importFiles } = await import('../core/media');
  const [r] = await importFiles([new File([buffer.buffer!], `${a.name}-invertido.mp4`, { type: 'video/mp4' })]);
  return r;
}

export async function toggleReverse(clipId: string, onProgress: (p: number) => void = () => {}, origin?: Origin) {
  const st = useStore.getState();
  const c = st.project.clips.find((x) => x.id === clipId);
  if (!c || !c.assetId) return;
  if (c.reversedFrom) {
    const back = c.reversedFrom;
    st.mutate((p) => {
      const cl = p.clips.find((x) => x.id === clipId)!;
      cl.assetId = back.assetId; cl.in = back.in; cl.reversedFrom = null;
      if (cl.curve) cl.curve = { ...cl.curve, points: [...cl.curve.points].reverse() };
    }, true, 'Quitar inversión', origin);
    return;
  }
  const a = st.assets[c.assetId];
  if (!a || a.kind !== 'video') return st.notify('Solo se pueden invertir vídeos', 'error');
  let rid = reversedCache.get(a.id);
  let r = rid ? useStore.getState().assets[rid] : undefined;
  if (!r) { r = await reverseAsset(a, onProgress); reversedCache.set(a.id, r.id); rid = r.id; }
  const span = sourceSpan(c);
  const rIn = Math.max(0, r.duration - (c.in + span));
  useStore.getState().mutate((p) => {
    const cl = p.clips.find((x) => x.id === clipId)!;
    cl.reversedFrom = { assetId: a.id, in: cl.in };
    cl.assetId = r!.id;
    cl.in = rIn;
    if (cl.curve) cl.curve = { ...cl.curve, points: [...cl.curve.points].reverse() };
  }, true, 'Invertir', origin);
  useStore.getState().notify('Clip invertido');
}

/** Congela el fotograma del cabezal: divide el clip e inserta 2 s de imagen fija con su mismo aspecto. */
export async function freezeFrame(clipId: string, hold = 2, origin?: Origin) {
  const st = useStore.getState();
  const c = st.project.clips.find((x) => x.id === clipId);
  const a = c?.assetId ? st.assets[c.assetId] : undefined;
  if (!c || !a || a.kind !== 'video') return st.notify('Selecciona un clip de vídeo', 'error');
  const t = Math.min(Math.max(st.playhead, c.start), c.start + c.duration - 1 / 60);
  const input = new Input({ formats: ALL_FORMATS, source: sourceFor({ url: a.url, file: blobFor(a.id) }) });
  let blob: Blob;
  try {
    const vt = await input.getPrimaryVideoTrack();
    if (!vt) throw new Error('Sin vídeo');
    const w = await new CanvasSink(vt).getCanvas(Math.max(0, sourceTime(c, t)));
    if (!w) throw new Error('No hay fotograma');
    const cv = w.canvas;
    blob = 'convertToBlob' in cv ? await cv.convertToBlob({ type: 'image/png' }) : await new Promise<Blob>((r) => (cv as HTMLCanvasElement).toBlob((b) => r(b!), 'image/png'));
  } finally {
    input.dispose();
  }
  let img: Asset | undefined;
  if (native) {
    const dir = await native.fs.userDir('Procesado');
    const path = `${dir}/congelado-${stamp()}.png`;
    await writeBlob(path, blob);
    [img] = await importWritten(path);
  } else {
    const { importFiles } = await import('../core/media');
    [img] = await importFiles([new File([blob], 'congelado.png', { type: 'image/png' })]);
  }
  if (!img) return;
  const freezeId = uid('c_');
  const s2 = useStore.getState();
  s2.mutate((p) => {
    const orig = p.clips.find((x) => x.id === clipId)!;
    const local = t - orig.start;
    // Desplaza lo que viene detrás en la misma pista
    for (const o of p.clips) if (o.trackId === orig.trackId && o.id !== orig.id && o.start >= t - 1e-6) o.start += hold;
    const parts: Clip[] = [];
    if (local > 0.02 && local < orig.duration - 0.02) {
      const right: Clip = snapshot(orig);
      right.id = uid('c_');
      right.start = t + hold;
      right.in = sourceTime(orig, t);
      right.duration = orig.duration - local;
      right.tIn = { ...right.tIn, type: 'none' };
      right.xfade = { ...right.xfade, type: 'none' };
      right.kf = {};
      orig.duration = local;
      orig.tOut = { ...orig.tOut, type: 'none' };
      parts.push(right);
    } else if (local <= 0.02) {
      orig.start += hold;
    }
    const fz: Clip = snapshot(orig);
    fz.id = freezeId;
    fz.assetId = img!.id;
    fz.start = t;
    fz.in = 0;
    fz.duration = hold;
    fz.speed = 1;
    fz.curve = null;
    fz.kf = {};
    fz.muted = true;
    fz.reversedFrom = null;
    fz.tIn = { ...fz.tIn, type: 'none' };
    fz.tOut = { ...fz.tOut, type: 'none' };
    fz.xfade = { ...fz.xfade, type: 'none' };
    for (const k of ['x', 'y', 'scale', 'rotation', 'opacity'] as const) fz.transform[k] = valueAt(orig, k, local);
    fz.label = 'Congelado';
    p.clips.push(fz, ...parts);
  }, true, 'Congelar fotograma', origin);
  s2.select([freezeId]);
  s2.notify('Fotograma congelado');
}

/** Detección de ritmo por flujo espectral simplificado sobre la envolvente; añade marcas en la timeline. */
export function detectBeats(clipId: string, sensitivity = 0.5, origin?: Origin) {
  const st = useStore.getState();
  const c = st.project.clips.find((x) => x.id === clipId);
  const a = c?.assetId ? st.assets[c.assetId] : undefined;
  if (!c || !a || !a.peaks.length) return st.notify('El clip no tiene audio analizado', 'error');
  const r = a.peaksRate;
  const e = a.peaks;
  const flux = e.map((v, i) => Math.max(0, v - (e[i - 1] ?? 0)));
  const win = Math.max(2, Math.round(r * 0.6));
  const k = 1.2 + (1 - sensitivity) * 1.6;
  const minGap = Math.max(1, Math.round(r * 0.22));
  const beats: number[] = [];
  let last = -1e9;
  for (let i = 1; i < flux.length - 1; i++) {
    let sum = 0, n = 0;
    for (let j = Math.max(0, i - win); j <= Math.min(flux.length - 1, i + win); j++) { sum += flux[j]; n++; }
    const thr = (sum / n) * k + 0.02;
    if (flux[i] > thr && flux[i] >= flux[i - 1] && flux[i] >= flux[i + 1] && i - last >= minGap) { beats.push(i / r); last = i; }
  }
  const span = sourceSpan(c);
  const toTimeline = (ts: number) => c.start + ((ts - c.in) / span) * c.duration;
  const marks = beats.filter((b) => b >= c.in && b <= c.in + span).map((b) => Math.round(toTimeline(b) * 100) / 100);
  st.mutate((p) => {
    p.markers = [...p.markers.filter((m) => m < c.start || m > c.start + c.duration), ...marks].sort((x, y) => x - y);
  }, true, 'Detectar ritmo', origin);
  st.notify(`${marks.length} golpes detectados`);
}

/** Importa un LUT .cube y lo aplica a los clips seleccionados. */
export async function importLutFile() {
  const st = useStore.getState();
  if (!native) return st.notify('Importar LUT requiere la app de escritorio', 'error');
  const [path] = await native.dialog.open({ title: 'Importar LUT', filters: [{ name: 'LUT 3D', extensions: ['cube'] }] });
  if (!path) return;
  try {
    const l = await loadLut(path);
    useStore.getState().mutate((p) => {
      p.luts.push(l);
      for (const c of p.clips) if (st.selection.includes(c.id)) c.lut = { id: l.id, amount: 1 };
    });
    useStore.getState().notify(`LUT «${l.name}» importado`);
  } catch (e) {
    useStore.getState().notify(`LUT: ${(e as Error).message}`, 'error');
  }
}
