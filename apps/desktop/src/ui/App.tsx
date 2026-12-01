import { useEffect, useState } from 'react';
import { importFiles } from '../core/media';
import { useStore } from '../core/store';
import { startMcpBridge } from '../mcp/host';
import { AgentPanel, AgentSessionBanner } from './AgentPanel';
import { player } from '../engine/player';
import { ExportDialog } from './ExportDialog';
import { Inspector } from './Inspector';
import { Library } from './Library';
import { LiveView } from './LiveView';
import { Preview, seek } from './Preview';
import { newDocument, openProject, saveProject } from './project';
import { Timeline } from './Timeline';
import { TitleBar } from './TitleBar';

function useShortcuts(openExport: () => void) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest('input, textarea, select, [contenteditable]')) return;
      const s = useStore.getState();
      if (s.mode !== 'cut') return;
      const mod = e.ctrlKey || e.metaKey;
      const k = e.key.toLowerCase();
      const fps = s.project.fps;
      const handled = () => e.preventDefault();
      if (k === ' ') { handled(); void player.resumeAudio(); s.setPlaying(!s.playing); }
      else if (mod && k === 'z' && !e.shiftKey) { handled(); s.undo(); }
      else if ((mod && k === 'z' && e.shiftKey) || (mod && k === 'y')) { handled(); s.redo(); }
      else if (mod && k === 's') { handled(); void saveProject(e.shiftKey); }
      else if (mod && k === 'o') { handled(); void openProject(); }
      else if (mod && k === 'n') { handled(); newDocument(); }
      else if (mod && k === 'e') { handled(); openExport(); }
      else if (mod && k === 'd') { handled(); s.duplicateSelected(); }
      else if (mod && e.shiftKey && k === 'c') { handled(); s.copyAttributes(); }
      else if (mod && e.shiftKey && k === 'v') { handled(); s.pasteAttributes(); }
      else if (mod && k === 'c') { handled(); s.copySelected(); }
      else if (mod && k === 'v') { handled(); s.paste(); }
      else if (mod && k === 'a') { handled(); s.select(s.project.clips.map((c) => c.id)); }
      else if (k === 's' || k === 'b') { handled(); s.splitAtPlayhead(); }
      else if (k === 'delete' || k === 'backspace') { handled(); s.deleteSelected(e.shiftKey); }
      else if (k === 'm') { handled(); s.toggleMarker(); }
      else if (k === 'k' && s.selection.length === 1) { handled(); for (const p of ['x', 'y', 'scale', 'rotation', 'opacity'] as const) s.toggleKeyframe(s.selection[0], p); }
      else if (k === 'arrowleft') { handled(); seek(s.playhead - (e.shiftKey ? 1 : 1 / fps)); }
      else if (k === 'arrowright') { handled(); seek(s.playhead + (e.shiftKey ? 1 : 1 / fps)); }
      else if (k === 'home') { handled(); seek(0); }
      else if (k === 'end') { handled(); seek(1e9); }
      else if (k === 'escape') { s.select([]); }
      else if (k === '+' || k === '=') { s.setZoom(s.zoom * 1.25); }
      else if (k === '-') { s.setZoom(s.zoom / 1.25); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [openExport]);
}

export function App() {
  const mode = useStore((s) => s.mode);
  const toast = useStore((s) => s.toast);
  const accent = useStore((s) => s.accent);
  const [exporting, setExporting] = useState(false);
  const [agentOpen, setAgentOpen] = useState(false);
  useEffect(() => startMcpBridge(), []);
  const [tlH, setTlH] = useState(() => Number(localStorage.getItem('neon.tlh')) || 340);
  useShortcuts(() => setExporting(true));

  useEffect(() => { document.documentElement.dataset.accent = accent; }, [accent]);
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => { if (useStore.getState().dirty) { e.preventDefault(); e.returnValue = ''; } };
    window.addEventListener('beforeunload', warn);
    // Evita que soltar un archivo fuera de la biblioteca navegue a él
    const prevent = (e: DragEvent) => e.preventDefault();
    const drop = (e: DragEvent) => { e.preventDefault(); if (e.dataTransfer?.files.length && useStore.getState().mode === 'cut') void importFiles([...e.dataTransfer.files]); };
    window.addEventListener('dragover', prevent);
    window.addEventListener('drop', drop);
    return () => { window.removeEventListener('beforeunload', warn); window.removeEventListener('dragover', prevent); window.removeEventListener('drop', drop); };
  }, []);

  const startResize = (e: React.PointerEvent) => {
    const y0 = e.clientY, h0 = tlH;
    const move = (ev: PointerEvent) => { const h = Math.min(window.innerHeight - 320, Math.max(180, h0 - (ev.clientY - y0))); setTlH(h); localStorage.setItem('neon.tlh', String(h)); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', () => window.removeEventListener('pointermove', move), { once: true });
  };

  return (
    <div className="app">
      <TitleBar onExport={() => setExporting(true)} onAgent={() => setAgentOpen(true)} />
      {mode === 'cut' ? (
        <main className="workspace" style={{ '--tl-h': `${tlH}px` } as React.CSSProperties}>
          <Library />
          <Preview />
          <Inspector />
          <div style={{ gridColumn: '1 / -1', display: 'grid', gridTemplateRows: '6px 1fr', marginTop: -6, background: 'transparent', minHeight: 0 }}>
            <div className="resizer" onPointerDown={startResize} />
            <Timeline />
          </div>
        </main>
      ) : (
        <main style={{ minHeight: 0 }}><LiveView /></main>
      )}
      {exporting && <ExportDialog onClose={() => setExporting(false)} />}
      {agentOpen && <AgentPanel onClose={() => setAgentOpen(false)} />}
      <AgentSessionBanner onOpen={() => setAgentOpen(true)} />
      {toast && <div key={toast.id} className={`toast ${toast.tone}`}>{toast.text}</div>}
    </div>
  );
}
