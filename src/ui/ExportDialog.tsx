import { useRef, useState } from 'react';
import { projectDuration } from '../core/defaults';
import { native } from '../core/native';
import { useStore } from '../core/store';
import { Seg } from './controls';
import { Icon } from './icons';

type Res = '720' | '1080' | '1440' | '2160';
const RES: [Res, string][] = [['720', '720p'], ['1080', '1080p'], ['1440', '2K'], ['2160', '4K']];

export function ExportDialog({ onClose }: { onClose(): void }) {
  const p = useStore((s) => s.project);
  const [res, setRes] = useState<Res>('1080');
  const [fps, setFps] = useState(p.fps);
  const [quality, setQuality] = useState<'medium' | 'high' | 'max'>('high');
  const [state, setState] = useState<{ p: number; info: string } | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const ctrl = useRef<AbortController | null>(null);

  // El lado corto manda (1080p vertical = 1080×1920)
  const short = Number(res);
  const ratio = p.width / p.height;
  const W = Math.round(ratio >= 1 ? short * ratio : short), H = Math.round(ratio >= 1 ? short : short / ratio);
  const dur = projectDuration(p);
  const mbps = { medium: 0.06, high: 0.1, max: 0.16 }[quality] * W * H * fps / 1e6;
  const estMB = (mbps * dur) / 8;

  const run = async () => {
    setErr(null);
    let path: string | null = null;
    if (native) {
      const dir = await native.fs.userDir('Exportaciones');
      path = await native.dialog.save({ title: 'Exportar vídeo', defaultPath: `${dir}/${p.name}.mp4`, filters: [{ name: 'MP4', extensions: ['mp4'] }] });
      if (!path) return;
    }
    ctrl.current = new AbortController();
    setState({ p: 0, info: 'Preparando' });
    try {
      const s = useStore.getState();
      if (s.playing) s.setPlaying(false);
      const { exportProject } = await import('../engine/export');
      const blob = await exportProject(s.project, s.assets, { width: W, height: H, fps, quality, path, signal: ctrl.current.signal, onProgress: (v, info) => setState({ p: v, info }) });
      if (blob) {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `${p.name}.mp4`;
        a.click();
      }
      setDone(path ?? 'descargado');
    } catch (e) {
      if ((e as Error).name !== 'AbortError') setErr((e as Error).message);
      setState(null);
    }
  };

  return (
    <div className="scrim" onPointerDown={(e) => { if (e.target === e.currentTarget && !state) onClose(); }}>
      <div className="modal">
        <h2>Exportar</h2>
        <p className="sub">MP4 · H.264 + AAC · {dur.toFixed(1)} s</p>
        {done ? (
          <>
            <div className="note" style={{ marginBottom: 16 }}>Listo: <span className="mono" style={{ wordBreak: 'break-all' }}>{done}</span></div>
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              {native && done !== 'descargado' && <button className="btn ghost" onClick={() => native!.fs.reveal(done)}><Icon n="folder" />Mostrar</button>}
              <button className="btn primary" onClick={onClose}>Cerrar</button>
            </div>
          </>
        ) : state ? (
          <>
            <div className="progress"><i style={{ width: `${state.p * 100}%` }} /></div>
            <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--text-3)' }}>
              <span className="mono">{state.info}</span><span className="mono">{Math.round(state.p * 100)}%</span>
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 18 }}>
              <button className="btn ghost danger" onClick={() => ctrl.current?.abort()}>Cancelar</button>
            </div>
          </>
        ) : (
          <>
            <div className="field"><span className="label">Resolución</span><Seg<Res> value={res} options={RES} onChange={setRes} /></div>
            <div className="field"><span className="label">Frames por segundo</span>
              <Seg value={String(fps)} options={[['24', '24'], ['25', '25'], ['30', '30'], ['50', '50'], ['60', '60']]} onChange={(v) => setFps(Number(v))} />
            </div>
            <div className="field"><span className="label">Calidad</span><Seg<'medium' | 'high' | 'max'> value={quality} options={[['medium', 'Ligera'], ['high', 'Alta'], ['max', 'Máxima']]} onChange={setQuality} /></div>
            <div className="stat"><span>Salida</span><b>{W}×{H} · {fps} fps</b></div>
            <div className="stat" style={{ marginBottom: 18 }}><span>Tamaño estimado</span><b>~{estMB < 1024 ? `${estMB.toFixed(0)} MB` : `${(estMB / 1024).toFixed(1)} GB`}</b></div>
            {err && <div className="note warn" style={{ marginBottom: 14 }}>{err}</div>}
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              <button className="btn ghost" onClick={onClose}>Cancelar</button>
              <button className="btn primary" onClick={run} disabled={dur <= 0}><Icon n="export" s={14} />Exportar</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
