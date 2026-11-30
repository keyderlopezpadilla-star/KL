import { useRef, useState } from 'react';
import { CURVE_PRESETS, curveAt, durationForSpan, keyframeAt, sourceSpan } from '@neon/core';
import { EFFECT_NAMES, selectedClip, useStore } from '../core/store';
import type { Adjust, AnimProp, BgFill, BlendMode, Clip, Ease, EffectType, MaskType, ShapeType, TextAnim, TextStyle } from '@neon/core';
import { detectBeats, freezeFrame, importLutFile, toggleReverse } from '../engine/tools';
import { AnimSlider, Section, Seg, Slider, Switch } from './controls';
import { Icon } from './icons';
import { TRANSITIONS, XFADES } from './Library';
import { seek } from './Preview';

const ADJ: [keyof Adjust, string, number, number][] = [
  ['brightness', 'Brillo', -1, 1], ['contrast', 'Contraste', -1, 1], ['saturation', 'Saturación', -1, 1],
  ['highlights', 'Luces', -1, 1], ['shadows', 'Sombras', -1, 1],
  ['temperature', 'Temperatura', -1, 1], ['tint', 'Tinte', -1, 1], ['hue', 'Tono', -1, 1],
  ['fade', 'Desvanecer', 0, 1], ['vignette', 'Viñeta', 0, 1], ['sharpen', 'Nitidez', 0, 1],
];

const hexToRgb = (h: string): [number, number, number] => { const n = parseInt(h.slice(1), 16); return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255]; };
const rgbToHex = (c: [number, number, number]) => '#' + c.map((v) => Math.round(v * 255).toString(16).padStart(2, '0')).join('');
const pct = (v: number) => `${Math.round(v * 100)}%`;
const unpct = (s: string) => parseFloat(s) / 100;

/** Cambia velocidad/curva conservando el material fuente usado (como VN). */
function retime(clip: Clip, patch: (c: Clip) => void, history: boolean) {
  const st = useStore.getState();
  const a = clip.assetId ? st.assets[clip.assetId] : undefined;
  st.updateClip(clip.id, (c) => {
    const span = sourceSpan(c);
    patch(c);
    const max = a && a.kind !== 'image' ? Math.max(0.05, a.duration - c.in) : Infinity;
    c.duration = Math.max(0.05, durationForSpan(c, Math.min(span, max)));
  }, history);
  if (st.magnet) st.compact(); // entra en el mismo paso de historial (modo gesto)
}

// ——— Editor de curva de velocidad ———
const LOGMIN = Math.log10(0.1), LOGMAX = Math.log10(10);
function CurveEditor({ clip }: { clip: Clip }) {
  const curve = clip.curve!;
  const svg = useRef<SVGSVGElement>(null);
  const W = 280, H = 120, n = curve.points.length;
  const yOf = (v: number) => H - ((Math.log10(v) - LOGMIN) / (LOGMAX - LOGMIN)) * H;
  const path = Array.from({ length: 61 }, (_, i) => `${i ? 'L' : 'M'}${(i / 60) * W},${yOf(curveAt(curve.points, i / 60)).toFixed(1)}`).join('');
  const playhead = useStore((s) => s.playhead);
  const px = ((playhead - clip.start) / clip.duration) * W;
  const drag = (i: number) => (e: React.PointerEvent) => {
    e.preventDefault();
    useStore.getState().checkpoint();
    const move = (ev: PointerEvent) => {
      const r = svg.current!.getBoundingClientRect();
      const y = Math.min(1, Math.max(0, 1 - (ev.clientY - r.top) / r.height));
      const v = Math.pow(10, LOGMIN + y * (LOGMAX - LOGMIN));
      const cur = useStore.getState().project.clips.find((x) => x.id === clip.id);
      if (!cur?.curve) return;
      retime(cur, (c) => { const pts = [...c.curve!.points]; pts[i] = +v.toFixed(3); c.curve = { preset: 'custom', points: pts }; }, false);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', () => window.removeEventListener('pointermove', move), { once: true });
  };
  return (
    <svg ref={svg} className="curve" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none">
      <line x1={0} x2={W} y1={yOf(1)} y2={yOf(1)} stroke="rgba(255,255,255,.12)" strokeDasharray="3 4" />
      {px >= 0 && px <= W && <line x1={px} x2={px} y1={0} y2={H} stroke="var(--neon)" strokeOpacity={0.5} />}
      <path d={path} fill="none" stroke="var(--neon)" strokeWidth={2} style={{ filter: 'drop-shadow(0 0 4px var(--neon))' }} vectorEffect="non-scaling-stroke" />
      {curve.points.map((v, i) => (
        <circle key={i} className="pt" cx={(i / (n - 1)) * W} cy={yOf(v)} r={6} fill="#fff" stroke="var(--neon)" strokeWidth={2} onPointerDown={drag(i)} vectorEffect="non-scaling-stroke" />
      ))}
    </svg>
  );
}

function SpeedSection({ clip }: { clip: Clip }) {
  const st = useStore.getState();
  return (
    <Section title="Velocidad">
      <Seg<'normal' | 'curve'> value={clip.curve ? 'curve' : 'normal'} options={[['normal', 'Normal'], ['curve', 'Curva']]}
        onChange={(v) => retime(clip, (c) => { c.curve = v === 'curve' ? { preset: 'hero', points: [...CURVE_PRESETS[1].points] } : null; }, true)} />
      <div style={{ height: 8 }} />
      <Slider label={clip.curve ? 'Base' : 'Velocidad'} value={clip.speed} min={0.1} max={16} step={0.05} format={(v) => `${v.toFixed(2)}×`} parse={parseFloat}
        onStart={st.checkpoint} onChange={(v) => retime(clip, (c) => { c.speed = v; }, false)} />
      {!clip.curve ? (
        <div className="chips" style={{ marginTop: 6 }}>
          {[0.25, 0.5, 1, 1.5, 2, 4, 8].map((v) => (
            <button key={v} className={`chip ${Math.abs(clip.speed - v) < 0.001 ? 'on' : ''}`} onClick={() => retime(clip, (c) => { c.speed = v; }, true)}>{v}×</button>
          ))}
        </div>
      ) : (
        <>
          <div className="chips" style={{ margin: '6px 0 8px' }}>
            {CURVE_PRESETS.map((p) => (
              <button key={p.id} className={`chip ${clip.curve!.preset === p.id ? 'on' : ''}`} onClick={() => retime(clip, (c) => { c.curve = { preset: p.id, points: [...p.points] }; }, true)}>{p.name}</button>
            ))}
          </div>
          <CurveEditor clip={clip} />
          <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--text-3)', fontSize: 10.5, marginTop: 4 }} className="mono"><span>0.1×</span><span>1×</span><span>10×</span></div>
        </>
      )}
    </Section>
  );
}

function ClipActions({ clip }: { clip: Clip }) {
  const st = useStore.getState();
  const asset = useStore((s) => (clip.assetId ? s.assets[clip.assetId] : undefined));
  const onAudioTrack = useStore((s) => s.project.tracks.find((t) => t.id === clip.trackId)?.kind === 'audio');
  const hasAttrs = useStore((s) => !!s.attrClipboard);
  const [rev, setRev] = useState<number | null>(null);
  if (!asset) return null;
  return (
    <Section title="Herramientas">
      <div className="actions">
        {asset.kind === 'video' && !onAudioTrack && (
          <button className={`btn ${rev !== null ? 'busy' : ''}`} style={{ '--p': `${(rev ?? 0) * 100}%` } as React.CSSProperties} disabled={rev !== null}
            onClick={async () => { setRev(0); try { await toggleReverse(clip.id, setRev); } catch (e) { st.notify(`Invertir: ${(e as Error).message}`, 'error'); } setRev(null); }}>
            <Icon n="reverse" s={14} />{rev !== null ? `${Math.round(rev * 100)}%` : clip.reversedFrom ? 'Original' : 'Invertir'}
          </button>
        )}
        {asset.kind === 'video' && !onAudioTrack && <button className="btn" onClick={() => freezeFrame(clip.id)}><Icon n="freeze" s={14} />Congelar</button>}
        {asset.kind === 'video' && asset.hasAudio && !onAudioTrack && !clip.muted && <button className="btn" onClick={() => st.extractAudio(clip.id)}><Icon n="detach" s={14} />Separar audio</button>}
        {asset.hasAudio && <button className="btn" onClick={() => detectBeats(clip.id)}><Icon n="beat" s={14} />Detectar ritmo</button>}
        <button className="btn" onClick={st.copyAttributes}><Icon n="copy" s={14} />Copiar efectos</button>
        <button className="btn" onClick={st.pasteAttributes} disabled={!hasAttrs}><Icon n="paste" s={14} />Pegar efectos</button>
      </div>
    </Section>
  );
}

function ColorSection({ clip }: { clip: Clip }) {
  const st = useStore.getState();
  const luts = useStore((s) => s.project.luts);
  const up = (fn: (c: Clip) => void, h = false) => st.updateClip(clip.id, fn, h);
  return (
    <Section title="Color" right={<button className="btn icon" title="Restablecer" onClick={() => st.updateClip(clip.id, (c) => { for (const [k] of ADJ) c.adjust[k] = 0; c.filter = 'none'; c.lut = null; })}><Icon n="reset" s={13} /></button>}>
      {clip.filter !== 'none' && <Slider label="Filtro" value={clip.filterAmount} min={0} max={1} format={pct} parse={unpct} onStart={st.checkpoint} onChange={(v) => up((c) => { c.filterAmount = v; })} />}
      <div className="row two">
        <span>LUT</span>
        <div style={{ display: 'flex', gap: 6 }}>
          <select value={clip.lut?.id ?? ''} onChange={(e) => up((c) => { c.lut = e.target.value ? { id: e.target.value, amount: c.lut?.amount ?? 1 } : null; }, true)}>
            <option value="">Ninguno</option>
            {luts.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
          </select>
          <button className="btn icon" title="Importar .cube" onClick={importLutFile}><Icon n="upload" s={13} /></button>
        </div>
      </div>
      {clip.lut && <Slider label="Intensidad" value={clip.lut.amount} min={0} max={1} format={pct} parse={unpct} onStart={st.checkpoint} onChange={(v) => up((c) => { c.lut!.amount = v; })} />}
      {ADJ.map(([k, l, min, max]) => (
        <Slider key={k} label={l} value={clip.adjust[k] ?? 0} min={min} max={max} format={(v) => (v * 100).toFixed(0)} parse={unpct}
          onStart={st.checkpoint} onChange={(v) => up((c) => { c.adjust[k] = v; })} />
      ))}
    </Section>
  );
}

const MASKS: [MaskType, string][] = [['none', 'No'], ['linear', 'Lineal'], ['mirror', 'Espejo'], ['circle', 'Círculo'], ['rect', 'Rect.']];

function MaskSection({ clip }: { clip: Clip }) {
  const st = useStore.getState();
  const m = clip.mask;
  const up = (fn: (c: Clip) => void, h = false) => st.updateClip(clip.id, fn, h);
  return (
    <Section title="Máscara">
      <Seg<MaskType> value={m.type} options={MASKS} onChange={(v) => up((c) => { c.mask.type = v; }, true)} />
      {m.type !== 'none' && (
        <div style={{ marginTop: 8 }}>
          <Slider label="Centro X" value={m.x} min={-0.5} max={0.5} format={pct} parse={unpct} onStart={st.checkpoint} onChange={(v) => up((c) => { c.mask.x = v; })} />
          <Slider label="Centro Y" value={m.y} min={-0.5} max={0.5} format={pct} parse={unpct} onStart={st.checkpoint} onChange={(v) => up((c) => { c.mask.y = v; })} />
          {(m.type === 'circle' || m.type === 'rect') && <Slider label="Ancho" value={m.width} min={0.02} max={1.5} format={pct} parse={unpct} onStart={st.checkpoint} onChange={(v) => up((c) => { c.mask.width = v; })} />}
          {m.type !== 'linear' && <Slider label="Alto" value={m.height} min={0.02} max={1.5} format={pct} parse={unpct} onStart={st.checkpoint} onChange={(v) => up((c) => { c.mask.height = v; })} />}
          <Slider label="Rotación" value={m.rotation} min={-180} max={180} step={1} format={(v) => `${v.toFixed(0)}°`} parse={parseFloat} onStart={st.checkpoint} onChange={(v) => up((c) => { c.mask.rotation = v; })} />
          <Slider label="Difuminar" value={m.feather} min={0} max={1} format={pct} parse={unpct} onStart={st.checkpoint} onChange={(v) => up((c) => { c.mask.feather = v; })} />
          <div className="row two"><span>Invertir</span><Switch on={m.invert} onChange={(v) => up((c) => { c.mask.invert = v; }, true)} /></div>
        </div>
      )}
    </Section>
  );
}

function CropSection({ clip }: { clip: Clip }) {
  const st = useStore.getState();
  const k = clip.crop;
  const up = (fn: (c: Clip) => void, h = false) => st.updateClip(clip.id, fn, h);
  const sides: [keyof Clip['crop'], string][] = [['l', 'Izquierda'], ['r', 'Derecha'], ['t', 'Arriba'], ['b', 'Abajo']];
  return (
    <Section title="Recorte" right={<button className="btn icon" title="Restablecer" onClick={() => up((c) => { c.crop = { l: 0, t: 0, r: 0, b: 0 }; }, true)}><Icon n="reset" s={13} /></button>}>
      {sides.map(([s, l]) => (
        <Slider key={s} label={l} value={k[s]} min={0} max={0.45} format={pct} parse={unpct} onStart={st.checkpoint} onChange={(v) => up((c) => { c.crop[s] = v; })} />
      ))}
    </Section>
  );
}

function BackgroundSection({ clip }: { clip: Clip }) {
  const st = useStore.getState();
  return (
    <Section title="Fondo">
      <Seg<BgFill> value={clip.bgFill} options={[['none', 'Ninguno'], ['blur', 'Desenfocado'], ['color', 'Color']]} onChange={(v) => st.updateClip(clip.id, (c) => { c.bgFill = v; })} />
      {clip.bgFill === 'color' && (
        <div className="row two" style={{ marginTop: 8 }}><span>Color</span>
          <input type="color" className="color" value={clip.bgColor} onPointerDown={st.checkpoint} onChange={(e) => st.updateClip(clip.id, (c) => { c.bgColor = e.target.value; }, false)} />
        </div>
      )}
    </Section>
  );
}

const SHAPES: [ShapeType, string][] = [['rect', 'Rectángulo'], ['ellipse', 'Elipse'], ['triangle', 'Triángulo'], ['line', 'Línea'], ['star', 'Estrella'], ['heart', 'Corazón']];

function ShapeSection({ clip }: { clip: Clip }) {
  const st = useStore.getState();
  const s = clip.shape!;
  type S = NonNullable<Clip['shape']>;
  const set = <K extends keyof S>(k: K, v: S[K], h = false) => st.updateClip(clip.id, (c) => { c.shape![k] = v; }, h);
  return (
    <Section title="Forma">
      <select value={s.shape} onChange={(e) => set('shape', e.target.value as ShapeType, true)}>{SHAPES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
      <div style={{ height: 8 }} />
      <Slider label="Ancho" value={s.width} min={4} max={3000} step={1} format={(v) => v.toFixed(0)} onStart={st.checkpoint} onChange={(v) => set('width', v)} />
      {s.shape !== 'line' && <Slider label="Alto" value={s.height} min={4} max={3000} step={1} format={(v) => v.toFixed(0)} onStart={st.checkpoint} onChange={(v) => set('height', v)} />}
      {s.shape === 'rect' && <Slider label="Radio" value={s.radius} min={0} max={500} step={1} format={(v) => v.toFixed(0)} onStart={st.checkpoint} onChange={(v) => set('radius', v)} />}
      {s.shape !== 'line' && <div className="row two"><span>Relleno</span><div style={{ display: 'flex', gap: 8, alignItems: 'center' }}><Switch on={s.fillOn} onChange={(v) => set('fillOn', v, true)} /><input type="color" className="color" value={s.fill} onPointerDown={st.checkpoint} onChange={(e) => set('fill', e.target.value)} /></div></div>}
      <Slider label="Borde" value={s.stroke} min={0} max={60} step={0.5} format={(v) => v.toFixed(1)} onStart={st.checkpoint} onChange={(v) => set('stroke', v)} />
      <div className="row two"><span>Color borde</span><input type="color" className="color" value={s.strokeColor} onPointerDown={st.checkpoint} onChange={(e) => set('strokeColor', e.target.value)} /></div>
      <Slider label="Neón" value={s.glow} min={0} max={1.5} format={pct} onStart={st.checkpoint} onChange={(v) => set('glow', v)} />
      <div className="row two"><span>Color neón</span><input type="color" className="color" value={s.glowColor} onPointerDown={st.checkpoint} onChange={(e) => set('glowColor', e.target.value)} /></div>
    </Section>
  );
}

function EffectSection({ clip }: { clip: Clip }) {
  const st = useStore.getState();
  const e = clip.effect!;
  type E = NonNullable<Clip['effect']>;
  const set = <K extends keyof E>(k: K, v: E[K], h = false) => st.updateClip(clip.id, (c) => { c.effect![k] = v; if (k === 'type') c.label = EFFECT_NAMES[v as EffectType]; }, h);
  return (
    <Section title="Efecto">
      <select value={e.type} onChange={(ev) => set('type', ev.target.value as EffectType, true)}>
        {(Object.keys(EFFECT_NAMES) as EffectType[]).map((k) => <option key={k} value={k}>{EFFECT_NAMES[k]}</option>)}
      </select>
      <div style={{ height: 8 }} />
      {e.type !== 'adjust' && <Slider label="Intensidad" value={e.intensity} min={0} max={1} format={pct} parse={unpct} onStart={st.checkpoint} onChange={(v) => set('intensity', v)} />}
      {!['adjust', 'pixel', 'blur', 'bw', 'mirror', 'bloom'].includes(e.type) && <Slider label="Velocidad" value={e.speed} min={0} max={4} format={(v) => `${v.toFixed(2)}×`} parse={parseFloat} onStart={st.checkpoint} onChange={(v) => set('speed', v)} />}
      <p className="note" style={{ marginTop: 8 }}>Afecta a todo lo que está por debajo en la línea de tiempo. Usa Entrada/Salida «Fundido» para suavizarlo.</p>
    </Section>
  );
}

const FONTS = ['Geist Variable', 'JetBrains Mono Variable', 'Georgia', 'Impact', 'Arial Black', 'Courier New', 'Times New Roman', 'Trebuchet MS'];
const ANIMS: [TextAnim, string][] = [['none', 'Ninguna'], ['fade', 'Fundido'], ['pop', 'Pop'], ['rise', 'Subir'], ['type', 'Máquina'], ['flicker', 'Neón']];

function TextSection({ clip }: { clip: Clip }) {
  const st = useStore.getState();
  const t = clip.text!;
  const set = <K extends keyof TextStyle>(k: K, v: TextStyle[K], h = false) => st.updateClip(clip.id, (c) => { c.text![k] = v; if (k === 'content') c.label = String(v).split('\n')[0] || 'Texto'; }, h);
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
      <Slider label="Brillo neón" value={t.glow} min={0} max={1.5} format={pct} onStart={st.checkpoint} onChange={(v) => set('glow', v)} />
      <div className="row two"><span>Color neón</span><input type="color" className="color" value={t.glowColor} onPointerDown={st.checkpoint} onChange={(e) => set('glowColor', e.target.value)} /></div>
      <Slider label="Contorno" value={t.stroke} min={0} max={20} step={0.5} format={(v) => v.toFixed(1)} onStart={st.checkpoint} onChange={(v) => set('stroke', v)} />
      {t.stroke > 0 && <div className="row two"><span>Color borde</span><input type="color" className="color" value={t.strokeColor} onPointerDown={st.checkpoint} onChange={(e) => set('strokeColor', e.target.value)} /></div>}
      <Slider label="Sombra" value={t.shadow ?? 0} min={0} max={1.5} format={pct} onStart={st.checkpoint} onChange={(v) => set('shadow', v)} />
      {(t.shadow ?? 0) > 0 && <div className="row two"><span>Color sombra</span><input type="color" className="color" value={t.shadowColor ?? '#000000'} onPointerDown={st.checkpoint} onChange={(e) => set('shadowColor', e.target.value)} /></div>}
      <div className="row two"><span>Caja</span><Switch on={t.box} onChange={(v) => set('box', v, true)} /></div>
      <div className="row two"><span>Animación</span>
        <select value={t.anim} onChange={(e) => set('anim', e.target.value as TextAnim, true)}>{ANIMS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
      </div>
      {t.anim !== 'none' && <Slider label="Duración" value={t.animDur} min={0.1} max={4} step={0.05} format={(v) => `${v.toFixed(2)}s`} onStart={st.checkpoint} onChange={(v) => set('animDur', v)} />}
    </Section>
  );
}

const EASES: [Ease, string][] = [['linear', 'Lineal'], ['easeIn', 'Acelerar'], ['easeOut', 'Frenar'], ['easeInOut', 'Suave'], ['hold', 'Mantener']];

/** Barra de keyframes: navegar entre ellos y elegir la curva de interpolación. */
function KeyframeBar({ clip }: { clip: Clip }) {
  const playhead = useStore((s) => s.playhead);
  const local = playhead - clip.start;
  const times = [...new Set(Object.values(clip.kf).flatMap((l) => l!.map((k) => +k.t.toFixed(4))))].sort((a, b) => a - b);
  if (!times.length) return null;
  const props = (Object.keys(clip.kf) as AnimProp[]).filter((p) => keyframeAt(clip.kf[p], local));
  const cur = props.length ? keyframeAt(clip.kf[props[0]], local)!.ease : null;
  const prev = [...times].reverse().find((t) => t < local - 1 / 60);
  const next = times.find((t) => t > local + 1 / 60);
  return (
    <div className="kfnav">
      <span style={{ color: 'var(--neon)' }}><Icon n="diamond" s={11} fill /></span>
      <span className="label">{times.length} keyframes</span>
      <span className="grow" />
      {cur && (
        <select style={{ width: 104, height: 24 }} value={cur} title="Curva hacia el siguiente keyframe" onChange={(e) => props.forEach((p) => useStore.getState().setKeyframeEase(clip.id, p, e.target.value as Ease))}>
          {EASES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
      )}
      <button className="btn icon" disabled={prev === undefined} onClick={() => prev !== undefined && seek(clip.start + prev)} title="Keyframe anterior"><Icon n="chevL" s={13} /></button>
      <button className="btn icon" disabled={next === undefined} onClick={() => next !== undefined && seek(clip.start + next)} title="Keyframe siguiente"><Icon n="chevR" s={13} /></button>
    </div>
  );
}

function ClipInspector({ clip }: { clip: Clip }) {
  const st = useStore.getState();
  const up = (fn: (c: Clip) => void, h = false) => st.updateClip(clip.id, fn, h);
  const asset = useStore((s) => (clip.assetId ? s.assets[clip.assetId] : undefined));
  const onAudioTrack = useStore((s) => s.project.tracks.find((t) => t.id === clip.trackId)?.kind === 'audio');
  const hasPrev = useStore((s) => s.project.clips.some((x) => x.trackId === clip.trackId && x.id !== clip.id && Math.abs(x.start + x.duration - clip.start) < 0.02));
  const isMedia = clip.kind === 'media';
  const visual = clip.kind !== 'effect' && !onAudioTrack && asset?.kind !== 'audio';
  const hasAudio = isMedia && !!asset?.hasAudio;

  return (
    <>
      <KeyframeBar clip={clip} />
      {clip.kind === 'text' && clip.text && <TextSection clip={clip} />}
      {clip.kind === 'shape' && clip.shape && <ShapeSection clip={clip} />}
      {clip.kind === 'effect' && clip.effect && <EffectSection clip={clip} />}
      {clip.kind === 'effect' && clip.effect?.type === 'adjust' && <ColorSection clip={clip} />}

      {visual && (
        <Section title="Transformar" right={<button className="btn icon" title="Restablecer" onClick={() => st.updateClip(clip.id, (c) => { c.transform = { ...c.transform, x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 }; for (const k of ['x', 'y', 'scale', 'rotation', 'opacity'] as const) delete c.kf[k]; })}><Icon n="reset" s={13} /></button>}>
          <AnimSlider clip={clip} prop="x" label="Posición X" min={-2000} max={2000} step={1} format={(v) => v.toFixed(0)} />
          <AnimSlider clip={clip} prop="y" label="Posición Y" min={-2000} max={2000} step={1} format={(v) => v.toFixed(0)} />
          <AnimSlider clip={clip} prop="scale" label="Escala" min={0.05} max={5} step={0.01} format={pct} parse={unpct} />
          <AnimSlider clip={clip} prop="rotation" label="Rotación" min={-360} max={360} step={0.5} format={(v) => `${v.toFixed(0)}°`} parse={parseFloat} />
          <AnimSlider clip={clip} prop="opacity" label="Opacidad" min={0} max={1} step={0.01} format={pct} parse={unpct} />
          <div className="row two" style={{ marginTop: 6 }}>
            <span>Fusión</span>
            <Seg<BlendMode> value={clip.blend} options={[['normal', 'Normal'], ['screen', 'Trama'], ['add', 'Sumar'], ['multiply', 'Multipl.']]} onChange={(v) => up((c) => { c.blend = v; }, true)} />
          </div>
          <div className="row two"><span>Voltear</span>
            <div style={{ display: 'flex', gap: 6 }}>
              <button className={`btn icon ${clip.transform.flipX ? 'on' : ''}`} title="Horizontal" onClick={() => up((c) => { c.transform.flipX = !c.transform.flipX; }, true)}><Icon n="flipH" s={14} /></button>
              <button className={`btn icon ${clip.transform.flipY ? 'on' : ''}`} title="Vertical" onClick={() => up((c) => { c.transform.flipY = !c.transform.flipY; }, true)}><Icon n="flipV" s={14} /></button>
            </div>
          </div>
        </Section>
      )}

      {isMedia && asset && asset.kind !== 'image' && <SpeedSection clip={clip} />}
      {isMedia && <ClipActions clip={clip} />}

      {hasAudio && (
        <Section title="Audio" right={onAudioTrack ? null : <Switch on={!clip.muted} onChange={(v) => up((c) => { c.muted = !v; }, true)} />}>
          <AnimSlider clip={clip} prop="volume" label="Volumen" min={0} max={2} step={0.01} format={pct} parse={unpct} />
          <Slider label="Entrada" value={clip.fadeIn} min={0} max={Math.min(10, clip.duration)} step={0.05} format={(v) => `${v.toFixed(1)}s`} parse={parseFloat} onStart={st.checkpoint} onChange={(v) => up((c) => { c.fadeIn = v; })} />
          <Slider label="Salida" value={clip.fadeOut} min={0} max={Math.min(10, clip.duration)} step={0.05} format={(v) => `${v.toFixed(1)}s`} parse={parseFloat} onStart={st.checkpoint} onChange={(v) => up((c) => { c.fadeOut = v; })} />
        </Section>
      )}

      {isMedia && visual && (
        <>
          <ColorSection clip={clip} />
          <BackgroundSection clip={clip} />
          <CropSection clip={clip} />
          <MaskSection clip={clip} />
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
      {(clip.kind === 'text' || clip.kind === 'shape') && <MaskSection clip={clip} />}

      {(visual || clip.kind === 'effect') && (
        <Section title="Transiciones">
          {hasPrev && (
            <div style={{ display: 'grid', gap: 6, marginBottom: 10 }}>
              <div className="row two"><span>Desde anterior</span>
                <select value={clip.xfade.type} onChange={(e) => up((c) => { c.xfade.type = e.target.value as Clip['xfade']['type']; }, true)}>
                  <option value="none">Corte</option>
                  {XFADES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </select>
              </div>
              {clip.xfade.type !== 'none' && <Slider label="Duración" value={clip.xfade.duration} min={0.1} max={Math.max(0.2, Math.min(3, clip.duration))} step={0.05} format={(v) => `${v.toFixed(2)}s`} parse={parseFloat} onStart={st.checkpoint} onChange={(v) => up((c) => { c.xfade.duration = v; })} />}
            </div>
          )}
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
        {[['Espacio', 'Reproducir'], ['S', 'Dividir'], ['Supr', 'Borrar'], ['Shift+Supr', 'Borrar y cerrar hueco'], ['Ctrl+C / V', 'Copiar / pegar'], ['Ctrl+Shift+C / V', 'Copiar / pegar efectos'], ['Ctrl+D', 'Duplicar'], ['K', 'Keyframe'], ['M', 'Marca'], ['← →', 'Frame'], ['Ctrl+rueda', 'Zoom'], ['Clic derecho', 'Menú del clip']].map(([k, d]) => (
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
      <div className="panel-head"><span className="label" style={{ paddingLeft: 4, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{clip ? (clip.label ?? 'Clip') : multi ? 'Selección múltiple' : 'Proyecto'}</span></div>
      {clip ? <div style={{ overflow: 'auto', flex: 1 }}><ClipInspector clip={clip} key={clip.id} /></div> : <ProjectInfo />}
    </aside>
  );
}
