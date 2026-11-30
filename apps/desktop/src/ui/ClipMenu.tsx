import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useStore } from '../core/store';
import { detectBeats, freezeFrame, toggleReverse } from '../engine/tools';
import { Icon } from './icons';

/** Menú contextual del clip (clic derecho), con las herramientas de VN a mano. */
export function ClipMenu({ x, y, clipId, onClose }: { x: number; y: number; clipId: string; onClose(): void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x, y });
  const clip = useStore((s) => s.project.clips.find((c) => c.id === clipId));
  const asset = useStore((s) => (clip?.assetId ? s.assets[clip.assetId] : undefined));
  const onAudioTrack = useStore((s) => s.project.tracks.find((t) => t.id === clip?.trackId)?.kind === 'audio');
  const hasAttrs = useStore((s) => !!s.attrClipboard);
  const hasClips = useStore((s) => s.clipboard.length > 0);
  const st = useStore.getState();

  useLayoutEffect(() => {
    const r = ref.current!.getBoundingClientRect();
    setPos({ x: Math.min(x, innerWidth - r.width - 8), y: Math.min(y, innerHeight - r.height - 8) });
  }, [x, y]);
  useEffect(() => {
    const close = (e: Event) => { if (!ref.current?.contains(e.target as Node)) onClose(); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    setTimeout(() => { window.addEventListener('pointerdown', close); window.addEventListener('keydown', key); });
    return () => { window.removeEventListener('pointerdown', close); window.removeEventListener('keydown', key); };
  }, [onClose]);
  if (!clip) return null;

  const run = (fn: () => unknown) => () => { onClose(); void Promise.resolve(fn()).catch((e) => st.notify(String((e as Error).message ?? e), 'error')); };
  const video = asset?.kind === 'video' && !onAudioTrack;

  return (
    <div className="ctx" ref={ref} style={{ left: pos.x, top: pos.y }} onContextMenu={(e) => e.preventDefault()}>
      <button onClick={run(st.splitAtPlayhead)}><Icon n="scissors" s={14} />Dividir en el cabezal<kbd>S</kbd></button>
      <button onClick={run(st.duplicateSelected)}><Icon n="copy" s={14} />Duplicar<kbd>Ctrl+D</kbd></button>
      <button onClick={run(st.copySelected)}><Icon n="copy" s={14} />Copiar<kbd>Ctrl+C</kbd></button>
      <button onClick={run(st.paste)} disabled={!hasClips}><Icon n="paste" s={14} />Pegar en el cabezal<kbd>Ctrl+V</kbd></button>
      <hr />
      {video && <button onClick={run(() => freezeFrame(clip.id))}><Icon n="freeze" s={14} />Congelar fotograma</button>}
      {video && <button onClick={run(() => toggleReverse(clip.id))}><Icon n="reverse" s={14} />{clip.reversedFrom ? 'Volver al original' : 'Invertir'}</button>}
      {video && asset?.hasAudio && !clip.muted && <button onClick={run(() => st.extractAudio(clip.id))}><Icon n="detach" s={14} />Separar audio</button>}
      {asset?.hasAudio && <button onClick={run(() => detectBeats(clip.id))}><Icon n="beat" s={14} />Detectar ritmo</button>}
      {(video || asset?.hasAudio) && <hr />}
      <button onClick={run(st.copyAttributes)}><Icon n="copy" s={14} />Copiar efectos<kbd>Ctrl+⇧+C</kbd></button>
      <button onClick={run(st.pasteAttributes)} disabled={!hasAttrs}><Icon n="paste" s={14} />Pegar efectos<kbd>Ctrl+⇧+V</kbd></button>
      <hr />
      <button className="danger" onClick={run(() => st.deleteSelected())}><Icon n="trash" s={14} />Borrar<kbd>Supr</kbd></button>
      <button className="danger" onClick={run(() => st.deleteSelected(true))}><Icon n="ripple" s={14} />Borrar y cerrar hueco<kbd>⇧+Supr</kbd></button>
    </div>
  );
}
