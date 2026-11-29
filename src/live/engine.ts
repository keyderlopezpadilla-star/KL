import { EncodedPacket, EncodedVideoPacketSource, MediaStreamAudioTrackSource, MediaStreamVideoTrackSource, Mp4OutputFormat, Output, QUALITY_VERY_HIGH, StreamTarget } from 'mediabunny';
import { diskWritable, native, type LiveFrame } from '../core/native';

/**
 * Live: decodifica el H.264 del iPhone (Annex B) por hardware y lo pinta en un canvas.
 * Grabación sin pérdidas: los paquetes originales se remuxan a MP4 (cero CPU, calidad idéntica).
 */

export interface LiveStats { fps: number; width: number; height: number; latencyMs: number; dropped: number; codec: string }

/** Divide una unidad Annex B en NALUs (sin start codes). */
function splitAnnexB(d: Uint8Array): Uint8Array[] {
  const out: Uint8Array[] = [];
  let i = 0, start = -1;
  while (i + 3 < d.length) {
    const sc4 = d[i] === 0 && d[i + 1] === 0 && d[i + 2] === 0 && d[i + 3] === 1;
    const sc3 = !sc4 && d[i] === 0 && d[i + 1] === 0 && d[i + 2] === 1;
    if (sc4 || sc3) {
      if (start >= 0) out.push(d.subarray(start, i));
      i += sc4 ? 4 : 3;
      start = i;
    } else i++;
  }
  if (start >= 0) out.push(d.subarray(start));
  return out;
}

/** Annex B → AVCC (longitud de 4 bytes), sin SPS/PPS/AUD (van en avcC). */
function toAvcc(units: Uint8Array[]): Uint8Array {
  const vcl = units.filter((n) => { const t = n[0] & 0x1f; return t !== 7 && t !== 8 && t !== 9; });
  const len = vcl.reduce((s, n) => s + 4 + n.length, 0);
  const out = new Uint8Array(len);
  const dv = new DataView(out.buffer);
  let o = 0;
  for (const n of vcl) { dv.setUint32(o, n.length); out.set(n, o + 4); o += 4 + n.length; }
  return out;
}

function avcC(sps: Uint8Array, pps: Uint8Array): Uint8Array {
  const out = new Uint8Array(11 + sps.length + pps.length);
  out.set([1, sps[1], sps[2], sps[3], 0xff, 0xe1, sps.length >> 8, sps.length & 255]);
  out.set(sps, 8);
  let o = 8 + sps.length;
  out.set([1, pps.length >> 8, pps.length & 255], o);
  out.set(pps, o + 3);
  return out;
}

interface Pkt { key: boolean; tsUs: number; avcc: Uint8Array }

class LosslessRecorder {
  private output: Output | null = null;
  private src: EncodedVideoPacketSource | null = null;
  private t0 = -1;
  private first = true;
  private done: (() => Promise<void>) | null = null;
  private chain: Promise<void> = Promise.resolve();
  path = '';

  async start(path: string) {
    const disk = await diskWritable(path);
    this.done = disk.done;
    this.path = path;
    this.output = new Output({ format: new Mp4OutputFormat({ fastStart: false }), target: new StreamTarget(disk.stream, { chunked: true }) });
    this.src = new EncodedVideoPacketSource('avc');
    this.output.addVideoTrack(this.src, { frameRate: 60 });
    await this.output.start();
  }

  push(p: Pkt, cfg: { codec: string; w: number; h: number; desc: Uint8Array }, prevTsUs: number) {
    if (!this.src) return;
    if (this.t0 < 0) { if (!p.key) return; this.t0 = p.tsUs; }
    const ts = (p.tsUs - this.t0) / 1e6;
    const dur = Math.max(1 / 240, Math.min(0.5, (p.tsUs - prevTsUs) / 1e6 || 1 / 60));
    const pkt = new EncodedPacket(p.avcc, p.key ? 'key' : 'delta', ts, dur);
    const meta = this.first ? { decoderConfig: { codec: cfg.codec, codedWidth: cfg.w, codedHeight: cfg.h, description: cfg.desc } } : undefined;
    this.first = false;
    const src = this.src;
    this.chain = this.chain.then(() => src.add(pkt, meta)).catch((e) => console.warn('rec', e));
  }

  async stop() {
    await this.chain;
    if (this.output && this.t0 >= 0) await this.output.finalize(); else await this.output?.cancel();
    await this.done?.();
    const ok = this.t0 >= 0;
    this.output = null; this.src = null;
    return ok ? this.path : null;
  }
}

export class LiveEngine {
  private decoder: VideoDecoder | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private codec = '';
  private sps: Uint8Array | null = null;
  private pps: Uint8Array | null = null;
  private dims = { w: 0, h: 0 };
  private offs: (() => void)[] = [];
  private frameTimes: number[] = [];
  private arrival = new Map<number, number>();
  private latency = 0;
  private statsAt = 0;
  private pending: VideoFrame | null = null;
  private raf = 0;
  private dropped = 0;
  private waitingKey = true;
  private gop: Pkt[] = [];
  private gopBytes = 0;
  private lastTs = 0;
  private recorder: LosslessRecorder | null = null;
  rotation = 0;
  onStats: (s: LiveStats) => void = () => {};
  onStatus: (s: string, err?: string) => void = () => {};

  constructor(private canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext('2d', { alpha: false });
  }

  async start() {
    if (!native) throw new Error('Live requiere la app de escritorio');
    this.offs.push(native.live.on('live:frame', (f) => this.onFrame(f)));
    this.offs.push(native.live.on('live:status', (s) => {
      if (s.state === 'config') this.configure(s.codec);
      else if (s.state === 'error') this.onStatus('error', s.message);
      else if (s.state === 'stopped') this.onStatus('stopped');
      else this.onStatus(s.state);
    }));
    const r = await native.live.start();
    if (!r.ok) throw new Error(r.message || 'No se pudo iniciar');
  }

  async stop() {
    await this.stopRecording();
    await native?.live.stop();
    this.offs.forEach((f) => f());
    this.offs = [];
    this.decoder?.close();
    this.decoder = null;
    this.pending?.close();
    this.pending = null;
    this.codec = '';
    this.waitingKey = true;
  }

  private configure(codec: string) {
    if (codec === this.codec && this.decoder) return;
    this.codec = codec;
    this.decoder?.close();
    this.decoder = new VideoDecoder({
      output: (frame) => this.present(frame),
      error: (e) => { this.onStatus('error', `Decoder: ${e.message}`); this.waitingKey = true; },
    });
    const decoder = this.decoder;
    this.waitingKey = true;
    // Hardware primero; si el driver no lo ofrece, decodificación por software sin cortar la señal.
    void (async () => {
      const base: VideoDecoderConfig = { codec, optimizeForLatency: true };
      let cfg: VideoDecoderConfig = { ...base, hardwareAcceleration: 'prefer-hardware' };
      if (!(await VideoDecoder.isConfigSupported(cfg)).supported) cfg = base;
      if (!(await VideoDecoder.isConfigSupported(cfg)).supported) { this.onStatus('error', `Códec no soportado: ${codec}`); return; }
      if (this.decoder !== decoder || decoder.state === 'closed') return;
      decoder.configure(cfg);
      this.onStatus('streaming');
    })();
  }

  private onFrame(f: LiveFrame) {
    const data = f.data instanceof Uint8Array ? f.data : new Uint8Array(f.data as ArrayBufferLike);
    const units = splitAnnexB(data);
    if (f.key) {
      for (const n of units) { const t = n[0] & 0x1f; if (t === 7) this.sps = n.slice(); else if (t === 8) this.pps = n.slice(); }
    }
    // Caché del GOP actual: permite empezar a grabar en cualquier momento sin esperar IDR
    const pkt: Pkt = { key: f.key, tsUs: f.ts, avcc: toAvcc(units) };
    if (f.key) { this.gop = []; this.gopBytes = 0; }
    if (this.gopBytes < 384 * 1024 * 1024) { this.gop.push(pkt); this.gopBytes += pkt.avcc.length; }
    if (this.recorder && this.sps && this.pps) this.recorder.push(pkt, this.recCfg(), this.lastTs);
    this.lastTs = f.ts;

    const d = this.decoder;
    if (!d || d.state !== 'configured') return;
    if (this.waitingKey && !f.key) return;
    this.waitingKey = false;
    // Saturación extrema: re-sincroniza en el siguiente IDR (descartar deltas sueltos corrompería las referencias)
    if (d.decodeQueueSize > 45 && !f.key) { this.waitingKey = true; this.dropped++; return; }
    this.arrival.set(f.ts, performance.now());
    d.decode(new EncodedVideoChunk({ type: f.key ? 'key' : 'delta', timestamp: f.ts, data }));
  }

  /** Se decodifican todos los frames, pero sólo se pinta el más reciente en cada vsync. */
  private present(frame: VideoFrame) {
    if (this.pending) { this.pending.close(); this.dropped++; }
    this.pending = frame;
    if (!this.raf) this.raf = requestAnimationFrame(() => { this.raf = 0; const f = this.pending; this.pending = null; if (f) this.paint(f); });
  }

  private paint(frame: VideoFrame) {
    const now = performance.now();
    const arr = this.arrival.get(frame.timestamp);
    if (arr !== undefined) { this.latency = this.latency * 0.9 + (now - arr) * 0.1; this.arrival.delete(frame.timestamp); }
    if (this.arrival.size > 240) this.arrival.clear();
    const w = frame.displayWidth, h = frame.displayHeight;
    this.dims = { w, h };
    const rot = ((this.rotation % 360) + 360) % 360;
    const cw = rot % 180 ? h : w, ch = rot % 180 ? w : h;
    const c = this.canvas;
    if (c.width !== cw || c.height !== ch) { c.width = cw; c.height = ch; }
    const ctx = this.ctx!;
    ctx.save();
    ctx.translate(cw / 2, ch / 2);
    ctx.rotate((rot * Math.PI) / 180);
    ctx.drawImage(frame, -w / 2, -h / 2, w, h);
    ctx.restore();
    frame.close();
    this.frameTimes.push(now);
    while (this.frameTimes.length && now - this.frameTimes[0] > 1000) this.frameTimes.shift();
    if (now - this.statsAt > 250) {
      this.statsAt = now;
      this.onStats({ fps: this.frameTimes.length, width: w, height: h, latencyMs: this.latency, dropped: this.dropped, codec: this.codec });
    }
  }

  private recCfg() { return { codec: this.codec, w: this.dims.w, h: this.dims.h, desc: avcC(this.sps!, this.pps!) }; }

  get recording() { return !!this.recorder; }

  async startRecording(path: string) {
    if (this.recorder || !this.sps || !this.pps) throw new Error('Esperando señal del iPhone');
    const r = new LosslessRecorder();
    await r.start(path);
    this.recorder = r;
    let prev = this.gop[0]?.tsUs ?? 0;
    for (const p of this.gop) { r.push(p, this.recCfg(), prev); prev = p.tsUs; }
  }

  async stopRecording(): Promise<string | null> {
    const r = this.recorder;
    this.recorder = null;
    return r ? r.stop() : null;
  }
}

/** Captura genérica (capturadora, webcam, OBS Virtual Cam…) con grabación por WebCodecs. */
export class DeviceRecorder {
  private output: Output | null = null;
  private done: (() => Promise<void>) | null = null;
  async start(stream: MediaStream, path: string) {
    const disk = await diskWritable(path);
    this.done = disk.done;
    this.output = new Output({ format: new Mp4OutputFormat({ fastStart: false }), target: new StreamTarget(disk.stream, { chunked: true }) });
    const v = stream.getVideoTracks()[0];
    const a = stream.getAudioTracks()[0];
    if (v) this.output.addVideoTrack(new MediaStreamVideoTrackSource(v, { codec: 'avc', quality: QUALITY_VERY_HIGH }));
    if (a) this.output.addAudioTrack(new MediaStreamAudioTrackSource(a, { codec: 'opus', quality: QUALITY_VERY_HIGH }));
    await this.output.start();
  }
  async stop() {
    await this.output?.finalize();
    await this.done?.();
    this.output = null;
  }
}

export const _internals = { splitAnnexB, toAvcc, avcC };
