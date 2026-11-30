import { useEffect, useState } from 'react';
import { FILTERS } from '../core/filters';
import { importFiles, importPaths } from '../core/media';
import { native } from '../core/native';
import { EFFECT_NAMES, selectedClip, useStore, type Panel } from '../core/store';
import type { EffectType, ShapeType, TextAnim, TransitionType, XfadeType } from '../core/types';
import { importLutFile } from '../engine/tools';
import { Icon } from './icons';
import { voiceOver } from './project';

const TABS: [Panel, string, string][] = [
  ['media', 'Medios', 'film'], ['text', 'Texto', 'text'], ['elements', 'Elementos', 'shapes'], ['effects', 'Efectos', 'fx'],
  ['audio', 'Audio', 'music'], ['filters', 'Filtros', 'palette'], ['transitions', 'Transic.', 'transition'],
];

export const TRANSITIONS: [TransitionType, string][] = [['fade', 'Fundido'], ['zoom', 'Zoom'], ['slide', 'Deslizar'], ['spin', 'Giro'], ['glitch', 'Glitch'], ['flash', 'Flash'], ['blur', 'Desenfoque']];
export const XFADES: [XfadeType, string][] = [['dissolve', 'Disolver'], ['dip', 'A negro'], ['push', 'Empujar'], ['wipe', 'Barrido'], ['zoom', 'Zoom'], ['spin', 'Giro'], ['glitch', 'Glitch'], ['flash', 'Flash'], ['blur', 'Desenfoque']];

const TEXT_PRESETS: { name: string; anim: TextAnim; patch: Record<string, unknown> }[] = [
  { name: 'Neón', anim: 'flicker', patch: { glow: 0.9, color: '#ffffff', weight: 700 } },
  { name: 'Título', anim: 'rise', patch: { glow: 0, size: 140, weight: 800, tracking: -2, shadow: 0.6 } },
  { name: 'Subtítulo', anim: 'fade', patch: { glow: 0, size: 56, weight: 550, box: true, y: 380 } },
  { name: 'Máquina', anim: 'type', patch: { glow: 0.3, font: 'JetBrains Mono Variable', size: 64, weight: 500 } },
  { name: 'Pop', anim: 'pop', patch: { glow: 0.2, size: 110, weight: 800, stroke: 4 } },
  { name: 'Minimal', anim: 'fade', patch: { glow: 0, size: 42, weight: 400, tracking: 12 } },
];

const SHAPES: [ShapeType, string, string][] = [
  ['rect', 'Rectángulo', 'M3 4h10v8H3z'], ['ellipse', 'Elipse', 'M8 13a5 5 0 1 0 0-10 5 5 0 0 0 0 10z'], ['triangle', 'Triángulo', 'M8 3l5.5 9.5h-11z'],
  ['line', 'Línea', 'M2.5 8h11'], ['star', 'Estrella', 'M8 2l1.8 3.8 4.2.5-3.1 2.9.8 4.1L8 11.3l-3.7 2 .8-4.1L2 6.3l4.2-.5z'], ['heart', 'Corazón', 'M8 13.5S2.5 10 2.5 6.2A2.7 2.7 0 0 1 8 5a2.7 2.7 0 0 1 5.5 1.2C13.5 10 8 13.5 8 13.5z'],
];
const STICKERS = ['🔥', '⚡', '💯', '✨', '🚀', '💎', '👑', '🎯', '💥', '❤️', '😎', '🤯', '👀', '✅', '❌', '⭐', '🎬', '🎧', '📱', '💻', '🤖', '🧠', '👉', '👆'];
const EFFECTS: [EffectType, string][] = (Object.keys(EFFECT_NAMES) as EffectType[]).map((k) => [k, EFFECT_NAMES[k]]);
const EFFECT_SWATCH: Partial<Record<EffectType, string>> = {
  shake: '#ff8a3d', rgb: '#ff2bd6', glitch: '#00f0ff', vhs: '#8a7ea8', pulse: '#b6ff2e', pixel: '#6dff6a', mirror: '#7fd4ff', kaleido: '#ffb02e',
  grain: '#9a9aa8', bloom: '#fff3b0', strobe: '#ffffff', wave: '#00b3ff', bulge: '#ff6a8b', blur: '#5c5c6a', bw: '#cccccc', adjust: '#00f0ff',
};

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
      <button className="btn ghost wide" onClick={add}><Icon n="plus" />Importar medios</button>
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
      <button className="btn ghost wide" onClick={() => st.addTextClip()}><Icon n="text" />Texto en el cabezal</button>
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

function Elements() {
  const st = useStore.getState();
  return (
    <div style={{ display: 'grid', gap: 12 }}>
      <span className="label">Formas</span>
      <div className="tiles three">
        {SHAPES.map(([k, l, d]) => (
          <button key={k} className="tile center" onClick={() => st.addShape(k)} title={l}>
            <svg width="30" height="30" viewBox="0 0 16 16" fill="none" stroke="var(--neon)" strokeWidth="1.3" strokeLinejoin="round" style={{ filter: 'drop-shadow(0 0 4px var(--neon))' }}><path d={d} /></svg>
            <small>{l}</small>
          </button>
        ))}
      </div>
      <span className="label">Stickers</span>
      <div className="stickers">
        {STICKERS.map((e) => <button key={e} onClick={() => st.addSticker(e)}>{e}</button>)}
      </div>
    </div>
  );
}

function Effects() {
  const st = useStore.getState();
  return (
    <div style={{ display: 'grid', gap: 12 }}>
      <p className="note">Los efectos son capas: afectan a todo lo que hay debajo durante su duración. Recórtalos y muévelos como cualquier clip.</p>
      <div className="tiles">
        {EFFECTS.map(([k, l]) => (
          <button key={k} className="tile" onClick={() => st.addEffect(k)}>
            <div className="sw" style={{ background: `radial-gradient(circle at 30% 30%, ${EFFECT_SWATCH[k]}, #050507 75%)` }} />
            <span>{l}</span>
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
      <button className={`btn ghost wide ${rec ? 'on' : ''}`} style={{ height: 40 }}
        onClick={async () => {
          try {
            if (rec) { await voiceOver.stop(); setRec(false); }
            else { await voiceOver.start(); setRec(true); setT(0); if (!st.playing) st.setPlaying(true); }
          } catch (e) { st.notify(`Micrófono: ${(e as Error).message}`, 'error'); setRec(false); }
        }}>
        {rec ? <><span className="rec-dot" />Detener · <span className="mono">{t.toFixed(1)}s</span></> : <><Icon n="mic" />Grabar voz en off</>}
      </button>
      <p className="note">La voz se graba desde el cabezal mientras se reproduce el vídeo, y se coloca sola en una pista de audio.</p>
      <span className="label">Ritmo</span>
      <button className="btn ghost" onClick={st.toggleMarker}><Icon n="marker" />Marca en el cabezal <kbd>M</kbd></button>
      <p className="note">Selecciona una canción y pulsa <b>Detectar ritmo</b> en el inspector para marcar los golpes automáticamente. Los clips se imantan a las marcas.</p>
    </div>
  );
}

function Filters() {
  const clip = useStore(selectedClip);
  const luts = useStore((s) => s.project.luts);
  const st = useStore.getState();
  const usable = clip && (clip.kind === 'media' || clip.effect?.type === 'adjust');
  return (
    <div style={{ display: 'grid', gap: 12 }}>
      {!usable ? <div className="empty">Selecciona un clip de vídeo, imagen o una capa de Ajuste</div> : (
        <div className="tiles">
          {FILTERS.map((f) => (
            <button key={f.id} className={`tile ${clip.filter === f.id ? 'on' : ''}`} onClick={() => st.updateClip(clip.id, (c) => { c.filter = f.id; })}>
              <div className="sw" style={{ background: `linear-gradient(135deg, ${f.swatch}, #050507)` }} />
              <span>{f.name}</span>
            </button>
          ))}
        </div>
      )}
      <span className="label">LUT 3D</span>
      <button className="btn ghost wide" onClick={importLutFile}><Icon n="upload" />Importar LUT (.cube)</button>
      {luts.length > 0 && (
        <div className="chips">
          {luts.map((l) => (
            <button key={l.id} className={`chip ${clip?.lut?.id === l.id ? 'on' : ''}`} disabled={!usable}
              onClick={() => clip && st.updateClip(clip.id, (c) => { c.lut = c.lut?.id === l.id ? null : { id: l.id, amount: 1 }; })}>{l.name}</button>
          ))}
        </div>
      )}
    </div>
  );
}

function Transitions() {
  const clip = useStore(selectedClip);
  const prev = useStore((s) => {
    const c = selectedClip(s);
    return c ? s.project.clips.find((x) => x.trackId === c.trackId && x.id !== c.id && Math.abs(x.start + x.duration - c.start) < 0.02) ?? null : null;
  });
  const st = useStore.getState();
  if (!clip) return <div className="empty">Selecciona un clip</div>;
  return (
    <div style={{ display: 'grid', gap: 14 }}>
      <div style={{ display: 'grid', gap: 8 }}>
        <span className="label">Entre clips</span>
        {prev ? (
          <div className="chips">
            <button className={`chip ${clip.xfade.type === 'none' ? 'on' : ''}`} onClick={() => st.updateClip(clip.id, (c) => { c.xfade.type = 'none'; })}>Corte</button>
            {XFADES.map(([v, l]) => (
              <button key={v} className={`chip ${clip.xfade.type === v ? 'on' : ''}`} onClick={() => st.updateClip(clip.id, (c) => { c.xfade.type = v; })}>{l}</button>
            ))}
          </div>
        ) : <p className="note">Pega este clip a otro en la misma pista para transicionar entre ambos.</p>}
      </div>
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
    </div>
  );
}

export function Library() {
  const panel = useStore((s) => s.panel);
  const title = TABS.find((t) => t[0] === panel)?.[1];
  return (
    <aside className="panel library">
      <nav className="rail">
        {TABS.map(([k, l, ic]) => (
          <button key={k} className={panel === k ? 'on' : ''} onClick={() => useStore.getState().set('panel', k)} title={l}>
            <Icon n={ic} s={17} /><span>{l}</span>
          </button>
        ))}
      </nav>
      <div className="panel" style={{ minWidth: 0 }}>
        <div className="panel-head"><span className="label" style={{ paddingLeft: 4 }}>{title === 'Transic.' ? 'Transiciones' : title}</span></div>
        <div className="panel-body">
          {panel === 'media' && <Media />}
          {panel === 'text' && <Text />}
          {panel === 'elements' && <Elements />}
          {panel === 'effects' && <Effects />}
          {panel === 'audio' && <Audio />}
          {panel === 'filters' && <Filters />}
          {panel === 'transitions' && <Transitions />}
        </div>
      </div>
    </aside>
  );
}
