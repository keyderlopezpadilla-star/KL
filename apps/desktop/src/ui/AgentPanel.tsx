import { useEffect, useState } from 'react';
import { native, type McpInfo } from '../core/native';
import { engine, useStore } from '../core/store';
import { Seg } from './controls';
import { Icon } from './icons';

type Host = 'claude-desktop' | 'claude-code' | 'codex' | 'gemini' | 'cursor' | 'http';
const HOSTS: [Host, string][] = [['claude-code', 'Claude Code'], ['claude-desktop', 'Claude Desktop'], ['codex', 'Codex'], ['gemini', 'Gemini CLI'], ['cursor', 'Cursor'], ['http', 'HTTP']];

function snippet(host: Host, cli: string, info: McpInfo, token: string | null) {
  const json = (o: unknown) => JSON.stringify(o, null, 2);
  const stdio = { mcpServers: { neon: { command: cli, args: ['mcp'] } } };
  switch (host) {
    case 'claude-code': return { where: 'Terminal', code: `claude mcp add neon -- "${cli}" mcp` };
    case 'claude-desktop': return { where: 'claude_desktop_config.json (Ajustes → Desarrollador → Editar configuración)', code: json(stdio) };
    case 'cursor': return { where: '~/.cursor/mcp.json o .cursor/mcp.json del proyecto', code: json(stdio) };
    case 'gemini': return { where: '~/.gemini/settings.json', code: json(stdio) };
    case 'codex': return { where: '~/.codex/config.toml  (o: codex mcp add neon -- "<ruta>" mcp)', code: `[mcp_servers.neon]\ncommand = '${cli}'\nargs = ["mcp"]` };
    case 'http': return {
      where: 'Streamable HTTP directo (se rompe si cambian puerto o token; prefiere stdio)',
      code: json({ mcpServers: { neon: { type: 'http', url: info.url, headers: { Authorization: `Bearer ${token ?? '••••••••'}` } } } }),
    };
  }
}

function Connect() {
  const [info, setInfo] = useState<McpInfo | null>(null);
  const [host, setHost] = useState<Host>('claude-code');
  const [token, setToken] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const clients = useStore((s) => s.mcpClients);
  useEffect(() => { void native?.mcp.info().then(setInfo); }, [clients.length]);
  if (!native) return <div className="note">Disponible en la app de escritorio.</div>;
  if (!info) return <div className="note">Cargando…</div>;
  const cli = info.cli.path ?? '<instala la app para obtener la ruta de neon>';
  const sn = snippet(host, cli, info, token);
  const copy = async () => { await navigator.clipboard.writeText(sn.code); setCopied(true); setTimeout(() => setCopied(false), 1500); };
  return (
    <div style={{ display: 'grid', gap: 14 }}>
      <div className="stat"><span>Servidor MCP</span><b>{info.running ? `activo · 127.0.0.1:${info.port}` : 'detenido'}</b></div>
      <div className="stat"><span>Agentes conectados</span><b>{clients.length ? clients.map((c) => c.client).join(', ') : 'ninguno'}</b></div>
      <div className="tabs" style={{ flexWrap: 'wrap' }}>
        {HOSTS.map(([k, l]) => <button key={k} className={host === k ? 'on' : ''} onClick={() => setHost(k)}>{l}</button>)}
      </div>
      <div className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>{sn.where}</div>
      <pre className="code">{sn.code}</pre>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button className="btn primary" onClick={copy}><Icon n="copy" s={13} />{copied ? 'Copiado' : 'Copiar'}</button>
        {host === 'http' && <button className="btn ghost" onClick={async () => setToken(token ? null : (await native!.mcp.secret()).token)}>{token ? 'Ocultar token' : 'Mostrar token'}</button>}
        <button className="btn ghost" onClick={async () => { setInfo({ ...(await native!.mcp.rotate()), cli: info.cli }); setToken(null); }} title="Invalida el token actual (las configuraciones stdio no cambian)"><Icon n="reset" s={13} />Renovar token</button>
      </div>
      <p className="note">Tras conectar, pídele a tu agente: <i>«Lee el proyecto de NEON Studio y añade los vídeos de mi carpeta Vídeos/rodaje con un fundido entre cada uno»</i>. Verás cada cambio en directo y podrás deshacerlo.</p>
      <div>
        <span className="label">Carpetas a las que el agente puede acceder</span>
        <div className="log" style={{ marginTop: 6 }}>{info.roots.join('\n')}</div>
      </div>
    </div>
  );
}

function Activity() {
  const activity = useStore((s) => s.activity);
  if (!activity.length) return <div className="empty">Aún no hay actividad de agentes</div>;
  return (
    <div className="activity">
      {[...activity].reverse().map((a, i) => (
        <div key={i} className={`act ${a.ok ? '' : 'err'}`}>
          <span className="mono">{new Date(a.at).toLocaleTimeString()}</span>
          <b>{a.tool}</b>
          <span>{a.client}</span>
          <em title={a.detail}>{a.detail}</em>
        </div>
      ))}
    </div>
  );
}

export function AgentPanel({ onClose }: { onClose(): void }) {
  const [tab, setTab] = useState<'connect' | 'activity'>('connect');
  return (
    <div className="scrim" onPointerDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal" style={{ width: 640 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 }}>
          <h2>Agentes de IA</h2>
          <button className="btn icon" onClick={onClose}><Icon n="close" s={14} /></button>
        </div>
        <Seg<'connect' | 'activity'> value={tab} options={[['connect', 'Conectar'], ['activity', 'Actividad']]} onChange={setTab} />
        <div style={{ marginTop: 16, maxHeight: '60vh', overflow: 'auto' }}>{tab === 'connect' ? <Connect /> : <Activity />}</div>
      </div>
    </div>
  );
}

/** Banner de la sesión de agente: trabajando (con desbloqueo) o terminada (aprobar / revertir todo). */
export function AgentSessionBanner({ onOpen }: { onOpen(): void }) {
  const s = useStore((st) => st.agentSession);
  if (!s) return null;
  const st = useStore.getState();
  const revert = () => {
    const n = engine.undoTo(s.mark);
    useStore.setState({ agentSession: null });
    st.notify(`Revertidos ${n} paso(s) de ${s.client}`);
  };
  return (
    <div className={`agent-banner ${s.ended ? 'done' : ''}`}>
      <span className="agent-dot" />
      {s.ended
        ? <span><b>{s.client}</b> terminó «{s.reason}» · {s.changes} cambio(s)</span>
        : <span><b>{s.client}</b> trabajando · «{s.reason}» · {s.changes} cambio(s)</span>}
      <button className="btn" onClick={onOpen}>Actividad</button>
      {s.ended ? (
        <>
          <button className="btn primary" onClick={() => useStore.setState({ agentSession: null })}>Aprobar</button>
          <button className="btn ghost danger" onClick={revert}>Revertir todo</button>
        </>
      ) : (
        <button className="btn ghost" onClick={() => useStore.setState({ agentSession: { ...s, ended: true } })} title="Termina la sesión: recuperas el deshacer y puedes revisar">Desbloquear</button>
      )}
    </div>
  );
}
