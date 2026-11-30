import { useEffect, useRef, useState } from 'react';
import { ASPECTS, projectDuration, type AspectKey } from '../core/defaults';
import { useStore } from '../core/store';
import { player } from '../engine/player';
import { fmtTime, Meter } from './controls';
import { Handles } from './Handles';
import { Icon } from './icons';

export function seek(t: number) {
  const s = useStore.getState();
  const d = projectDuration(s.project);
  const v = Math.min(Math.max(0, t), d);
  s.setPlayhead(v);
  if (s.playing) player.reanchor(v);
}

function Timecode() {
  const t = useStore((s) => s.playhead);
  const fps = useStore((s) => s.project.fps);
  const d = useStore((s) => projectDuration(s.project));
  return <span className="tc">{fmtTime(t, fps)} <em>/ {fmtTime(d, fps)}</em></span>;
}

export function Preview() {
  const ref = useRef<HTMLCanvasElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const [canvasEl, setCanvasEl] = useState<HTMLCanvasElement | null>(null);
  const playing = useStore((s) => s.playing);
  const w = useStore((s) => s.project.width);
  const h = useStore((s) => s.project.height);
  const st = useStore.getState();

  useEffect(() => {
    player.attach(ref.current!);
    setCanvasEl(ref.current);
    const ro = new ResizeObserver(([e]) => player.resize(e.contentRect.width - 36, e.contentRect.height - 36));
    ro.observe(stage.current!);
    return () => { ro.disconnect(); player.detach(); };
  }, []);
  useEffect(() => { const r = stage.current!.getBoundingClientRect(); player.resize(r.width - 36, r.height - 36); }, [w, h]);

  const aspect = (Object.entries(ASPECTS).find(([, [aw, ah]]) => aw === w && ah === h)?.[0] ?? 'custom') as AspectKey | 'custom';
  const fps = useStore((s) => s.project.fps);

  return (
    <section className="preview">
      <div className="stage" ref={stage}>
        <canvas ref={ref} style={{ aspectRatio: `${w} / ${h}` }} />
        <Handles canvas={canvasEl} />
      </div>
      <div className="transport">
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <select value={aspect} style={{ width: 84 }} onChange={(e) => {
            const [nw, nh] = ASPECTS[e.target.value as AspectKey];
            st.mutate((p) => { p.width = nw; p.height = nh; });
          }}>
            {Object.keys(ASPECTS).map((k) => <option key={k} value={k}>{k}</option>)}
            {aspect === 'custom' && <option value="custom">{w}×{h}</option>}
          </select>
          <select value={fps} style={{ width: 80 }} onChange={(e) => st.mutate((p) => { p.fps = Number(e.target.value); })}>
            {[24, 25, 30, 50, 60].map((f) => <option key={f} value={f}>{f} fps</option>)}
          </select>
          <input type="color" className="color" title="Fondo" value={useStore.getState().project.background}
            onChange={(e) => st.mutate((p) => { p.background = e.target.value; }, false)} onPointerDown={st.checkpoint} />
        </div>
        <div className="center">
          <button className="btn icon" title="Inicio (Home)" onClick={() => seek(0)}><Icon n="prev" /></button>
          <button className="btn icon" title="Frame anterior (←)" onClick={() => seek(st.playhead - 1 / fps)}><Icon n="prev" s={12} /></button>
          <button className={`play ${playing ? 'on' : ''}`} onClick={() => { void player.resumeAudio(); st.setPlaying(!useStore.getState().playing); }} title="Reproducir (Espacio)">
            <Icon n={playing ? 'pause' : 'play'} s={14} />
          </button>
          <button className="btn icon" title="Frame siguiente (→)" onClick={() => seek(st.playhead + 1 / fps)}><Icon n="next" s={12} /></button>
          <button className="btn icon" title="Final (End)" onClick={() => seek(1e9)}><Icon n="next" /></button>
        </div>
        <div style={{ display: 'flex', gap: 12, alignItems: 'center', justifyContent: 'flex-end' }}>
          <Meter analyser={player.analyser} />
          <Timecode />
          <button className="btn icon" title="Pantalla completa" onClick={() => stage.current?.requestFullscreen()}><Icon n="expand" /></button>
        </div>
      </div>
    </section>
  );
}
