import { selectedClip, useStore } from '../core/store';
import type { Adjust, BlendMode, Clip, TextAnim, TextStyle } from '../core/types';
import { AnimSlider, Section, Seg, Slider, Switch } from './controls';
import { Icon } from './icons';
import { TRANSITIONS } from './Library';

const ADJ: [keyof Adjust, string, number, number][] = [
  ['brightness', 'Brillo', -1, 1], ['contrast', 'Contraste', -1, 1], ['saturation', 'Saturación', -1, 1],
  ['temperature', 'Temperatura', -1, 1], ['tint', 'Tinte', -1, 1], ['hue', 'Tono', -1, 1],
  ['fade', 'Desvanecer', 0, 1], ['vignette', 'Viñeta', 0, 1], ['sharpen', 'Nitidez', 0, 1],
];

const hexToRgb = (h: string): [number, number, number] => { const n = parseInt(h.slice(1), 16); return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255]; };
const rgbToHex = (c: [number, number, number]) => '#' + c.map((v) => Math.round(v * 255).toString(16).padStart(2, '0')).join('');

function Upd({ clip }: { clip: Clip }) {
  const st = useStore.getState();
  const up = (fn: (c: Clip) => void, h = false) => st.updateClip(clip.id, fn, h);
  const asset = useStore((s) => (clip.assetId ? s.assets[clip.assetId] : undefined));
  const isVisual = clip.kind === 'text' || asset?.kind !== 'audio';
  const hasAudio = clip.kind === 'media' && asset?.hasAudio;
  const maxSpeed = 16;

  return (
    <>
      {clip.kind === 'text' && clip.text && <TextSection clip={clip} />}

      {isVisual && (
        <Section title="Transformar" right={<button className="btn icon" title="Restablecer" onClick={() => st.updateClip(clip.id, (c) => { c.transform = { ...c.transform, x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 }; for (const k of ['x', 'y', 'scale', 'rotation', 'opacity'] as const) delete c.kf[k]; })}><Icon n="reset" s={13} /></button>}>
          <AnimSlider clip={clip} prop="x" label="Posición X" min={-2000} max={2000} step={1} format={(v) => v.toFixed(0)} />
          <AnimSlider clip={clip} prop="y" label="Posición Y" min={-2000} max={2000} step={1} format={(v) => v.toFixed(0)} />
          <AnimSlider clip={clip} prop="scale" label="Escala" min={0.05} max={5} step={0.01} format={(v) => `${Math.round(v * 100)}%`} parse={(s) => parseFloat(s) / 100} />
          <AnimSlider clip={clip} prop="rotation" label="Rotación" min={-360} max={360} step={0.5} format={(v) => `${v.toFixed(0)}°`} parse={parseFloat} />
          <AnimSlider clip={clip} prop="opacity" label="Opacidad" min={0} max={1} step={0.01} format={(v) => `${Math.round(v * 100)}%`} parse={(s) => parseFloat(s) / 100} />
          <div className="row two" style={{ marginTop: 6 }}>
            <span>Fusión</span>
            <Seg<BlendMode> value={clip.blend} options={[['normal', 'Normal'], ['screen', 'Trama'], ['add', 'Sumar'], ['multiply', 'Multipl.']]} onChange={(v) => up((c) => { c.blend = v; }, true)} />
          </div>
          <div className="row two"><span>Espejo</span><Switch on={clip.transform.flipX} onChange={(v) => up((c) => { c.transform.flipX = v; }, true)} /></div>
        </Section>
      )}

      {clip.kind === 'media' && asset?.kind !== 'image' && (
        <Section title="Velocidad">
          <Slider label="Velocidad" value={clip.speed} min={0.1} max={maxSpeed} step={0.05} format={(v) => `${v.toFixed(2)}×`} parse={parseFloat}
            onStart={st.checkpoint}
            onChange={(v) => {
              const a = asset!;
              up((c) => {
                // Mantiene el punto de entrada; ajusta la duración en la timeline al material disponible
                const srcSpan = c.duration * c.speed;
                const maxSpan = Math.max(0.05, a.duration - c.in);
                c.speed = v;
                c.duration = Math.min(srcSpan, maxSpan) / v;
              });
            }} />
          <div className="chips" style={{ marginTop: 6 }}>
            {[0.25, 0.5, 1, 1.5, 2, 4].map((v) => (
              <button key={v} className={`chip ${Math.abs(clip.speed - v) < 0.001 ? 'on' : ''}`}
                onClick={() => up((c) => { const span = c.duration * c.speed; c.speed = v; c.duration = Math.min(span, asset!.duration - c.in) / v; }, true)}>{v}×</button>
            ))}
          </div>
        </Section>
      )}

      {hasAudio && (
        <Section title="Audio">
          <AnimSlider clip={clip} prop="volume" label="Volumen" min={0} max={2} step={0.01} format={(v) => `${Math.round(v * 100)}%`} parse={(s) => parseFloat(s) / 100} />
          <Slider label="Entrada" value={clip.fadeIn} min={0} max={Math.min(10, clip.duration)} step={0.05} format={(v) => `${v.toFixed(1)}s`} parse={parseFloat} onStart={st.checkpoint} onChange={(v) => up((c) => { c.fadeIn = v; })} />
          <Slider label="Salida" value={clip.fadeOut} min={0} max={Math.min(10, clip.duration)} step={0.05} format={(v) => `${v.toFixed(1)}s`} parse={parseFloat} onStart={st.checkpoint} onChange={(v) => up((c) => { c.fadeOut = v; })} />
        </Section>
      )}

      {clip.kind === 'media' && asset?.kind !== 'audio' && (
        <>
          <Section title="Color" right={<button className="btn icon" title="Restablecer" onClick={() => st.updateClip(clip.id, (c) => { for (const [k] of ADJ) c.adjust[k] = 0; })}><Icon n="reset" s={13} /></button>}>
            {clip.filter !== 'none' && <Slider label="Filtro" value={clip.filterAmount} min={0} max={1} format={(v) => `${Math.round(v * 100)}%`} parse={(s) => parseFloat(s) / 100} onStart={st.checkpoint} onChange={(v) => up((c) => { c.filterAmount = v; })} />}
            {ADJ.map(([k, l, min, max]) => (
              <Slider key={k} label={l} value={clip.adjust[k]} min={min} max={max} format={(v) => (v * 100).toFixed(0)} parse={(s) => parseFloat(s) / 100}
                onStart={st.checkpoint} onChange={(v) => up((c) => { c.adjust[k] = v; })} />
            ))}
          </Section>
          <Section title="Croma" right={<Switch on={clip.chroma.enabled} onChange={(v) => up((c) => { c.chroma.enabled = v; }, true)} />}>
            {clip.chroma.enabled && (
              <>
                <div className="row two">
                  <span>Color clave</span>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <input type="color" className="color" value={rgbToHex(clip.chroma.color)} onPointerDown={st.checkpoint} onChange={(e) => up((c) => { c.chroma.color = hexToRgb(e.target.value); })} />
                    <button className="chip" onClick={() => up((c) => { c.chroma.color = [0, 1, 0]; }, true)}>Verde</button>
                    <button className="chip" onClick={() => up((c) => { c.chroma.color = [0, 0.28, 1]; }, true)}>Azul</button>
                  </div>
                </div>
                <Slider label="Similitud" value={clip.chroma.similarity} min={0} max={1} onStart={st.checkpoint} onChange={(v) => up((c) => { c.chroma.similarity = v; })} />
                <Slider label="Suavizado" value={clip.chroma.smoothness} min={0} max={1} onStart={st.checkpoint} onChange={(v) => up((c) => { c.chroma.smoothness = v; })} />
                <Slider label="Derrame" value={clip.chroma.spill} min={0} max={1} onStart={st.checkpoint} onChange={(v) => up((c) => { c.chroma.spill = v; })} />
              </>
            )}
          </Section>
        </>
      )}

      {isVisual && (
        <Section title="Transiciones">
          {(['tIn', 'tOut'] as const).map((k) => (
            <div key={k} style={{ display: 'grid', gap: 6, marginBottom: 8 }}>
              <div className="row two">
                <span>{k === 'tIn' ? 'Entrada' : 'Salida'}</span>
                <select value={clip[k].type} onChange={(e) => up((c) => { c[k].type = e.target.value as Clip['tIn']['type']; }, true)}>
                  <option value="none">Ninguna</option>
                  {TRANSITIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </select>
              </div>
              {clip[k].type !== 'none' && (
                <Slider label="Duración" value={clip[k].duration} min={0.1} max={Math.max(0.2, Math.min(4, clip.duration))} step={0.05} format={(v) => `${v.toFixed(2)}s`} parse={parseFloat}
                  onStart={st.checkpoint} onChange={(v) => up((c) => { c[k].duration = v; })} />
              )}
            </div>
          ))}
        </Section>
      )}
    </>
  );
}

const FONTS = ['Geist Variable', 'JetBrains Mono Variable', 'Georgia', 'Impact', 'Arial Black', 'Courier New'];
const ANIMS: [TextAnim, string][] = [['none', 'Ninguna'], ['fade', 'Fundido'], ['pop', 'Pop'], ['rise', 'Subir'], ['type', 'Máquina'], ['flicker', 'Neón']];

function TextSection({ clip }: { clip: Clip }) {
  const st = useStore.getState();
  const t = clip.text!;
  const set = <K extends keyof TextStyle>(k: K, v: TextStyle[K], h = false) => st.updateClip(clip.id, (c) => { c.text![k] = v; }, h);
  return (
    <Section title="Texto">
      <textarea className="text-in" value={t.content} onFocus={st.checkpoint} onChange={(e) => set('content', e.target.value)} onKeyDown={(e) => e.stopPropagation()} />
      <div style={{ height: 8 }} />
      <div className="row two"><span>Fuente</span>
        <select value={t.font} onChange={(e) => set('font', e.target.value, true)}>{FONTS.map((f) => <option key={f} value={f}>{f.replace(' Variable', '')}</option>)}</select>
      </div>
      <Slider label="Tamaño" value={t.size} min={12} max={400} step={1} format={(v) => v.toFixed(0)} onStart={st.checkpoint} onChange={(v) => set('size', v)} />
      <Slider label="Peso" value={t.weight} min={100} max={900} step={50} format={(v) => v.toFixed(0)} onStart={st.checkpoint} onChange={(v) => set('weight', v)} />
      <Slider label="Espaciado" value={t.tracking} min={-20} max={60} step={0.5} format={(v) => v.toFixed(1)} onStart={st.checkpoint} onChange={(v) => set('tracking', v)} />
      <div className="row two"><span>Color</span>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <input type="color" className="color" value={t.color} onPointerDown={st.checkpoint} onChange={(e) => set('color', e.target.value)} />
          <div style={{ flex: 1 }}><Seg value={t.align} options={[['left', 'Izq.'], ['center', 'Centro'], ['right', 'Der.']]} onChange={(v) => set('align', v, true)} /></div>
        </div>
      </div>
      <Slider label="Brillo neón" value={t.glow} min={0} max={1.5} format={(v) => `${Math.round(v * 100)}%`} onStart={st.checkpoint} onChange={(v) => set('glow', v)} />
      <div className="row two"><span>Color neón</span><input type="color" className="color" value={t.glowColor} onPointerDown={st.checkpoint} onChange={(e) => set('glowColor', e.target.value)} /></div>
      <Slider label="Contorno" value={t.stroke} min={0} max={20} step={0.5} format={(v) => v.toFixed(1)} onStart={st.checkpoint} onChange={(v) => set('stroke', v)} />
      {t.stroke > 0 && <div className="row two"><span>Color borde</span><input type="color" className="color" value={t.strokeColor} onPointerDown={st.checkpoint} onChange={(e) => set('strokeColor', e.target.value)} /></div>}
      <div className="row two"><span>Caja</span><Switch on={t.box} onChange={(v) => set('box', v, true)} /></div>
      <div className="row two"><span>Animación</span>
        <select value={t.anim} onChange={(e) => set('anim', e.target.value as TextAnim, true)}>{ANIMS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
      </div>
      {t.anim !== 'none' && <Slider label="Duración" value={t.animDur} min={0.1} max={4} step={0.05} format={(v) => `${v.toFixed(2)}s`} onStart={st.checkpoint} onChange={(v) => set('animDur', v)} />}
    </Section>
  );
}

function ProjectInfo() {
  const p = useStore((s) => s.project);
  const n = useStore((s) => Object.keys(s.assets).length);
  return (
    <div className="panel-body" style={{ display: 'grid', gap: 14, alignContent: 'start' }}>
      <div className="empty" style={{ padding: '22px 12px' }}><Icon n="sparkle" s={20} />Selecciona un clip para editarlo</div>
      <div>
        <div className="stat"><span>Resolución</span><b>{p.width}×{p.height}</b></div>
        <div className="stat"><span>Frames por segundo</span><b>{p.fps}</b></div>
        <div className="stat"><span>Clips</span><b>{p.clips.length}</b></div>
        <div className="stat"><span>Medios</span><b>{n}</b></div>
        <div className="stat"><span>Marcas de ritmo</span><b>{p.markers.length}</b></div>
      </div>
      <div style={{ display: 'grid', gap: 6, color: 'var(--text-3)' }}>
        <span className="label">Atajos</span>
        {[['Espacio', 'Reproducir'], ['S', 'Dividir'], ['Supr', 'Borrar'], ['Shift+Supr', 'Borrar y cerrar hueco'], ['Ctrl+D', 'Duplicar'], ['K', 'Keyframe'], ['M', 'Marca'], ['← →', 'Frame'], ['Ctrl+rueda', 'Zoom']].map(([k, d]) => (
          <div key={k} style={{ display: 'flex', justifyContent: 'space-between' }}><span>{d}</span><kbd>{k}</kbd></div>
        ))}
      </div>
    </div>
  );
}

export function Inspector() {
  const clip = useStore(selectedClip);
  const multi = useStore((s) => s.selection.length > 1);
  return (
    <aside className="panel">
      <div className="panel-head"><span className="label" style={{ paddingLeft: 4 }}>{clip ? (clip.label ?? 'Clip') : multi ? 'Selección múltiple' : 'Proyecto'}</span></div>
      {clip ? <div style={{ overflow: 'auto', flex: 1 }}><Upd clip={clip} key={clip.id} /></div> : <ProjectInfo />}
    </aside>
  );
}
