import { useEffect, useState } from 'react';
import { FILTERS } from '../core/filters';
import { importFiles, importPaths } from '../core/media';
import { native } from '../core/native';
import { selectedClip, useStore, type Panel } from '../core/store';
import type { TextAnim, TransitionType } from '../core/types';
import { Icon } from './icons';
import { voiceOver } from './project';

const TABS: [Panel, string][] = [['media', 'Medios'], ['text', 'Texto'], ['audio', 'Audio'], ['filters', 'Filtros'], ['transitions', 'Transiciones']];

export const TRANSITIONS: [TransitionType, string][] = [['fade', 'Fundido'], ['zoom', 'Zoom'], ['slide', 'Deslizar'], ['spin', 'Giro'], ['glitch', 'Glitch'], ['flash', 'Flash'], ['blur', 'Desenfoque']];

const TEXT_PRESETS: { name: string; anim: TextAnim; patch: Record<string, unknown> }[] = [
  { name: 'Neón', anim: 'flicker', patch: { glow: 0.9, color: '#ffffff', weight: 700 } },
  { name: 'Título', anim: 'rise', patch: { glow: 0, size: 140, weight: 800, tracking: -2 } },
  { name: 'Subtítulo', anim: 'fade', patch: { glow: 0, size: 56, weight: 550, box: true, y: 380 } },
  { name: 'Máquina', anim: 'type', patch: { glow: 0.3, font: 'JetBrains Mono Variable', size: 64, weight: 500 } },
  { name: 'Pop', anim: 'pop', patch: { glow: 0.2, size: 110, weight: 800, stroke: 4 } },
  { name: 'Minimal', anim: 'fade', patch: { glow: 0, size: 42, weight: 400, tracking: 12 } },
];

function Media() {
  const assets = useStore((s) => s.assets);
  const [drag, setDrag] = useState(false);
  const list = Object.values(assets);
  const add = async () => {
    if (native) await importPaths(await native.dialog.openMedia());
    else {
      const i = document.createElement('input');
      i.type = 'file'; i.multiple = true; i.accept = 'video/*,audio/*,image/*';
      i.onchange = () => i.files && importFiles([...i.files]);
      i.click();
    }
  };
  return (
    <div
      onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDrag(true); } }}
      onDragLeave={() => setDrag(false)}
      onDrop={(e) => { e.preventDefault(); setDrag(false); void importFiles([...e.dataTransfer.files]); }}
      style={{ display: 'grid', gap: 12 }}
    >
      <button className="btn ghost" style={{ width: '100%', justifyContent: 'center', height: 34 }} onClick={add}><Icon n="plus" />Importar medios</button>
      {list.length === 0 ? (
        <div className={`empty ${drag ? 'drag' : ''}`}><Icon n="film" s={22} /><span>Arrastra vídeo, audio o imágenes</span></div>
      ) : (
        <div className="grid">
          {list.map((a) => (
            <div
              key={a.id} className={`asset ${a.kind === 'audio' ? 'audio' : ''}`} draggable
              onDragStart={(e) => { e.dataTransfer.setData('neon/asset', a.id); e.dataTransfer.effectAllowed = 'copy'; }}
              onDoubleClick={() => useStore.getState().addClipFromAsset(a.id)}
              title={a.name}
            >
              {a.kind === 'audio' ? <Icon n="music" s={26} /> : a.thumbs[Math.floor(a.thumbs.length / 2)] ? <img src={a.thumbs[Math.floor(a.thumbs.length / 2)]} alt="" /> : null}
              <div className="meta"><span>{a.name}</span>{a.kind !== 'image' && <span className="mono">{a.duration.toFixed(1)}s</span>}</div>
              <button className="add" onClick={() => useStore.getState().addClipFromAsset(a.id)} title="Añadir a la línea de tiempo"><Icon n="plus" s={12} /></button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function Text() {
  const st = useStore.getState();
  return (
    <div style={{ display: 'grid', gap: 12 }}>
      <button className="btn ghost" style={{ width: '100%', justifyContent: 'center', height: 34 }} onClick={() => st.addTextClip()}><Icon n="text" />Texto en el cabezal</button>
      <span className="label">Estilos</span>
      <div className="tiles">
        {TEXT_PRESETS.map((p) => (
          <button key={p.name} className="tile" onClick={() => {
            const id = st.addTextClip();
            st.updateClip(id, (c) => {
              const { y, ...rest } = p.patch as { y?: number };
              Object.assign(c.text!, rest, { anim: p.anim, content: p.name.toUpperCase() });
              if (typeof y === 'number') c.transform.y = y;
            }, false);
          }}>
            <b style={{ fontSize: 15, fontWeight: (p.patch.weight as number) ?? 600, textShadow: (p.patch.glow as number) > 0.5 ? '0 0 12px var(--neon)' : 'none' }}>{p.name}</b>
            <small>{p.anim}</small>
          </button>
        ))}
      </div>
    </div>
  );
}

function Audio() {
  const [rec, setRec] = useState(voiceOver.active);
  const [t, setT] = useState(0);
  useEffect(() => {
    if (!rec) return;
    const s = performance.now();
    const i = setInterval(() => setT((performance.now() - s) / 1000), 100);
    return () => clearInterval(i);
  }, [rec]);
  const st = useStore.getState();
  return (
    <div style={{ display: 'grid', gap: 12 }}>
      <button className={`btn ghost ${rec ? 'on' : ''}`} style={{ width: '100%', justifyContent: 'center', height: 40 }}
        onClick={async () => {
          try {
            if (rec) { await voiceOver.stop(); setRec(false); }
            else { await voiceOver.start(); setRec(true); setT(0); if (!st.playing) st.setPlaying(true); }
          } catch (e) { st.notify(`Micrófono: ${(e as Error).message}`, 'error'); setRec(false); }
        }}>
        {rec ? <><span className="rec-dot" />Detener · <span className="mono">{t.toFixed(1)}s</span></> : <><Icon n="mic" />Grabar voz en off</>}
      </button>
      <p className="note">La voz se graba desde el cabezal mientras se reproduce el vídeo, y se coloca sola en la pista de voz.</p>
      <span className="label">Ritmo</span>
      <button className="btn ghost" onClick={st.toggleMarker}><Icon n="marker" />Marca de ritmo en el cabezal <kbd>M</kbd></button>
      <p className="note">Pulsa <kbd>M</kbd> mientras suena la música para marcar los golpes. Los clips se imantan a las marcas.</p>
    </div>
  );
}

function Filters() {
  const clip = useStore(selectedClip);
  const st = useStore.getState();
  if (!clip || clip.kind !== 'media') return <div className="empty">Selecciona un clip de vídeo o imagen</div>;
  return (
    <div className="tiles">
      {FILTERS.map((f) => (
        <button key={f.id} className={`tile ${clip.filter === f.id ? 'on' : ''}`} onClick={() => st.updateClip(clip.id, (c) => { c.filter = f.id; })}>
          <div className="sw" style={{ background: `linear-gradient(135deg, ${f.swatch}, #050507)` }} />
          <span>{f.name}</span>
        </button>
      ))}
    </div>
  );
}

function Transitions() {
  const clip = useStore(selectedClip);
  const st = useStore.getState();
  if (!clip) return <div className="empty">Selecciona un clip</div>;
  return (
    <div style={{ display: 'grid', gap: 14 }}>
      {(['tIn', 'tOut'] as const).map((k) => (
        <div key={k} style={{ display: 'grid', gap: 8 }}>
          <span className="label">{k === 'tIn' ? 'Entrada' : 'Salida'}</span>
          <div className="chips">
            <button className={`chip ${clip[k].type === 'none' ? 'on' : ''}`} onClick={() => st.updateClip(clip.id, (c) => { c[k].type = 'none'; })}>Ninguna</button>
            {TRANSITIONS.map(([v, l]) => (
              <button key={v} className={`chip ${clip[k].type === v ? 'on' : ''}`} onClick={() => st.updateClip(clip.id, (c) => { c[k].type = v; })}>{l}</button>
            ))}
          </div>
        </div>
      ))}
      <p className="note">Para un fundido cruzado, solapa dos clips en pistas distintas con Fundido de salida y de entrada.</p>
    </div>
  );
}

export function Library() {
  const panel = useStore((s) => s.panel);
  return (
    <aside className="panel">
      <div className="panel-head">
        <div className="tabs">{TABS.map(([k, l]) => <button key={k} className={panel === k ? 'on' : ''} onClick={() => useStore.getState().set('panel', k)}>{l}</button>)}</div>
      </div>
      <div className="panel-body">
        {panel === 'media' && <Media />}
        {panel === 'text' && <Text />}
        {panel === 'audio' && <Audio />}
        {panel === 'filters' && <Filters />}
        {panel === 'transitions' && <Transitions />}
      </div>
    </aside>
  );
}
