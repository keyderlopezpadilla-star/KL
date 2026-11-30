import {
  ALL_FORMATS, AudioBufferSink, AudioBufferSource, BufferTarget, CanvasSink, CanvasSource, Input, Mp4OutputFormat, Output,
  QUALITY_HIGH, QUALITY_MEDIUM, QUALITY_VERY_HIGH, StreamTarget, getFirstEncodableAudioCodec, getFirstEncodableVideoCodec,
  type WrappedCanvas,
} from 'mediabunny';
import { registerAacEncoder } from '@mediabunny/aac-encoder';
import { gainAt, isActive, rateAt, sourceSpan, sourceTime, xfadeLead } from '../core/anim';
import { projectDuration } from '../core/defaults';
import { blobFor, sourceFor } from '../core/media';
import { diskWritable } from '../core/native';
import type { Asset, Clip, Project } from '../core/types';
import { Compositor } from './compositor';
import { drawScene, type FrameSource } from './scene';

let aacRegistered = false;

export interface ExportOptions {
  width: number;
  height: number;
  fps: number;
  quality: 'medium' | 'high' | 'max';
  path: string | null;
  onProgress: (p: number, info: string) => void;
  signal: AbortSignal;
}

const SR = 48000;

/** Mezcla todo el audio del proyecto offline (sample-accurate) con velocidad, volumen, keyframes y fades. */
async function mixAudio(p: Project, assets: Record<string, Asset>, duration: number, signal: AbortSignal): Promise<AudioBuffer | null> {
  const tracks = new Map(p.tracks.map((t) => [t.id, t]));
  const clips = p.clips.filter((c) => {
    const a = c.assetId ? assets[c.assetId] : undefined;
    const tr = tracks.get(c.trackId);
    return c.kind === 'media' && !c.muted && a && a.kind !== 'image' && a.hasAudio && tr && !tr.muted;
  });
  if (!clips.length) return null;
  const ctx = new OfflineAudioContext(2, Math.max(1, Math.ceil(duration * SR)), SR);
  for (const c of clips) {
    if (signal.aborted) throw new DOMException('Cancelado', 'AbortError');
    const a = assets[c.assetId!];
    const input = new Input({ formats: ALL_FORMATS, source: sourceFor({ url: a.url, file: blobFor(a.id) }) });
    try {
      const at = await input.getPrimaryAudioTrack();
      if (!at || !(await at.canDecode())) continue;
      const span = sourceSpan(c);
      let buf: AudioBuffer | null = null;
      for await (const w of new AudioBufferSink(at).buffers(c.in, c.in + span)) {
        if (!buf) buf = ctx.createBuffer(2, Math.ceil(span * w.buffer.sampleRate) + 1, w.buffer.sampleRate);
        const off = Math.round((w.timestamp - c.in) * buf.sampleRate);
        for (let ch = 0; ch < 2; ch++) {
          const src = w.buffer.getChannelData(Math.min(ch, w.buffer.numberOfChannels - 1));
          const from = Math.max(0, -off);
          const to = Math.min(src.length, buf.length - off);
          if (to > from) buf.getChannelData(ch).set(src.subarray(from, to), off + from);
        }
      }
      if (!buf) continue;
      const node = ctx.createBufferSource();
      node.buffer = buf;
      if (c.curve) {
        // Curva de velocidad: automatización sample-accurate de playbackRate
        const n = Math.max(2, Math.ceil(c.duration * 100));
        const rates = new Float32Array(n);
        for (let i = 0; i < n; i++) rates[i] = rateAt(c, c.start + (i / (n - 1)) * c.duration);
        node.playbackRate.setValueCurveAtTime(rates, c.start, c.duration);
      } else node.playbackRate.value = c.speed;
      const g = ctx.createGain();
      const steps = Math.max(2, Math.ceil(c.duration * 100));
      const curve = new Float32Array(steps);
      for (let i = 0; i < steps; i++) curve[i] = gainAt(c, (i / (steps - 1)) * c.duration);
      g.gain.setValueCurveAtTime(curve, c.start, c.duration);
      node.connect(g).connect(ctx.destination);
      node.start(c.start);
      node.stop(c.start + c.duration);
    } finally {
      input.dispose();
    }
  }
  return ctx.startRendering();
}

/** Flujo de frames de un clip de vídeo: un iterador decodificando exactamente los timestamps que pide el export. */
class ClipFrames {
  private it: AsyncGenerator<WrappedCanvas | null> | null = null;
  private last: FrameSource | null = null;
  private input: Input;
  constructor(private c: Clip, a: Asset, private fps: number, private maxW: number) {
    this.input = new Input({ formats: ALL_FORMATS, source: sourceFor({ url: a.url, file: blobFor(a.id) }) });
  }
  async init() {
    const vt = await this.input.getPrimaryVideoTrack();
    if (!vt || !(await vt.canDecode())) return;
    const w = Math.min(vt.displayWidth, this.maxW);
    const sink = new CanvasSink(vt, { width: w, fit: 'contain', poolSize: 3 });
    const c = this.c, fps = this.fps;
    const first = Math.ceil((c.start - xfadeLead(c)) * fps - 1e-6), last = Math.ceil((c.start + c.duration) * fps - 1e-6);
    function* ts() { for (let f = first; f < last; f++) yield Math.max(0, sourceTime(c, f / fps)); }
    this.it = sink.canvasesAtTimestamps(ts());
  }
  async next(): Promise<FrameSource | null> {
    if (!this.it) return this.last;
    const r = await this.it.next();
    if (!r.done && r.value) {
      const cv = r.value.canvas;
      this.last = { src: cv, w: cv.width, h: cv.height, version: null };
    }
    return this.last;
  }
  dispose() { void this.it?.return(undefined); this.input.dispose(); }
}

export async function exportProject(p: Project, assets: Record<string, Asset>, o: ExportOptions): Promise<Blob | null> {
  const duration = projectDuration(p);
  if (duration <= 0) throw new Error('La línea de tiempo está vacía');
  const W = o.width - (o.width % 2), H = o.height - (o.height % 2);
  const quality = o.quality === 'max' ? QUALITY_VERY_HIGH : o.quality === 'high' ? QUALITY_HIGH : QUALITY_MEDIUM;

  if (!aacRegistered) { registerAacEncoder(); aacRegistered = true; }
  const vcodec = await getFirstEncodableVideoCodec(['avc', 'hevc', 'vp9', 'av1'], { width: W, height: H, quality, frameRate: o.fps });
  if (!vcodec) throw new Error('No hay codificador de vídeo disponible para esta resolución');
  const acodec = await getFirstEncodableAudioCodec(['aac', 'opus'], { numberOfChannels: 2, sampleRate: SR, quality });

  let disk: Awaited<ReturnType<typeof diskWritable>> | null = null;
  const buffer = new BufferTarget();
  if (o.path) disk = await diskWritable(o.path);
  const output = new Output({
    format: new Mp4OutputFormat({ fastStart: disk ? false : 'in-memory' }),
    target: disk ? new StreamTarget(disk.stream, { chunked: true, chunkSize: 8 * 1024 * 1024 }) : buffer,
  });

  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const comp = new Compositor(canvas);
  comp.setSize(W, H);
  const vsrc = new CanvasSource(canvas, { codec: vcodec, quality, keyFrameInterval: 2 });
  output.addVideoTrack(vsrc, { frameRate: o.fps });
  const asrc = acodec ? new AudioBufferSource({ codec: acodec, quality }) : null;
  if (asrc) output.addAudioTrack(asrc);

  const streams = new Map<string, ClipFrames>();
  const images = new Map<string, ImageBitmap>();
  try {
    o.onProgress(0, 'Preparando');
    const hidden = new Set(p.tracks.filter((t) => t.hidden || t.kind === 'audio').map((t) => t.id));
    for (const c of p.clips) {
      if (c.kind !== 'media' || !c.assetId || hidden.has(c.trackId)) continue;
      const a = assets[c.assetId];
      if (!a) continue;
      if (a.kind === 'video') {
        const s = new ClipFrames(c, a, o.fps, Math.max(W, H));
        await s.init();
        streams.set(c.id, s);
      } else if (a.kind === 'image' && !images.has(a.id)) {
        const blob = blobFor(a.id) ?? (await (await fetch(a.url)).blob());
        images.set(a.id, await createImageBitmap(blob));
      }
    }

    await output.start();

    o.onProgress(0.01, 'Mezclando audio');
    const mixed = asrc ? await mixAudio(p, assets, duration, o.signal) : null;
    if (asrc && mixed) await asrc.add(mixed);

    const frames = Math.ceil(duration * o.fps - 1e-6);
    const t0 = performance.now();
    for (let f = 0; f < frames; f++) {
      if (o.signal.aborted) throw new DOMException('Cancelado', 'AbortError');
      const t = f / o.fps;
      const pending = new Map<string, FrameSource | null>();
      for (const [id, s] of streams) {
        const c = p.clips.find((x) => x.id === id)!;
        if (isActive(c, t)) pending.set(id, await s.next());
      }
      drawScene(comp, p, t, (c) => {
        if (pending.has(c.id)) return pending.get(c.id) ?? null;
        const a = c.assetId ? assets[c.assetId] : undefined;
        const img = a ? images.get(a.id) : undefined;
        return img ? { src: img, w: img.width, h: img.height, version: a!.id } : null;
      });
      await vsrc.add(t, 1 / o.fps);
      if (f % 6 === 0) {
        const el = (performance.now() - t0) / 1000;
        const eta = f > 0 ? (el / f) * (frames - f) : 0;
        o.onProgress(0.02 + 0.97 * (f / frames), `${f}/${frames} · ${(f / Math.max(0.001, el)).toFixed(0)} fps · ${Math.ceil(eta)} s`);
      }
    }
    o.onProgress(0.995, 'Finalizando');
    await output.finalize();
    o.onProgress(1, 'Listo');
    return disk ? null : new Blob([buffer.buffer!], { type: 'video/mp4' });
  } catch (e) {
    await output.cancel().catch(() => {});
    throw e;
  } finally {
    for (const s of streams.values()) s.dispose();
    for (const i of images.values()) i.close();
    comp.dispose();
    await disk?.done();
  }
}

/** Exporta el fotograma del tiempo t como PNG a la resolución indicada. */
export async function exportFrame(p: Project, assets: Record<string, Asset>, t: number, W: number, H: number): Promise<Blob> {
  const canvas = document.createElement('canvas');
  const comp = new Compositor(canvas);
  comp.setSize(W, H);
  const frames = new Map<string, FrameSource>();
  const inputs: Input[] = [];
  try {
    for (const c of p.clips) {
      if (c.kind !== 'media' || !c.assetId || !isActive(c, t)) continue;
      const a = assets[c.assetId];
      if (!a || a.kind === 'audio' || p.tracks.find((x) => x.id === c.trackId)?.kind === 'audio') continue;
      if (a.kind === 'image') {
        const bmp = await createImageBitmap(blobFor(a.id) ?? (await (await fetch(a.url)).blob()));
        frames.set(c.id, { src: bmp, w: bmp.width, h: bmp.height, version: a.id });
        continue;
      }
      const input = new Input({ formats: ALL_FORMATS, source: sourceFor({ url: a.url, file: blobFor(a.id) }) });
      inputs.push(input);
      const vt = await input.getPrimaryVideoTrack();
      if (!vt) continue;
      const w = await new CanvasSink(vt).getCanvas(Math.max(0, sourceTime(c, t)));
      if (w) frames.set(c.id, { src: w.canvas, w: w.canvas.width, h: w.canvas.height, version: null });
    }
    drawScene(comp, p, t, (c) => frames.get(c.id) ?? null);
    return await new Promise<Blob>((r) => canvas.toBlob((b) => r(b!), 'image/png'));
  } finally {
    inputs.forEach((i) => i.dispose());
    comp.dispose();
  }
}

/** Exporta sólo la mezcla de audio (M4A AAC). */
export async function exportAudio(p: Project, assets: Record<string, Asset>, path: string | null, signal: AbortSignal): Promise<Blob | null> {
  if (!aacRegistered) { registerAacEncoder(); aacRegistered = true; }
  const duration = projectDuration(p);
  const mixed = await mixAudio(p, assets, duration, signal);
  if (!mixed) throw new Error('El proyecto no tiene audio');
  const codec = (await getFirstEncodableAudioCodec(['aac', 'opus'], { numberOfChannels: 2, sampleRate: SR })) ?? 'aac';
  const disk = path ? await diskWritable(path) : null;
  const buffer = new BufferTarget();
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: disk ? false : 'in-memory' }), target: disk ? new StreamTarget(disk.stream, { chunked: true }) : buffer });
  const src = new AudioBufferSource({ codec, quality: QUALITY_VERY_HIGH });
  output.addAudioTrack(src);
  await output.start();
  await src.add(mixed);
  await output.finalize();
  await disk?.done();
  return disk ? null : new Blob([buffer.buffer!], { type: 'audio/mp4' });
}
