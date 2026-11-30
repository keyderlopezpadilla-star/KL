import { ALL_FORMATS, AudioBufferSink, BlobSource, CanvasSink, Input, UrlSource } from 'mediabunny';
import { uid } from '@neon/core';
import { mediaUrlForPath, native } from './native';
import { useStore } from './store';
import type { Asset, AssetKind } from '@neon/core';

const VIDEO = ['mp4', 'm4v', 'mov', 'webm', 'mkv'];
const AUDIO = ['mp3', 'm4a', 'aac', 'wav', 'ogg', 'opus', 'flac'];
const IMAGE = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'avif'];

export function kindOf(name: string): AssetKind | null {
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  if (VIDEO.includes(ext)) return 'video';
  if (AUDIO.includes(ext)) return 'audio';
  if (IMAGE.includes(ext)) return 'image';
  return null;
}

/** Fuente mediabunny para un asset: archivo local vía neon-media (Range) o Blob. */
export function sourceFor(a: { url: string; file?: Blob }) {
  return a.file ? new BlobSource(a.file) : new UrlSource(a.url, { parallelism: 4 });
}

const fileCache = new Map<string, Blob>(); // assetId → Blob (archivos sin ruta: drag&drop en navegador, grabaciones)
export const blobFor = (assetId: string) => fileCache.get(assetId);

async function canvasToDataUrl(c: HTMLCanvasElement | OffscreenCanvas): Promise<string> {
  if ('toDataURL' in c) return c.toDataURL('image/jpeg', 0.72);
  const blob = await c.convertToBlob({ type: 'image/jpeg', quality: 0.72 });
  return new Promise((res) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.readAsDataURL(blob); });
}

async function probeImage(url: string): Promise<{ w: number; h: number; thumb: string }> {
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.src = url;
  await img.decode();
  const c = document.createElement('canvas');
  const s = 160 / Math.max(img.naturalWidth, img.naturalHeight);
  c.width = Math.max(1, Math.round(img.naturalWidth * s));
  c.height = Math.max(1, Math.round(img.naturalHeight * s));
  c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
  return { w: img.naturalWidth, h: img.naturalHeight, thumb: c.toDataURL('image/jpeg', 0.75) };
}

/** Respaldo con <video> cuando el contenedor no es legible por mediabunny. */
function probeElement(url: string, kind: AssetKind): Promise<{ duration: number; w: number; h: number }> {
  return new Promise((res, rej) => {
    const el = document.createElement(kind === 'audio' ? 'audio' : 'video');
    el.preload = 'metadata';
    el.crossOrigin = 'anonymous';
    el.onloadedmetadata = () => res({ duration: el.duration, w: (el as HTMLVideoElement).videoWidth || 0, h: (el as HTMLVideoElement).videoHeight || 0 });
    el.onerror = () => rej(new Error('Formato no soportado'));
    el.src = url;
  });
}

async function analyze(asset: Asset, file?: Blob) {
  const store = useStore.getState();
  const input = new Input({ formats: ALL_FORMATS, source: sourceFor({ url: asset.url, file }) });
  try {
    const [vt, at] = await Promise.all([input.getPrimaryVideoTrack(), input.getPrimaryAudioTrack()]);
    const duration = await input.computeDuration();
    const hasAudio = !!at && (await at.canDecode());
    const patch: Partial<Asset> = { duration: duration || asset.duration, hasAudio };
    if (vt) { patch.width = vt.displayWidth; patch.height = vt.displayHeight; }
    store.addAsset({ ...asset, ...patch });

    if (vt && (await vt.canDecode())) {
      const sink = new CanvasSink(vt, { width: 192, fit: 'contain' });
      const n = 10;
      const start = await vt.getFirstTimestamp();
      const ts = Array.from({ length: n }, (_, i) => start + ((patch.duration ?? 1) * (i + 0.5)) / n);
      const thumbs: string[] = [];
      for await (const w of sink.canvasesAtTimestamps(ts)) if (w) thumbs.push(await canvasToDataUrl(w.canvas));
      const cur = useStore.getState().assets[asset.id];
      if (cur) store.addAsset({ ...cur, thumbs });
    } else if (vt) {
      store.notify(`${asset.name}: códec de vídeo no soportado en este equipo (¿HEVC?). Exporta el clip en H.264.`, 'error');
    }

    if (hasAudio && at) {
      const dur = patch.duration ?? asset.duration;
      const rate = Math.min(60, 6000 / Math.max(1, dur));
      const peaks = new Float32Array(Math.ceil(dur * rate) + 1);
      for await (const { buffer, timestamp } of new AudioBufferSink(at).buffers()) {
        const ch = buffer.getChannelData(0);
        for (let i = 0; i < ch.length; i += 64) {
          const b = Math.floor((timestamp + i / buffer.sampleRate) * rate);
          const v = Math.abs(ch[i]);
          if (b >= 0 && b < peaks.length && v > peaks[b]) peaks[b] = v;
        }
      }
      let max = 0;
      for (const v of peaks) max = Math.max(max, v);
      const norm = Array.from(peaks, (v) => (max ? Math.round((v / max) * 1000) / 1000 : 0));
      const cur = useStore.getState().assets[asset.id];
      if (cur) store.addAsset({ ...cur, peaks: norm, peaksRate: rate });
    }
  } catch (e) {
    console.warn('analyze', asset.name, e);
  } finally {
    input.dispose();
  }
}

async function register(name: string, url: string, path: string | undefined, file?: Blob): Promise<Asset | null> {
  const kind = kindOf(name);
  const store = useStore.getState();
  if (!kind) { store.notify(`Formato no soportado: ${name}`, 'error'); return null; }
  const id = uid('a_');
  if (file && !path) fileCache.set(id, file);
  const base: Asset = { id, kind, name, url, path, duration: 0, width: 0, height: 0, hasAudio: kind !== 'image', thumbs: [], peaks: [], peaksRate: 0 };
  try {
    if (kind === 'image') {
      const { w, h, thumb } = await probeImage(url);
      const a = { ...base, width: w, height: h, duration: 4, hasAudio: false, thumbs: [thumb] };
      store.addAsset(a);
      return a;
    }
    const m = await probeElement(url, kind).catch(() => ({ duration: 0, w: 0, h: 0 }));
    const a = { ...base, duration: m.duration, width: m.w, height: m.h };
    store.addAsset(a);
    await analyze(a, file);
    return useStore.getState().assets[id] ?? a;
  } catch (e) {
    store.notify(`No se pudo importar ${name}: ${(e as Error).message}`, 'error');
    return null;
  }
}

export async function importPaths(paths: string[]) {
  const out: Asset[] = [];
  for (const p of paths) {
    const name = p.split(/[\\/]/).pop() ?? p;
    const a = await register(name, mediaUrlForPath(p), p);
    if (a) out.push(a);
  }
  return out;
}

export async function importFiles(files: File[]) {
  const out: Asset[] = [];
  for (const f of files) {
    const path = native?.fs.pathForFile(f) || undefined;
    const a = path ? await register(f.name, mediaUrlForPath(path), path) : await register(f.name, URL.createObjectURL(f), undefined, f);
    if (a) out.push(a);
  }
  return out;
}

/** Registra un archivo recién escrito por la app (grabación Live / voz en off). */
export const importWritten = (path: string) => importPaths([path]);

/** Re-hidrata assets al abrir un proyecto .neon */
export async function rehydrate(list: Omit<Asset, 'url' | 'thumbs'>[]): Promise<Record<string, Asset>> {
  const map: Record<string, Asset> = {};
  for (const a of list) {
    const url = a.path ? mediaUrlForPath(a.path) : '';
    map[a.id] = { ...a, url, thumbs: [] };
  }
  // Miniaturas en segundo plano
  queueMicrotask(async () => {
    for (const a of Object.values(map)) {
      if (!a.path) continue;
      if (a.kind === 'image') {
        try { const { thumb } = await probeImage(a.url); useStore.getState().addAsset({ ...useStore.getState().assets[a.id], thumbs: [thumb] }); } catch { /* falta */ }
      } else if (await native?.fs.exists(a.path)) {
        await analyze(useStore.getState().assets[a.id] ?? a);
      } else {
        useStore.getState().notify(`Archivo no encontrado: ${a.name}`, 'error');
      }
    }
  });
  return map;
}
