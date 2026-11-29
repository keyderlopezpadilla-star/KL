import { useEffect, useState } from 'react';
import { native } from '../core/native';
import { useStore, type Accent } from '../core/store';
import { Icon } from './icons';
import { openProject, saveProject } from './project';

const ACCENTS: [Accent, string][] = [['cyan', '#00f0ff'], ['magenta', '#ff2bd6'], ['acid', '#b6ff2e']];

export function TitleBar({ onExport }: { onExport(): void }) {
  const mode = useStore((s) => s.mode);
  const name = useStore((s) => s.project.name);
  const dirty = useStore((s) => s.dirty);
  const accent = useStore((s) => s.accent);
  const canUndo = useStore((s) => s.past.length > 0);
  const canRedo = useStore((s) => s.future.length > 0);
  const [max, setMax] = useState(false);
  useEffect(() => native?.win.onState((s) => setMax(s.maximized)), []);
  const st = useStore.getState();

  return (
    <header className="titlebar">
      <div className="brand"><span className="brand-mark" />NEON<b>STUDIO</b></div>
      <div className="modes">
        <button className={mode === 'cut' ? 'on' : ''} onClick={() => st.set('mode', 'cut')}><span className="dot" />Cut</button>
        <button className={mode === 'live' ? 'on' : ''} onClick={() => st.set('mode', 'live')}><span className="dot" />Live</button>
      </div>
      {mode === 'cut' && (
        <>
          <div className="sep" />
          <button className="btn icon" title="Abrir proyecto (Ctrl+O)" onClick={openProject}><Icon n="folder" /></button>
          <button className="btn icon" title="Guardar (Ctrl+S)" onClick={() => saveProject()}><Icon n="save" /></button>
          <button className="btn icon" title="Deshacer (Ctrl+Z)" disabled={!canUndo} onClick={st.undo}><Icon n="undo" /></button>
          <button className="btn icon" title="Rehacer (Ctrl+Shift+Z)" disabled={!canRedo} onClick={st.redo}><Icon n="redo" /></button>
          <span className="proj-name">{name}{dirty && <i>●</i>}</span>
        </>
      )}
      <div className="drag" />
      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
        {ACCENTS.map(([a, c]) => (
          <button key={a} title={`Acento ${a}`} onClick={() => st.set('accent', a)}
            style={{ width: 12, height: 12, borderRadius: 4, background: c, opacity: accent === a ? 1 : 0.35, boxShadow: accent === a ? `0 0 10px ${c}` : 'none', transition: 'all .2s' }} />
        ))}
      </div>
      {mode === 'cut' && <button className="btn primary" onClick={onExport}><Icon n="export" s={14} />Exportar</button>}
      {native && (
        <div className="winctl">
          <button onClick={native.win.minimize} aria-label="Minimizar"><Icon n="min" s={14} /></button>
          <button onClick={native.win.maximize} aria-label="Maximizar"><Icon n={max ? 'copy' : 'max'} s={12} /></button>
          <button className="x" onClick={native.win.close} aria-label="Cerrar"><Icon n="close" s={14} /></button>
        </div>
      )}
    </header>
  );
}
