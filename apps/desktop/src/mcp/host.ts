import { native } from '../core/native';
import { useStore } from '../core/store';
import { callTool, listTools } from './tools';

/**
 * Puente renderer ↔ host MCP (main). Serializa las llamadas: un solo escritor,
 * igual que la UI. Las lecturas largas (exportar) se resuelven como trabajos.
 */
let chain: Promise<unknown> = Promise.resolve();

export function startMcpBridge() {
  if (!native) return () => {};
  const offReq = native.mcp.onRequest((req) => {
    if (req.kind === 'list') {
      try { native!.mcp.respond(req.id, listTools()); }
      catch (e) { console.error('[mcp] catálogo', e); native!.mcp.respond(req.id, { __error: String((e as Error)?.message ?? e) }); }
      return;
    }
    chain = chain.then(async () => {
      try {
        native!.mcp.respond(req.id, await callTool(req.name!, req.args ?? {}, req.client ?? 'mcp', req.session));
      } catch (e) {
        console.error('[mcp]', req.name, e);
        native!.mcp.respond(req.id, { isError: true, content: [{ type: 'text', text: JSON.stringify({ code: 'INTERNAL', message: String((e as Error)?.message ?? e) }) }] });
      }
    });
  });
  const offSess = native.mcp.onSessions((sessions) => useStore.setState({ mcpClients: sessions }));
  void native.mcp.info().then((i) => useStore.setState({ mcpClients: i.sessions }));
  native.mcp.ready(true);
  return () => { native!.mcp.ready(false); offReq(); offSess(); };
}
