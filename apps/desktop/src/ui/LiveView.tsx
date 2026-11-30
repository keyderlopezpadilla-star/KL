import { useEffect, useRef, useState } from 'react';
import { importWritten } from '../core/media';
import { native, type LiveProbe } from '../core/native';
import { useStore } from '../core/store';
import { DeviceRecorder, LiveEngine, type LiveStats } from '../live/engine';
import { Section, Seg, Switch } from './controls';
import { Icon } from './icons';

type Source = 'usb' | 'device';
type State = 'idle' | 'connecting' | 'streaming' | 'error';

const stamp = () => new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');

export function LiveView() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const engine = useRef<LiveEngine | null>(null);
  const devRec = useRef<DeviceRecorder | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const [probe, setProbe] = useState<LiveProbe | null>(null);
  const [source, setSource] = useState<Source>(native?.platform === 'linux' ? 'usb' : 'device');
  const [state, setState] = useState<State>('idle');
  const [error, setError] = useState<string | null>(null);
  const [stats, setStats] = useState<LiveStats | null>(null);
  const [rot, setRot] = useState(0);
  const [fill, setFill] = useState(false);
  const [onTop, setOnTop] = useState(false);
  const [rec, setRec] = useState<{ since: number; path: string } | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [lastRec, setLastRec] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [logs, setLogs] = useState<string[]>([]);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [deviceId, setDeviceId] = useState('');
  const notify = useStore.getState().notify;

  useEffect(() => {
    void native?.live.probe().then(setProbe);
    const off = native?.live.on('live:log', (l) => setLogs((x) => [...x.slice(-60), l]));
    const refresh = () => navigator.mediaDevices.enumerateDevices().then((d) => setDevices(d.filter((x) => x.kind === 'videoinput')));
    void refresh();
    navigator.mediaDevices.addEventListener('devicechange', refresh);
    return () => { off?.(); navigator.mediaDevices.removeEventListener('devicechange', refresh); void stop(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!rec) return;
    const i = setInterval(() => setElapsed((performance.now() - rec.since) / 1000), 200);
    return () => clearInterval(i);
  }, [rec]);

  useEffect(() => { if (engine.current) engine.current.rotation = rot; }, [rot]);

  async function start() {
    if (engine.current || stream.current) await stop();
    setError(null);
    setState('connecting');
    try {
      if (source === 'usb') {
        const e = new LiveEngine(canvas.current!);
        e.rotation = rot;
        e.onStats = setStats;
        e.onStatus = (s, err) => {
          if (s === 'error') { setError(err ?? 'Error'); setState('error'); }
          else if (s === 'stopped') setState((x) => (x === 'error' ? x : 'idle'));
          else if (s === 'streaming') setState('streaming');
        };
        engine.current = e;
        await e.start();
      } else {
        const ms = await navigator.mediaDevices.getUserMedia({
          video: { deviceId: deviceId ? { exact: deviceId } : undefined, width: { ideal: 3840 }, height: { ideal: 2160 }, frameRate: { ideal: 60 } },
          audio: true,
        });
        stream.current = ms;
        video.current!.srcObject = ms;
        await video.current!.play();
        const s = ms.getVideoTracks()[0].getSettings();
        setStats({ fps: s.frameRate ?? 0, width: s.width ?? 0, height: s.height ?? 0, latencyMs: 0, dropped: 0, codec: 'raw' });
        setState('streaming');
      }
    } catch (e) {
      setError((e as Error).message);
      setState('error');
    }
  }

  async function stop() {
    if (rec) await toggleRec();
    await engine.current?.stop();
    engine.current = null;
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
    setState('idle');
    setStats(null);
  }

  async function toggleRec() {
    if (!native) return;
    try {
      if (rec) {
        let path: string | null = rec.path;
        if (engine.current) path = await engine.current.stopRecording();
        else if (devRec.current) { await devRec.current.stop(); devRec.current = null; }
        setRec(null);
        if (path) { setLastRec(path); notify('Grabación guardada'); }
        return;
      }
      const dir = await native.fs.userDir('Live');
      const path = `${dir}/iphone-${stamp()}.mp4`;
      if (engine.current) await engine.current.startRecording(path);
      else if (stream.current) { devRec.current = new DeviceRecorder(); await devRec.current.start(stream.current, path); }
      setRec({ since: performance.now(), path });
      setElapsed(0);
    } catch (e) { notify(`Grabación: ${(e as Error).message}`, 'error'); }
  }

  async function sendToTimeline() {
    if (!lastRec || importing) return;
    setImporting(true);
    const [a] = await importWritten(lastRec).finally(() => setImporting(false));
    const s = useStore.getState();
    if (a) { s.addClipFromAsset(a.id); s.set('mode', 'cut'); s.notify('Añadido a la línea de tiempo'); }
  }

  async function screenshot() {
    if (!native) return;
    const src: CanvasImageSource | null = source === 'usb' ? canvas.current : video.current;
    if (!src) return;
    const c = document.createElement('canvas');
    if (src instanceof HTMLVideoElement) { c.width = src.videoWidth; c.height = src.videoHeight; } else { c.width = (src as HTMLCanvasElement).width; c.height = (src as HTMLCanvasElement).height; }
    c.getContext('2d')!.drawImage(src, 0, 0);
    const blob = await new Promise<Blob>((r) => c.toBlob((b) => r(b!), 'image/png'));
    const dir = await native.fs.userDir('Capturas');
    const path = `${dir}/captura-${stamp()}.png`;
    const id = await native.sink.open(path);
    await native.sink.write(id, 0, new Uint8Array(await blob.arrayBuffer()));
    await native.sink.close(id);
    notify('Captura guardada');
  }

  const live = state === 'streaming' || state === 'connecting' || (state === 'error' && !!engine.current);
  const usbUnsupported = source === 'usb' && probe && !probe.supported;

  return (
    <div className="live">
      <div className={`live-stage ${fill ? 'fill' : ''}`} onDoubleClick={(e) => (e.currentTarget as HTMLElement).requestFullscreen()}>
        <canvas ref={canvas} style={{ display: source === 'usb' && state === 'streaming' ? 'block' : 'none' }} />
        <video ref={video} muted playsInline style={{ display: source === 'device' && state === 'streaming' ? 'block' : 'none', transform: `rotate(${rot}deg)` }} />
        {state !== 'streaming' && (
          <div className="live-idle">
            <div className={`phone ${state === 'connecting' ? 'pulse' : ''}`} />
            {state === 'connecting' ? <span>Conectando… desbloquea el iPhone y pulsa <b>Confiar</b> si aparece.</span>
              : state === 'error' ? <span style={{ color: 'var(--danger)' }}>{error}</span>
              : <span>Conecta tu iPhone por cable USB y pulsa <b>Conectar</b>.</span>}
          </div>
        )}
        {state === 'streaming' && stats && (
          <div className="hud">
            {rec && <><span className="rec-dot" />{elapsed.toFixed(1)}s ·</>}
            <span>{stats.width}×{stats.height}</span>·<span>{stats.fps} fps</span>{source === 'usb' && <>·<span>{stats.latencyMs.toFixed(0)} ms</span></>}
          </div>
        )}
      </div>

      <aside className="panel" style={{ overflow: 'auto' }}>
        <Section title="Fuente">
          <Seg<Source> value={source} options={[['usb', 'iPhone USB'], ['device', 'Dispositivo']]} onChange={(v) => { if (!live) setSource(v); }} />
          <div style={{ height: 10 }} />
          {source === 'usb' && usbUnsupported && <div className="note warn">{probe!.hint}</div>}
          {source === 'usb' && probe?.supported && (
            <>
              {probe.devices.length ? probe.devices.map((d) => <div key={d.serial} className="stat"><span>{d.product}</span><b>USB</b></div>)
                : <div className="note">Ningún dispositivo Apple detectado por USB.</div>}
              {probe.hint && <div className="note warn" style={{ marginTop: 8 }}>{probe.hint}</div>}
              <button className="btn" style={{ marginTop: 6 }} onClick={() => native?.live.probe().then(setProbe)}><Icon n="reset" s={13} />Volver a buscar</button>
            </>
          )}
          {source === 'device' && (
            <select value={deviceId} onChange={(e) => setDeviceId(e.target.value)} disabled={live}>
              <option value="">Predeterminado</option>
              {devices.map((d) => <option key={d.deviceId} value={d.deviceId}>{d.label || 'Cámara'}</option>)}
            </select>
          )}
          <div style={{ height: 12 }} />
          {live ? <button className="btn ghost danger" style={{ width: '100%', justifyContent: 'center', height: 36 }} onClick={stop}><Icon n="stop" s={12} />Desconectar</button>
            : <button className="btn primary" style={{ width: '100%', justifyContent: 'center', height: 36 }} onClick={start} disabled={!!usbUnsupported}><Icon n="phone" />Conectar</button>}
        </Section>

        <Section title="Vista">
          <div className="row two"><span>Rotación</span><Seg value={String(rot)} options={[['0', '0°'], ['90', '90°'], ['180', '180°'], ['270', '270°']]} onChange={(v) => setRot(Number(v))} /></div>
          <div className="row two"><span>Rellenar</span><Switch on={fill} onChange={setFill} /></div>
          <div className="row two"><span>Siempre encima</span><Switch on={onTop} onChange={(v) => { setOnTop(v); native?.win.setOnTop(v); }} /></div>
          <div style={{ display: 'flex', gap: 6, marginTop: 8 }}>
            <button className="btn ghost" onClick={() => native?.win.fullscreen()}><Icon n="expand" />Completa</button>
            <button className="btn ghost" onClick={screenshot} disabled={state !== 'streaming'}><Icon n="camera" />Captura</button>
          </div>
        </Section>

        <Section title="Grabar">
          <button className={`btn ${rec ? 'ghost danger' : 'ghost'}`} style={{ width: '100%', justifyContent: 'center', height: 36 }} onClick={toggleRec} disabled={state !== 'streaming'}>
            {rec ? <><span className="rec-dot" />Detener · <span className="mono">{elapsed.toFixed(1)}s</span></> : <><Icon n="rec" s={12} />Grabar</>}
          </button>
          <p className="note" style={{ marginTop: 8 }}>{source === 'usb' ? 'Sin pérdidas: guarda el H.264 original del iPhone, sin recodificar.' : 'Codifica H.264 en tiempo real con aceleración por hardware.'}</p>
          {lastRec && !rec && <button className="btn primary" style={{ width: '100%', justifyContent: 'center', marginTop: 8 }} onClick={sendToTimeline} disabled={importing}><Icon n="film" />{importing ? 'Importando…' : 'Enviar a la línea de tiempo'}</button>}
        </Section>

        {stats && (
          <Section title="Señal">
            <div className="stat"><span>Resolución</span><b>{stats.width}×{stats.height}</b></div>
            <div className="stat"><span>FPS</span><b>{stats.fps}</b></div>
            {source === 'usb' && <><div className="stat"><span>Decodificación</span><b>{stats.latencyMs.toFixed(1)} ms</b></div><div className="stat"><span>Frames omitidos</span><b>{stats.dropped}</b></div><div className="stat"><span>Códec</span><b>{stats.codec}</b></div></>}
          </Section>
        )}

        {source === 'usb' && logs.length > 0 && <Section title="Registro"><div className="log">{logs.join('\n')}</div></Section>}
      </aside>
    </div>
  );
}
