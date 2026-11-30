import { useEffect, useReducer, useState } from 'react';
import { isActive, valueAt } from '../core/anim';
import { selectedClip, useStore } from '../core/store';
import type { Clip, Project } from '../core/types';
import { layerSize, visualOrder } from '../engine/scene';

/**
 * Manipulación directa sobre la vista previa: mover, escalar y rotar con el ratón,
 * guías magnéticas al centro, y clic para seleccionar la capa bajo el cursor.
 * Si el clip tiene keyframes, cada gesto crea/actualiza el keyframe del cabezal.
 */

interface Box { cx: number; cy: number; w: number; h: number; rot: number }

function boxOf(c: Clip, p: Project, t: number): Box | null {
  const sz = layerSize.get(c.id);
  if (!sz) return null;
  const local = t - c.start;
  const s = valueAt(c, 'scale', local);
  return {
    cx: p.width / 2 + valueAt(c, 'x', local), cy: p.height / 2 + valueAt(c, 'y', local),
    w: sz.w * s, h: sz.h * s, rot: valueAt(c, 'rotation', local),
  };
}

function hit(b: Box, px: number, py: number) {
  const r = (-b.rot * Math.PI) / 180;
  const dx = px - b.cx, dy = py - b.cy;
  const x = dx * Math.cos(r) - dy * Math.sin(r), y = dx * Math.sin(r) + dy * Math.cos(r);
  return Math.abs(x) <= b.w / 2 && Math.abs(y) <= b.h / 2;
}

export function Handles({ canvas }: { canvas: HTMLCanvasElement | null }) {
  const clip = useStore(selectedClip);
  const project = useStore((s) => s.project);
  const playhead = useStore((s) => s.playhead);
  const playing = useStore((s) => s.playing);
  const [, tick] = useReducer((x: number) => x + 1, 0);
  const [rect, setRect] = useState<{ left: number; top: number; width: number } | null>(null);
  const [guides, setGuides] = useState<{ v: boolean; h: boolean }>({ v: false, h: false });

  useEffect(() => {
    if (!canvas) return;
    const parent = canvas.parentElement!;
    const measure = () => {
      const c = canvas.getBoundingClientRect(), pr = parent.getBoundingClientRect();
      setRect({ left: c.left - pr.left, top: c.top - pr.top, width: c.width });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(canvas);
    ro.observe(parent);
    return () => ro.disconnect();
  }, [canvas, project.width, project.height]);

  // El tamaño de la capa se conoce tras el primer render del frame
  useEffect(() => { const r = requestAnimationFrame(tick); return () => cancelAnimationFrame(r); }, [clip?.id, playhead, project]);

  if (!rect || !canvas) return null;
  const k = rect.width / project.width;
  const st = useStore.getState();
  const toProject = (e: { clientX: number; clientY: number }) => {
    const c = canvas.getBoundingClientRect();
    return { x: (e.clientX - c.left) / k, y: (e.clientY - c.top) / k };
  };

  // Clic en el lienzo: selecciona la capa visible más alta bajo el cursor
  const pick = (e: React.PointerEvent) => {
    const pt = toProject(e);
    const order = visualOrder(project).reverse();
    for (const tr of order) {
      if (tr.locked) continue;
      const hitClip = project.clips.filter((c) => c.trackId === tr.id && c.kind !== 'effect' && isActive(c, playhead)).reverse()
        .find((c) => { const b = boxOf(c, project, playhead); return b && hit(b, pt.x, pt.y); });
      if (hitClip) { st.select([hitClip.id]); return hitClip; }
    }
    st.select([]);
    return null;
  };

  const tr = clip ? project.tracks.find((t) => t.id === clip.trackId) : null;
  const editable = clip && clip.kind !== 'effect' && tr?.kind !== 'audio' && !tr?.locked && isActive(clip, playhead) && !playing;
  const box = editable ? boxOf(clip!, project, playhead) : null;

  const startDrag = (mode: 'move' | 'scale' | 'rotate', c: Clip, e: React.PointerEvent) => {
    e.stopPropagation();
    e.preventDefault();
    st.checkpoint();
    const b0 = boxOf(c, project, playhead)!;
    const p0 = toProject(e);
    const local = playhead - c.start;
    const x0 = valueAt(c, 'x', local), y0 = valueAt(c, 'y', local), s0 = valueAt(c, 'scale', local), r0 = valueAt(c, 'rotation', local);
    const d0 = Math.hypot(p0.x - b0.cx, p0.y - b0.cy) || 1;
    const a0 = Math.atan2(p0.y - b0.cy, p0.x - b0.cx);
    const move = (ev: PointerEvent) => {
      const p = toProject(ev);
      const s = useStore.getState();
      if (mode === 'move') {
        let nx = x0 + (p.x - p0.x), ny = y0 + (p.y - p0.y);
        const snap = 10 / k;
        const v = Math.abs(nx) < snap, h = Math.abs(ny) < snap;
        if (v && !ev.altKey) nx = 0;
        if (h && !ev.altKey) ny = 0;
        setGuides({ v: v && !ev.altKey, h: h && !ev.altKey });
        s.setAnimated(c.id, 'x', Math.round(nx));
        s.setAnimated(c.id, 'y', Math.round(ny));
      } else if (mode === 'scale') {
        const d = Math.hypot(p.x - b0.cx, p.y - b0.cy);
        s.setAnimated(c.id, 'scale', Math.max(0.02, Math.round(s0 * (d / d0) * 1000) / 1000));
      } else {
        let r = r0 + ((Math.atan2(p.y - b0.cy, p.x - b0.cx) - a0) * 180) / Math.PI;
        if (ev.shiftKey) r = Math.round(r / 15) * 15;
        else if (Math.abs(r % 90) < 3 || Math.abs(r % 90) > 87) r = Math.round(r / 90) * 90;
        s.setAnimated(c.id, 'rotation', Math.round(r * 10) / 10);
      }
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', () => { window.removeEventListener('pointermove', move); setGuides({ v: false, h: false }); }, { once: true });
  };

  const W = project.width * k, H = project.height * k;
  return (
    <div className="overlay">
      <svg style={{ left: rect.left, top: rect.top, width: W, height: H }} viewBox={`0 0 ${W} ${H}`}>
        <rect x={0} y={0} width={W} height={H} fill="transparent" style={{ pointerEvents: playing ? 'none' : 'all' }}
          onPointerDown={(e) => { const c = pick(e); if (c && c.kind !== 'effect') startDrag('move', c, e); }} />
        {guides.v && <line x1={W / 2} x2={W / 2} y1={0} y2={H} stroke="var(--neon-2)" strokeWidth={1} strokeDasharray="4 4" />}
        {guides.h && <line x1={0} x2={W} y1={H / 2} y2={H / 2} stroke="var(--neon-2)" strokeWidth={1} strokeDasharray="4 4" />}
        {box && (
          <g transform={`translate(${box.cx * k} ${box.cy * k}) rotate(${box.rot})`}>
            <rect className="box" x={(-box.w * k) / 2} y={(-box.h * k) / 2} width={box.w * k} height={box.h * k}
              fill="transparent" stroke="var(--neon)" strokeWidth={1.5} style={{ filter: 'drop-shadow(0 0 3px var(--neon))' }}
              onPointerDown={(e) => startDrag('move', clip!, e)} />
            <line x1={0} x2={0} y1={(-box.h * k) / 2} y2={(-box.h * k) / 2 - 22} stroke="var(--neon)" strokeWidth={1.2} />
            <circle className="rot" cx={0} cy={(-box.h * k) / 2 - 26} r={6} fill="var(--bg)" stroke="var(--neon)" strokeWidth={1.5} onPointerDown={(e) => startDrag('rotate', clip!, e)} />
            {[[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([sx, sy]) => (
              <rect key={`${sx}${sy}`} className="handle" x={(sx * box.w * k) / 2 - 5} y={(sy * box.h * k) / 2 - 5} width={10} height={10} rx={2.5}
                fill="#fff" stroke="var(--neon)" strokeWidth={1.5} onPointerDown={(e) => startDrag('scale', clip!, e)} />
            ))}
          </g>
        )}
      </svg>
    </div>
  );
}
