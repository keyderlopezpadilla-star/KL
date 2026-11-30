import { gainAt, isActive, rateAt, sourceTime, xfadeLead } from '../core/anim';
import { projectDuration } from '../core/defaults';
import { useStore } from '../core/store';
import type { Asset, Clip, Project } from '../core/types';
import { Compositor } from './compositor';
import { drawScene, dropGfx, type FrameSource } from './scene';

interface MediaSlot { el: HTMLVideoElement | HTMLAudioElement; gain: GainNode; assetId: string; seeking: boolean }

/**
 * Motor de reproducción de la vista previa.
 * - Un elemento <video>/<audio> por clip (decodificación por hardware del navegador).
 * - Audio enrutado por WebAudio (ganancia > 1, fades y keyframes sin clics).
 * - Reloj maestro propio; los elementos se corrigen sólo si derivan > 120 ms.
 */
export class Player {
  private comp: Compositor | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private slots = new Map<string, MediaSlot>();
  private images = new Map<string, HTMLImageElement>();
  private audio = new AudioContext({ latencyHint: 'interactive' });
  private master = this.audio.createGain();
  readonly analyser = this.audio.createAnalyser();
  private raf = 0;
  private renderQueued = false;
  private clock = { wall: 0, t: 0 };
  private unsub: (() => void) | null = null;

  constructor() {
    this.master.connect(this.analyser);
    this.analyser.fftSize = 1024;
    this.analyser.connect(this.audio.destination);
  }

  attach(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.comp = new Compositor(canvas);
    this.unsub = useStore.subscribe((s, prev) => {
      if (s.playing !== prev.playing) s.playing ? this.startLoop() : this.stopLoop();
      if (!s.playing && (s.playhead !== prev.playhead || s.project !== prev.project || s.assets !== prev.assets)) this.requestRender();
    });
    this.requestRender();
  }

  detach() {
    this.stopLoop();
    this.unsub?.();
    for (const s of this.slots.values()) { s.el.pause(); s.el.removeAttribute('src'); s.el.load(); }
    this.slots.clear();
    this.comp?.dispose();
    this.comp = null;
  }

  /** Ajusta el backbuffer al tamaño visible (×DPR) limitado a la resolución del proyecto. */
  resize(cssW: number, cssH: number) {
    if (!this.comp) return;
    const p = useStore.getState().project;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const fit = Math.min(cssW / p.width, cssH / p.height);
    const w = Math.max(2, Math.min(p.width, Math.round(p.width * fit * dpr)));
    const h = Math.max(2, Math.round((w * p.height) / p.width));
    this.comp.setSize(w, h);
    this.requestRender();
  }

  requestRender() {
    if (this.renderQueued) return;
    this.renderQueued = true;
    requestAnimationFrame(() => {
      this.renderQueued = false;
      const s = useStore.getState();
      if (!s.playing) { this.sync(s.project, s.assets, s.playhead, false); this.render(s.project, s.assets, s.playhead); }
    });
  }

  private slotFor(c: Clip, a: Asset, audioOnly: boolean): MediaSlot {
    let s = this.slots.get(c.id);
    if (s && s.assetId === a.id) return s;
    if (s) { s.el.pause(); s.gain.disconnect(); }
    // Clips en pistas de audio (incluido audio separado de un vídeo) usan <audio>: no decodifican imagen
    const el = document.createElement(a.kind === 'audio' || audioOnly ? 'audio' : 'video') as HTMLVideoElement;
    el.crossOrigin = 'anonymous';
    el.preload = 'auto';
    el.playsInline = true;
    el.src = a.url;
    const gain = this.audio.createGain();
    gain.gain.value = 0;
    this.audio.createMediaElementSource(el).connect(gain);
    gain.connect(this.master);
    s = { el, gain, assetId: a.id, seeking: false };
    const slot = s;
    el.addEventListener('seeking', () => { slot.seeking = true; });
    el.addEventListener('seeked', () => { slot.seeking = false; if (!useStore.getState().playing) this.requestRender(); });
    el.addEventListener('loadeddata', () => this.requestRender());
    this.slots.set(c.id, s);
    return s;
  }

  private imageFor(a: Asset) {
    let img = this.images.get(a.id);
    if (!img) {
      img = new Image();
      img.crossOrigin = 'anonymous';
      img.src = a.url;
      img.onload = () => this.requestRender();
      this.images.set(a.id, img);
    }
    return img;
  }

  /** Sincroniza los elementos de medio con el tiempo t. */
  private sync(p: Project, assets: Record<string, Asset>, t: number, playing: boolean) {
    const live = new Set<string>();
    const tracks = new Map(p.tracks.map((x) => [x.id, x]));
    for (const c of p.clips) {
      if (c.kind !== 'media' || !c.assetId) continue;
      const a = assets[c.assetId];
      if (!a || a.kind === 'image') continue;
      const near = t >= c.start - xfadeLead(c) - 2 && t < c.start + c.duration + 0.5;
      if (!near) continue;
      live.add(c.id);
      const tr = tracks.get(c.trackId);
      const s = this.slotFor(c, a, tr?.kind === 'audio');
      const el = s.el;
      const active = isActive(c, t);
      const target = Math.min(Math.max(0, sourceTime(c, Math.max(t, c.start - xfadeLead(c)))), Math.max(0, (a.duration || 1e9) - 0.001));
      const audible = active && t >= c.start && !!tr && !tr.muted && a.hasAudio;
      s.gain.gain.setTargetAtTime(audible ? gainAt(c, t - c.start) : 0, this.audio.currentTime, 0.012);
      if (playing && active) {
        const rate = Math.min(16, Math.max(0.0625, rateAt(c, Math.max(t, c.start))));
        if (el.playbackRate !== rate) el.playbackRate = rate;
        if (Math.abs(el.currentTime - target) > 0.12 * Math.max(1, rate) && !s.seeking) el.currentTime = target;
        if (el.paused) void el.play().catch(() => {});
      } else {
        if (!el.paused) el.pause();
        if (Math.abs(el.currentTime - target) > 1 / 90 && !s.seeking) el.currentTime = target;
      }
    }
    // Libera elementos lejanos para no saturar decodificadores
    for (const [id, s] of this.slots) {
      if (live.has(id)) continue;
      s.el.pause();
      if (!p.clips.some((c) => c.id === id)) {
        s.gain.disconnect();
        s.el.removeAttribute('src');
        s.el.load();
        this.slots.delete(id);
        this.comp?.drop(id);
        dropGfx(id);
      }
    }
  }

  private render(p: Project, assets: Record<string, Asset>, t: number) {
    if (!this.comp) return;
    drawScene(this.comp, p, t, (c): FrameSource | null => {
      const a = c.assetId ? assets[c.assetId] : undefined;
      if (c.kind !== 'media') return null;
      if (!a) return null;
      if (a.kind === 'image') {
        const img = this.imageFor(a);
        return img.complete && img.naturalWidth ? { src: img, w: img.naturalWidth, h: img.naturalHeight, version: a.id } : null;
      }
      const s = this.slots.get(c.id);
      const v = s?.el as HTMLVideoElement | undefined;
      if (!v || v.readyState < 2 || !v.videoWidth) return null;
      return { src: v, w: v.videoWidth, h: v.videoHeight, version: null };
    });
  }

  private startLoop() {
    void this.audio.resume();
    const s = useStore.getState();
    const end = projectDuration(s.project);
    if (s.playhead >= end - 0.01) useStore.getState().setPlayhead(0);
    this.clock = { wall: performance.now(), t: useStore.getState().playhead };
    const tick = () => {
      const st = useStore.getState();
      if (!st.playing) return;
      const t = this.clock.t + (performance.now() - this.clock.wall) / 1000;
      const dur = projectDuration(st.project);
      if (t >= dur) {
        st.setPlayhead(dur);
        st.setPlaying(false);
        return;
      }
      this.sync(st.project, st.assets, t, true);
      this.render(st.project, st.assets, t);
      st.setPlayhead(t);
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }

  private stopLoop() {
    cancelAnimationFrame(this.raf);
    for (const s of this.slots.values()) { s.el.pause(); s.gain.gain.setTargetAtTime(0, this.audio.currentTime, 0.01); }
    this.requestRender();
  }

  /** Re-ancla el reloj (seek durante la reproducción). */
  reanchor(t: number) { this.clock = { wall: performance.now(), t }; }

  snapshot(): HTMLCanvasElement | null { return this.canvas; }
  resumeAudio() { return this.audio.resume(); }
}

export const player = new Player();
