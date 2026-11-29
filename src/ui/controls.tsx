import { useEffect, useRef, useState, type ReactNode } from 'react';
import { keyframeAt, valueAt } from '../core/anim';
import { useStore } from '../core/store';
import type { AnimProp, Clip } from '../core/types';
import { Icon } from './icons';

export function Section({ title, children, right }: { title: string; children: ReactNode; right?: ReactNode }) {
  return (
    <div className="section">
      <div className="section-head"><span className="label">{title}</span>{right}</div>
      {children}
    </div>
  );
}

interface SliderProps {
  label: string; value: number; min: number; max: number; step?: number;
  onChange(v: number): void; onStart?(): void; format?(v: number): string; parse?(s: string): number;
  kf?: { state: 'none' | 'has' | 'on'; toggle(): void };
}

/** Slider + campo numérico. onStart marca el punto de deshacer al empezar a arrastrar. */
export function Slider({ label, value, min, max, step = 0.01, onChange, onStart, format, parse, kf }: SliderProps) {
  const p = ((value - min) / (max - min)) * 100;
  const [draft, setDraft] = useState<string | null>(null);
  const fmt = format ?? ((v: number) => (Math.abs(v) >= 100 ? v.toFixed(0) : v.toFixed(2)));
  return (
    <div className="row">
      <span>{label}</span>
      <input
        type="range" min={min} max={max} step={step} value={value}
        style={{ '--p': `${Math.min(100, Math.max(0, p))}%` } as React.CSSProperties}
        onPointerDown={() => onStart?.()} onChange={(e) => onChange(Number(e.target.value))}
        onDoubleClick={() => { onStart?.(); onChange(min < 0 ? 0 : min === 0 && max <= 1 ? 1 : value); }}
      />
      <input
        className="num" value={draft ?? fmt(value)}
        onFocus={(e) => { setDraft(fmt(value)); e.target.select(); }}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => {
          if (draft !== null) {
            const v = parse ? parse(draft) : Number(draft.replace(',', '.'));
            if (Number.isFinite(v)) { onStart?.(); onChange(Math.min(max * 10, Math.max(min * 10, v))); }
          }
          setDraft(null);
        }}
        onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); e.stopPropagation(); }}
      />
      {kf ? (
        <button className={`kf ${kf.state}`} onClick={kf.toggle} title="Keyframe en el cabezal (K)"><Icon n="diamond" s={11} fill={kf.state !== 'none'} /></button>
      ) : <span />}
    </div>
  );
}

/** Slider conectado a una propiedad animable (keyframes). */
export function AnimSlider({ clip, prop, label, min, max, step, format, parse }: { clip: Clip; prop: AnimProp; label: string; min: number; max: number; step?: number; format?(v: number): string; parse?(s: string): number }) {
  const playhead = useStore((s) => s.playhead);
  const { setAnimated, toggleKeyframe, checkpoint } = useStore.getState();
  const local = Math.min(Math.max(0, playhead - clip.start), clip.duration);
  const list = clip.kf[prop];
  const value = list?.length ? valueAt(clip, prop, local) : prop === 'volume' ? clip.volume : clip.transform[prop];
  const state = keyframeAt(list, local) ? 'on' : list?.length ? 'has' : 'none';
  return (
    <Slider
      label={label} value={value} min={min} max={max} step={step} format={format} parse={parse}
      onStart={checkpoint} onChange={(v) => setAnimated(clip.id, prop, v)}
      kf={{ state, toggle: () => toggleKeyframe(clip.id, prop) }}
    />
  );
}

export function Seg<T extends string>({ value, options, onChange }: { value: T; options: [T, string][]; onChange(v: T): void }) {
  return (
    <div className="seg">
      {options.map(([v, l]) => <button key={v} className={v === value ? 'on' : ''} onClick={() => onChange(v)}>{l}</button>)}
    </div>
  );
}

export function Switch({ on, onChange }: { on: boolean; onChange(v: boolean): void }) {
  return <button className={`switch ${on ? 'on' : ''}`} onClick={() => onChange(!on)} role="switch" aria-checked={on} />;
}

/** Medidor de nivel de audio en vivo. */
export function Meter({ analyser }: { analyser: AnalyserNode }) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    const data = new Float32Array(analyser.fftSize);
    let raf = 0;
    const loop = () => {
      analyser.getFloatTimeDomainData(data);
      let peak = 0;
      for (const v of data) peak = Math.max(peak, Math.abs(v));
      if (ref.current) ref.current.style.transform = `scaleX(${Math.min(1, peak)})`;
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [analyser]);
  return <div className="meter"><i ref={ref} style={{ transform: 'scaleX(0)' }} /></div>;
}

export const fmtTime = (t: number, fps = 30) => {
  const s = Math.max(0, t);
  const m = Math.floor(s / 60);
  const sec = Math.floor(s % 60);
  const f = Math.floor((s % 1) * fps);
  return `${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}:${String(f).padStart(2, '0')}`;
};
