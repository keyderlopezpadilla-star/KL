import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { curveMean, sourceTime, xfadeLead } from '@neon/core';
import { mainTrackId, projectDuration } from '@neon/core';
import { fits, useStore } from '../core/store';
import { ClipMenu } from './ClipMenu';
import type { Asset, Clip, Project, Track } from '@neon/core';
import { Icon } from './icons';
import { seek } from './Preview';

const LANE_H: Record<Track['kind'], number> = { video: 66, text: 38, audio: 52 };
const SNAP_PX = 8;

type Drag =
  | { type: 'move'; ids: string[]; x0: number; y0: number; orig: Map<string, { start: number; trackId: string }>; moved: boolean }
  | { type: 'trimL' | 'trimR'; id: string; x0: number; orig: Clip }
  | { type: 'scrub' };

function snapPoints(p: Project, playhead: number, exclude: string[]) {
  const pts = [0, playhead, ...p.markers];
  for (const c of p.clips) if (!exclude.includes(c.id)) pts.push(c.start, c.start + c.duration);
  return pts;
}

function snapTo(v: number, pts: number[], zoom: number): { v: number; hit: number | null } {
  let best: number | null = null, d = SNAP_PX / zoom;
  for (const p of pts) { const dd = Math.abs(p - v); if (dd < d) { d = dd; best = p; } }
  return best === null ? { v, hit: null } : { v: best, hit: best };
}

// ——— Clip ———
const Strip = memo(function Strip({ clip, asset, width, height }: { clip: Clip; asset: Asset; width: number; height: number }) {
  if (!asset.thumbs.length) return null;
  const tw = Math.max(24, height * ((asset.width || 16) / (asset.height || 9)));
  const n = Math.min(80, Math.ceil(width / tw));
  const imgs = [];
  for (let i = 0; i < n; i++) {
    const src = asset.kind === 'image' ? 0 : Math.floor((((clip.in + ((i + 0.5) * tw) / width * clip.duration * clip.speed) / Math.max(0.01, asset.duration)) * asset.thumbs.length));
    imgs.push(<img key={i} src={asset.thumbs[Math.min(asset.thumbs.length - 1, Math.max(0, src))]} style={{ width: tw }} alt="" draggable={false} />);
  }
  return <div className="strip">{imgs}</div>;
});

function Wave({ clip, asset, width, color }: { clip: Clip; asset: Asset; width: number; color: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const c = ref.current;
    if (!c || !asset.peaks.length) return;
    const dpr = Math.min(2, devicePixelRatio);
    const w = Math.min(4096, Math.max(1, Math.round(width)));
    const h = c.clientHeight || 24;
    c.width = w * dpr; c.height = h * dpr;
    const ctx = c.getContext('2d')!;
    ctx.scale(dpr, dpr);
    ctx.fillStyle = color;
    const span = clip.duration * clip.speed * curveMean(clip);
    for (let x = 0; x < w; x += 2) {
      const t0 = clip.in + (x / w) * span, t1 = clip.in + ((x + 2) / w) * span;
      let peak = 0;
      for (let i = Math.floor(t0 * asset.peaksRate); i <= Math.ceil(t1 * asset.peaksRate) && i < asset.peaks.length; i++) peak = Math.max(peak, asset.peaks[i] ?? 0);
      const g = clip.volume;
      const bh = Math.max(1, Math.min(1, peak * g) * h);
      ctx.fillRect(x, h - bh, 1.4, bh);
    }
  }, [asset.peaks, asset.peaksRate, clip.in, clip.duration, clip.speed, clip.volume, width, color]);
  if (!asset.peaks.length) return null;
  return <canvas ref={ref} className="wave" style={{ width: Math.min(4096, width) }} />;
}

const ClipView = memo(function ClipView({ clip, asset, zoom, sel, kind, onDown, onMenu }: {
  clip: Clip; asset?: Asset; zoom: number; sel: boolean; kind: Track['kind'];
  onDown(e: React.PointerEvent, clip: Clip, part: 'body' | 'l' | 'r'): void;
  onMenu(e: React.MouseEvent, clip: Clip): void;
}) {
  const w = Math.max(2, clip.duration * zoom);
  const h = LANE_H[kind] - 8;
  const cls = clip.kind === 'text' ? 'text' : clip.kind === 'effect' ? 'effect' : clip.kind === 'shape' ? 'shape' : asset?.kind === 'audio' || kind === 'audio' ? 'audio' : 'video';
  const lead = xfadeLead(clip);
  const kfTimes = [...new Set(Object.values(clip.kf).flatMap((l) => l!.map((k) => k.t)))];
  return (
    <div className={`clip ${cls} ${sel ? 'sel' : ''} ${clip.muted ? 'muted-a' : ''}`} style={{ transform: `translateX(${clip.start * zoom}px)`, width: w }}
      onPointerDown={(e) => onDown(e, clip, 'body')} onContextMenu={(e) => onMenu(e, clip)}>
      {asset && asset.kind !== 'audio' && kind !== 'audio' && <Strip clip={clip} asset={asset} width={w} height={h} />}
      {lead > 0 && <div className="xf" style={{ left: 0, width: lead * zoom }} />}
      {asset && asset.hasAudio && <Wave clip={clip} asset={asset} width={w} color={cls === 'audio' ? 'rgba(160,120,255,.85)' : 'rgba(255,255,255,.35)'} />}
      {clip.tIn.type !== 'none' && <div className="tr" style={{ left: 0, width: clip.tIn.duration * zoom }} />}
      {clip.tOut.type !== 'none' && <div className="tr out" style={{ right: 0, width: clip.tOut.duration * zoom }} />}
      <div className="name">
        {clip.kind === 'text' ? <Icon n="text" s={11} /> : clip.kind === 'effect' ? <Icon n="fx" s={11} /> : clip.kind === 'shape' ? <Icon n="shapes" s={11} /> : null}
        {clip.kind === 'text' ? clip.text?.content.split('\n')[0] : clip.label}
        {clip.curve ? <i>~{clip.curve.preset}</i> : clip.speed !== 1 && <i>{clip.speed.toFixed(2)}×</i>}
        {clip.reversedFrom && <i>◂◂</i>}
        {(clip.filter !== 'none' || clip.lut) && <i>FX</i>}
        {clip.mask.type !== 'none' && <i>M</i>}
      </div>
      {kfTimes.map((t) => <span key={t} className="kfd" style={{ left: t * zoom }} />)}
      <div className="h l" onPointerDown={(e) => { e.stopPropagation(); onDown(e, clip, 'l'); }} />
      <div className="h r" onPointerDown={(e) => { e.stopPropagation(); onDown(e, clip, 'r'); }} />
    </div>
  );
});

// ——— Regla ———
function Ruler({ scrollLeft, width, zoom, fps, onScrub }: { scrollLeft: number; width: number; zoom: number; fps: number; onScrub(e: React.PointerEvent): void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const markers = useStore((s) => s.project.markers);
  useLayoutEffect(() => {
    const c = ref.current!;
    const dpr = Math.min(2, devicePixelRatio);
    c.width = width * dpr; c.height = 28 * dpr;
    const ctx = c.getContext('2d')!;
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, width, 28);
    const steps = [1 / fps, 2 / fps, 5 / fps, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600];
    const major = steps.find((s) => s * zoom >= 90) ?? 600;
    const minor = major / (major >= 1 ? 5 : 2);
    const t0 = scrollLeft / zoom, t1 = (scrollLeft + width) / zoom;
    ctx.font = '500 10px "JetBrains Mono Variable", monospace';
    for (let t = Math.floor(t0 / minor) * minor; t <= t1; t += minor) {
      const x = Math.round(t * zoom - scrollLeft) + 0.5;
      const isMajor = Math.abs(t / major - Math.round(t / major)) < 1e-6;
      ctx.fillStyle = isMajor ? 'rgba(255,255,255,.32)' : 'rgba(255,255,255,.12)';
      ctx.fillRect(x, isMajor ? 14 : 20, 1, isMajor ? 14 : 8);
      if (isMajor) {
        ctx.fillStyle = 'rgba(255,255,255,.45)';
        const m = Math.floor(t / 60), s = t % 60;
        const label = major < 1 ? `${m}:${s.toFixed(2).padStart(5, '0')}` : `${m}:${String(Math.round(s)).padStart(2, '0')}`;
        ctx.fillText(label, x + 4, 11);
      }
    }
  }, [scrollLeft, width, zoom, fps]);
  return (
    <div className="ruler" style={{ width, left: 0, position: 'sticky' }} onPointerDown={onScrub}>
      <canvas ref={ref} style={{ width, height: 28 }} />
      {markers.map((m) => <span key={m} className="marker" style={{ left: m * zoom - scrollLeft }} />)}
    </div>
  );
}

// ——— Timeline ———
export function Timeline() {
  const project = useStore((s) => s.project);
  const assets = useStore((s) => s.assets);
  const zoom = useStore((s) => s.zoom);
  const selection = useStore((s) => s.selection);
  const snap = useStore((s) => s.snap);
  const scroller = useRef<HTMLDivElement>(null);
  const heads = useRef<HTMLDivElement>(null);
  const ph = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const [view, setView] = useState({ left: 0, width: 800 });
  const [snapLine, setSnapLine] = useState<number | null>(null);
  const [dropLane, setDropLane] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; id: string } | null>(null);
  const magnet = useStore((s) => s.magnet);
  const onMenu = useCallback((e: React.MouseEvent, clip: Clip) => {
    e.preventDefault();
    const s = useStore.getState();
    if (!s.selection.includes(clip.id)) s.select([clip.id]);
    setMenu({ x: e.clientX, y: e.clientY, id: clip.id });
  }, []);
  const st = useStore.getState();

  const duration = projectDuration(project);
  const contentW = Math.max(view.width, (duration + 20) * zoom);
  const lanes = project.tracks;
  // Los manejadores de arrastre son estables (registrados en window): leen el estado vivo vía refs
  const lanesRef = useRef(lanes);
  lanesRef.current = lanes;
  const laneTop = (ls: Track[], i: number) => 28 + ls.slice(0, i).reduce((s, t) => s + LANE_H[t.kind], 0);

  // Cabezal: actualización directa del DOM (sin re-render de React)
  useEffect(() => {
    const apply = (t: number, z: number) => {
      if (ph.current) ph.current.style.transform = `translateX(${t * z}px)`;
      const sc = scroller.current;
      if (sc && useStore.getState().playing) {
        const x = t * z;
        if (x > sc.scrollLeft + sc.clientWidth - 60 || x < sc.scrollLeft) sc.scrollLeft = x - 80;
      }
    };
    apply(useStore.getState().playhead, useStore.getState().zoom);
    return useStore.subscribe((s, p) => { if (s.playhead !== p.playhead || s.zoom !== p.zoom) apply(s.playhead, s.zoom); });
  }, []);

  useEffect(() => {
    const sc = scroller.current!;
    const ro = new ResizeObserver(() => setView({ left: sc.scrollLeft, width: sc.clientWidth }));
    ro.observe(sc);
    const onWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      const s = useStore.getState();
      const rect = sc.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const tAt = (sc.scrollLeft + mx) / s.zoom;
      const nz = Math.min(800, Math.max(8, s.zoom * Math.exp(-e.deltaY * 0.0022)));
      s.setZoom(nz);
      requestAnimationFrame(() => { sc.scrollLeft = tAt * nz - mx; });
    };
    sc.addEventListener('wheel', onWheel, { passive: false });
    return () => { ro.disconnect(); sc.removeEventListener('wheel', onWheel); };
  }, []);

  const timeAt = (clientX: number) => {
    const sc = scroller.current!;
    return Math.max(0, (clientX - sc.getBoundingClientRect().left + sc.scrollLeft) / useStore.getState().zoom);
  };
  const laneAt = (clientY: number): Track | null => {
    const sc = scroller.current!;
    const ls = lanesRef.current;
    const y = clientY - sc.getBoundingClientRect().top + sc.scrollTop;
    for (let i = 0; i < ls.length; i++) { const top = laneTop(ls, i); if (y >= top && y < top + LANE_H[ls[i].kind]) return ls[i]; }
    return null;
  };

  const onPointerMove = useCallback((e: PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const s = useStore.getState();
    const z = s.zoom;
    if (d.type === 'scrub') { seek(timeAt(e.clientX)); return; }
    if (d.type === 'move') {
      let dt = (e.clientX - d.x0) / z;
      if (!d.moved && Math.abs(e.clientX - d.x0) < 3 && Math.abs(e.clientY - d.y0) < 3) return;
      d.moved = true;
      const lead = s.project.clips.find((c) => c.id === d.ids[0]);
      if (!lead) return;
      const o = d.orig.get(lead.id)!;
      let hit: number | null = null;
      if (s.snap) {
        const pts = snapPoints(s.project, s.playhead, d.ids);
        const a = snapTo(o.start + dt, pts, z), b = snapTo(o.start + lead.duration + dt, pts, z);
        if (a.hit !== null) { dt = a.v - o.start; hit = a.hit; } else if (b.hit !== null) { dt = b.v - o.start - lead.duration; hit = b.hit; }
      }
      const minStart = Math.min(...[...d.orig.values()].map((x) => x.start));
      dt = Math.max(dt, -minStart);
      const target = d.ids.length === 1 ? laneAt(e.clientY) : null;
      const leadKind = s.project.tracks.find((t) => t.id === o.trackId)?.kind;
      const newTrack = target && target.kind === leadKind && !target.locked ? target.id : null;
      // Validar sin solapes
      const main = mainTrackId(s.project);
      const ok = d.ids.every((id) => {
        const c = s.project.clips.find((x) => x.id === id)!;
        const oo = d.orig.get(id)!;
        const tid = d.ids.length === 1 && newTrack ? newTrack : oo.trackId;
        // En la pista magnética se puede soltar encima: al soltar se reordena y se cierran huecos
        return (s.magnet && tid === main) || fits(s.project, tid, oo.start + dt, c.duration, d.ids);
      });
      if (!ok) return;
      setSnapLine(hit);
      s.mutate((p) => {
        for (const id of d.ids) {
          const c = p.clips.find((x) => x.id === id)!;
          const oo = d.orig.get(id)!;
          c.start = oo.start + dt;
          if (d.ids.length === 1 && newTrack) c.trackId = newTrack;
        }
      }, false);
      return;
    }
    // Recorte
    const c0 = d.orig;
    const a = c0.assetId ? s.assets[c0.assetId] : undefined;
    const bounded = a && a.kind !== 'image';
    let dt = (e.clientX - d.x0) / z;
    let hit: number | null = null;
    const others = s.project.clips.filter((c) => c.trackId === c0.trackId && c.id !== c0.id);
    if (d.type === 'trimL') {
      if (s.snap) { const r = snapTo(c0.start + dt, snapPoints(s.project, s.playhead, [c0.id]), z); dt = r.v - c0.start; hit = r.hit; }
      const prevEnd = Math.max(0, ...others.filter((c) => c.start + c.duration <= c0.start + 1e-6).map((c) => c.start + c.duration));
      const magnetMain = s.magnet && c0.trackId === mainTrackId(s.project);
      dt = Math.max(dt, magnetMain ? -Infinity : prevEnd - c0.start, bounded ? -c0.in / (c0.speed * curveMean(c0)) : -c0.start);
      dt = Math.min(dt, c0.duration - 0.1);
      s.mutate((p) => {
        const c = p.clips.find((x) => x.id === c0.id)!;
        c.start = c0.start + dt;
        c.duration = c0.duration - dt;
        c.in = bounded ? Math.max(0, sourceTime(c0, c0.start + dt)) : c0.in;
        for (const k of Object.keys(c0.kf) as (keyof Clip['kf'])[]) c.kf[k] = c0.kf[k]!.map((x) => ({ ...x, t: x.t - dt }));
      }, false);
    } else {
      const end0 = c0.start + c0.duration;
      if (s.snap) { const r = snapTo(end0 + dt, snapPoints(s.project, s.playhead, [c0.id]), z); dt = r.v - end0; hit = r.hit; }
      const magnetMain = s.magnet && c0.trackId === mainTrackId(s.project);
      const nextStart = magnetMain ? Infinity : Math.min(Infinity, ...others.filter((c) => c.start >= end0 - 1e-6).map((c) => c.start));
      let maxDur = nextStart - c0.start;
      if (bounded) maxDur = Math.min(maxDur, (a!.duration - c0.in) / (c0.speed * curveMean(c0)));
      const dur = Math.min(maxDur, Math.max(0.1, c0.duration + dt));
      s.mutate((p) => { p.clips.find((x) => x.id === c0.id)!.duration = dur; }, false);
    }
    setSnapLine(hit);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const onPointerUp = useCallback(() => {
    const d = drag.current;
    drag.current = null;
    setSnapLine(null);
    // El gesto se cierra solo al soltar (sin cambios no deja paso en el historial); la compactación entra en el mismo paso
    if (d && d.type !== 'scrub' && (d.type !== 'move' || d.moved) && useStore.getState().magnet) useStore.getState().compact();
    window.removeEventListener('pointermove', onPointerMove);
  }, [onPointerMove]);

  useEffect(() => () => { window.removeEventListener('pointermove', onPointerMove); }, []);

  const begin = (d: Drag) => {
    drag.current = d;
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp, { once: true });
  };

  const onClipDown = useCallback((e: React.PointerEvent, clip: Clip, part: 'body' | 'l' | 'r') => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const s = useStore.getState();
    const track = s.project.tracks.find((t) => t.id === clip.trackId);
    let ids = s.selection;
    if (e.shiftKey || e.ctrlKey || e.metaKey) ids = ids.includes(clip.id) ? ids.filter((i) => i !== clip.id) : [...ids, clip.id];
    else if (!ids.includes(clip.id) || part !== 'body') ids = [clip.id];
    s.select(ids);
    if (track?.locked) return;
    s.checkpoint(part === 'body' ? 'Mover' : 'Recortar');
    if (part === 'body') {
      const orig = new Map(ids.map((id) => { const c = s.project.clips.find((x) => x.id === id)!; return [id, { start: c.start, trackId: c.trackId }]; }));
      begin({ type: 'move', ids: ids.filter((id) => orig.has(id)), x0: e.clientX, y0: e.clientY, orig, moved: false });
    } else {
      begin({ type: part === 'l' ? 'trimL' : 'trimR', id: clip.id, x0: e.clientX, orig: structuredClone(clip) });
    }
  }, [onPointerMove, onPointerUp]);

  const onScrub = (e: React.PointerEvent) => { seek(timeAt(e.clientX)); begin({ type: 'scrub' }); };

  const onLaneDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    st.select([]);
    seek(timeAt(e.clientX));
    begin({ type: 'scrub' });
  };

  const onDrop = (e: React.DragEvent, track: Track) => {
    const id = e.dataTransfer.getData('neon/asset');
    setDropLane(null);
    if (!id) return;
    e.preventDefault();
    st.addClipFromAsset(id, timeAt(e.clientX), track.id);
  };

  const fitView = () => {
    const sc = scroller.current!;
    st.setZoom((sc.clientWidth - 40) / Math.max(5, duration));
    requestAnimationFrame(() => { sc.scrollLeft = 0; });
  };

  return (
    <section className="timeline">
      <div className="tl-bar">
        <button className="btn icon" title="Dividir (S)" onClick={st.splitAtPlayhead}><Icon n="scissors" /></button>
        <button className="btn icon" title="Duplicar (Ctrl+D)" onClick={st.duplicateSelected} disabled={!selection.length}><Icon n="copy" /></button>
        <button className="btn icon danger" title="Borrar (Supr)" onClick={() => st.deleteSelected()} disabled={!selection.length}><Icon n="trash" /></button>
        <button className="btn icon" title="Borrar y cerrar hueco (Shift+Supr)" onClick={() => st.deleteSelected(true)} disabled={!selection.length}><Icon n="ripple" /></button>
        <div className="sep" />
        <button className={`btn icon ${snap ? 'on' : ''}`} title="Imán (ajustar a bordes y marcas)" onClick={() => st.set('snap', !snap)}><Icon n="magnet" /></button>
        <button className={`btn ${magnet ? 'on' : ''}`} title="Pista principal magnética (sin huecos)" onClick={() => { st.set('magnet', !magnet); if (!magnet) st.compact(); }}><Icon n="ripple" s={14} />Magnética</button>
        <button className="btn icon" title="Marca de ritmo (M)" onClick={st.toggleMarker}><Icon n="marker" /></button>
        <div className="sep" />
        <button className="btn" onClick={() => st.addTrack('video')}><Icon n="plus" s={13} />Vídeo</button>
        <button className="btn" onClick={() => st.addTrack('audio')}><Icon n="plus" s={13} />Audio</button>
        <button className="btn" onClick={() => st.addTrack('text')}><Icon n="plus" s={13} />Texto</button>
        <div style={{ flex: 1 }} />
        <button className="btn icon" title="Ajustar a la vista" onClick={fitView}><Icon n="fit" /></button>
        <button className="btn icon" onClick={() => st.setZoom(zoom / 1.4)}><Icon n="zoomOut" /></button>
        <input className="zoom" type="range" min={Math.log(8)} max={Math.log(800)} step={0.01} value={Math.log(zoom)}
          style={{ '--p': `${((Math.log(zoom) - Math.log(8)) / (Math.log(800) - Math.log(8))) * 100}%` } as React.CSSProperties}
          onChange={(e) => st.setZoom(Math.exp(Number(e.target.value)))} />
        <button className="btn icon" onClick={() => st.setZoom(zoom * 1.4)}><Icon n="zoomIn" /></button>
      </div>
      <div className="tl-main">
        <div className="tl-heads" ref={heads}>
          <div className="ruler-pad" />
          {lanes.map((t) => (
            <div key={t.id} className="thead" style={{ height: LANE_H[t.kind] }}>
              <span className="k" style={{ background: t.kind === 'audio' ? 'var(--audio)' : t.kind === 'text' ? 'var(--text-clip)' : 'var(--neon)' }} />
              <b>{t.name}</b>
              {t.kind !== 'audio' && <button className="btn icon" title="Ocultar" onClick={() => st.patchTrack(t.id, { hidden: !t.hidden })}><Icon n={t.hidden ? 'eyeOff' : 'eye'} s={13} /></button>}
              {t.kind !== 'text' && <button className="btn icon" title="Silenciar" onClick={() => st.patchTrack(t.id, { muted: !t.muted })}><Icon n={t.muted ? 'mute' : 'vol'} s={13} /></button>}
              <button className="btn icon" title="Bloquear" onClick={() => st.patchTrack(t.id, { locked: !t.locked })}><Icon n={t.locked ? 'lock' : 'unlock'} s={13} /></button>
            </div>
          ))}
        </div>
        <div className="tl-scroll" ref={scroller} onScroll={(e) => {
          const el = e.currentTarget;
          setView({ left: el.scrollLeft, width: el.clientWidth });
          if (heads.current) heads.current.scrollTop = el.scrollTop;
        }}>
          <div className="tl-canvas" style={{ width: contentW }}>
            <Ruler scrollLeft={view.left} width={view.width} zoom={zoom} fps={project.fps} onScrub={onScrub} />
            {lanes.map((t) => {
              const clips = project.clips.filter((c) => c.trackId === t.id);
              return (
                <div key={t.id} className={`lane ${dropLane === t.id ? 'drop' : ''}`} style={{ height: LANE_H[t.kind], opacity: t.hidden || t.muted ? 0.45 : 1 }}
                  onPointerDown={onLaneDown}
                  onDragOver={(e) => { if (e.dataTransfer.types.includes('neon/asset')) { e.preventDefault(); setDropLane(t.id); } }}
                  onDragLeave={() => setDropLane(null)}
                  onDrop={(e) => onDrop(e, t)}>
                  {clips.map((c) => {
                    // Virtualización horizontal: sólo clips visibles
                    if ((c.start + c.duration) * zoom < view.left - 200 || c.start * zoom > view.left + view.width + 200) return null;
                    return <ClipView key={c.id} clip={c} asset={c.assetId ? assets[c.assetId] : undefined} zoom={zoom} sel={selection.includes(c.id)} kind={t.kind} onDown={onClipDown} onMenu={onMenu} />;
                  })}
                </div>
              );
            })}
            {snapLine !== null && <div className="snapline" style={{ left: snapLine * zoom }} />}
            <div className="playhead" ref={ph} />
          </div>
        </div>
      </div>
      {menu && <ClipMenu x={menu.x} y={menu.y} clipId={menu.id} onClose={() => setMenu(null)} />}
    </section>
  );
}

