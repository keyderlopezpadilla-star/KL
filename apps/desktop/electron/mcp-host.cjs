'use strict';
/**
 * Host MCP de NEON Studio (proceso principal).
 *
 * - Streamable HTTP en 127.0.0.1:<puerto>/mcp, solo loopback, token Bearer (comparación en tiempo constante)
 *   y protección contra DNS rebinding (Host permitido = loopback).
 * - El catálogo y la semántica de las herramientas viven en el renderer (mismo motor que la UI);
 *   aquí solo hay transporte, autenticación, sesiones y la POLÍTICA DE RUTAS del sistema de archivos.
 * - Puerto y token en <userData>/mcp_auth.json (0600). El puente stdio (`neon mcp`) lo lee en cada conexión.
 */
const http = require('node:http');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { app } = require('electron');
const { Server } = require('@modelcontextprotocol/sdk/server/index.js');
const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
const { ListToolsRequestSchema, CallToolRequestSchema, isInitializeRequest } = require('@modelcontextprotocol/sdk/types.js');

const MAX_BODY = 4 * 1024 * 1024;
const CALL_TIMEOUT_MS = 180_000;
const MEDIA_EXT = new Set(['.mp4', '.m4v', '.mov', '.webm', '.mkv', '.mp3', '.m4a', '.aac', '.wav', '.ogg', '.opus', '.flac', '.png', '.jpg', '.jpeg', '.webp', '.gif', '.avif', '.cube']);
const EXPORT_EXT = { video: '.mp4', frame: '.png', audio: '.m4a' };

const INSTRUCTIONS = [
  'NEON Studio es un editor de vídeo de escritorio; el usuario ve el mismo proyecto en directo y cada cambio que confirmes entra en su historial de deshacer.',
  '1. Lee `project_read` (view "summary") antes de editar: los ids salen de lecturas, nunca de memoria.',
  '2. Los tiempos van en microsegundos (`*_us`) y se ajustan a la rejilla de frames; cada respuesta devuelve lo que quedó aplicado. Verifícalo antes de informar.',
  '3. Un error (isError) trae `code` y `fix`: actúa en consecuencia, nunca repitas la misma llamada sin cambios.',
  '4. Para un trabajo de varios pasos, pregunta al usuario y usa `agent_session` begin/end: crea un punto de restauración y el usuario podrá aprobar o revertir todo.',
  '5. Usa `edit_batch` para que varios cambios sean un único paso de deshacer (todo o nada).',
  '6. El usuario puede editar a la vez: pasa `expected_rev` si dependes de una lectura; ante REVISION_CONFLICT vuelve a leer y reaplica.',
  '7. Rutas: solo carpetas de medios del usuario y la del proyecto. Exportar nunca sobrescribe salvo `overwrite: true`.',
  '8. Comprueba visualmente con `frame_snapshot` después de cambios de imagen.',
].join('\n');

class McpHost {
  /** @param {{ getWindow: () => import('electron').BrowserWindow | null, version: string }} opts */
  constructor(opts) {
    this.getWindow = opts.getWindow;
    this.version = opts.version;
    this.sessions = new Map(); // sessionId → { transport, server, client, since }
    this.pending = new Map(); // id → { resolve, reject, timer }
    this.seq = 0;
    this.server = null;
    this.port = 0;
    this.token = '';
    this.projectDir = null;
    this.authFile = path.join(app.getPath('userData'), 'mcp_auth.json');
    this.readyResolve = null;
    this.ready = new Promise((r) => { this.readyResolve = r; });
  }

  /** El renderer avisa cuando su puente está escuchando (también tras recargar). */
  setReady(on) {
    if (on) { this.readyResolve && this.readyResolve(); this.readyResolve = null; }
    else if (!this.readyResolve) this.ready = new Promise((r) => { this.readyResolve = r; });
  }

  // ——— Raíces permitidas del sistema de archivos ———
  roots() {
    const r = [];
    for (const k of ['videos', 'downloads', 'desktop', 'documents', 'pictures', 'music']) { try { r.push(app.getPath(k)); } catch { /* sin esa carpeta */ } }
    if (this.projectDir) r.push(this.projectDir);
    for (const extra of (process.env.NEON_MCP_ROOTS || '').split(path.delimiter)) if (extra.trim()) r.push(extra.trim());
    // Si el sistema no define una carpeta (sin XDG en Linux), Electron devuelve el home entero: se descarta
    let home = '';
    try { home = fs.realpathSync(app.getPath('home')); } catch { /* sin home */ }
    const out = [];
    for (const p of r) { try { const real = fs.realpathSync(p); if (real !== home && real !== path.parse(real).root) out.push(real); } catch { /* no existe */ } }
    return [...new Set(out)];
  }

  inRoots(real) {
    const rel = (root) => path.relative(root, real);
    return this.roots().some((root) => { const x = rel(root); return x === '' || (!x.startsWith('..') && !path.isAbsolute(x)); });
  }

  /** Resuelve una ruta de lectura: absoluta, existente, archivo, dentro de raíces, extensión de medio. */
  resolveRead(p) {
    if (typeof p !== 'string' || !path.isAbsolute(p)) throw this.err('BAD_PATH', `Ruta no absoluta: ${p}`, 'Usa rutas absolutas del equipo del usuario');
    let real;
    try { real = fs.realpathSync(p); } catch { throw this.err('NOT_FOUND', `No existe: ${p}`); }
    if (!fs.statSync(real).isFile()) throw this.err('BAD_PATH', `No es un archivo: ${p}`);
    if (!MEDIA_EXT.has(path.extname(real).toLowerCase())) throw this.err('BAD_PATH', `Extensión no admitida: ${path.extname(real)}`);
    if (!this.inRoots(real)) throw this.err('OUTSIDE_ROOTS', `Fuera de las carpetas permitidas: ${p}`, `Permitidas: ${this.roots().join(' · ')}`);
    return real;
  }

  /** Resuelve la ruta de salida de una exportación. Nunca sobrescribe sin overwrite. */
  async resolveExport(args) {
    const kind = args.kind || 'video';
    const ext = EXPORT_EXT[kind];
    if (!ext) throw this.err('BAD_ARGS', `Tipo de exportación desconocido: ${kind}`);
    let out = args.path;
    if (!out) {
      const dir = path.join(app.getPath('videos'), 'NEON Studio', 'Exportaciones');
      await fsp.mkdir(dir, { recursive: true });
      const base = String(args.name || 'export').replace(/[^\p{L}\p{N} _.-]/gu, '').slice(0, 80) || 'export';
      out = path.join(dir, `${base}-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}${ext}`);
    }
    if (!path.isAbsolute(out)) throw this.err('BAD_PATH', 'La ruta de salida debe ser absoluta');
    if (path.extname(out).toLowerCase() !== ext) throw this.err('BAD_PATH', `La extensión debe ser ${ext} para ${kind}`);
    let parent;
    try { parent = fs.realpathSync(path.dirname(out)); } catch { throw this.err('NOT_FOUND', `No existe la carpeta ${path.dirname(out)}`); }
    const real = path.join(parent, path.basename(out));
    if (!this.inRoots(real)) throw this.err('OUTSIDE_ROOTS', `Fuera de las carpetas permitidas: ${out}`, `Permitidas: ${this.roots().join(' · ')}`);
    if (fs.existsSync(real) && !args.overwrite) throw this.err('EXISTS', `Ya existe: ${real}`, 'Elige otra ruta o pasa overwrite: true si el usuario lo ha pedido');
    return real;
  }

  err(code, message, fix) { const e = new Error(message); e.neon = { code, message, fix }; return e; }

  // ——— Puente con el renderer ———
  async ask(kind, payload) {
    // Las peticiones que llegan mientras la UI arranca esperan a que el puente esté listo
    await Promise.race([this.ready, new Promise((_, rej) => setTimeout(() => rej(this.err('APP_NOT_READY', 'El editor sigue arrancando; reintenta en unos segundos')), 30_000))]);
    const win = this.getWindow();
    if (!win || win.isDestroyed()) return Promise.reject(this.err('APP_NOT_READY', 'La ventana del editor no está disponible'));
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(this.err('TIMEOUT', `La operación ${payload.name || kind} tardó demasiado`)); }, CALL_TIMEOUT_MS);
      this.pending.set(id, { resolve, reject, timer });
      win.webContents.send('mcp:request', { id, kind, ...payload });
    });
  }

  respond(msg) {
    const p = this.pending.get(msg.id);
    if (!p) return;
    clearTimeout(p.timer);
    this.pending.delete(msg.id);
    p.resolve(msg.result);
  }

  broadcastSessions() {
    const win = this.getWindow();
    if (win && !win.isDestroyed()) win.webContents.send('mcp:sessions', this.info().sessions);
  }

  info() {
    return {
      running: !!this.server, port: this.port, url: `http://127.0.0.1:${this.port}/mcp`,
      sessions: [...this.sessions.entries()].map(([id, s]) => ({ id, client: s.client, since: s.since })),
      roots: this.roots(), authFile: this.authFile,
    };
  }

  // ——— Servidor MCP por sesión ———
  makeServer(sessionRef) {
    const server = new Server({ name: 'neon-studio', version: this.version }, { capabilities: { tools: {} }, instructions: INSTRUCTIONS });
    const clientName = () => {
      const c = server.getClientVersion();
      return (c && c.name ? String(c.name) : 'mcp').replace(/[\u0000-\u001f]/g, '').slice(0, 64);
    };
    server.setRequestHandler(ListToolsRequestSchema, async () => {
      const tools = await this.ask('list', {});
      if (!Array.isArray(tools)) throw new Error(`Catálogo no disponible: ${tools && tools.__error}`);
      return { tools };
    });
    server.setRequestHandler(CallToolRequestSchema, async (req) => {
      const name = req.params.name;
      let args = req.params.arguments || {};
      try {
        // Política de rutas: el renderer nunca recibe una ruta sin validar
        if (name === 'media_import') args = { ...args, paths: (Array.isArray(args.paths) ? args.paths : []).slice(0, 100).map((p) => this.resolveRead(p)) };
        if (name === 'lut_import') args = { ...args, path: this.resolveRead(args.path) };
        if (name === 'export_start') args = { ...args, path: await this.resolveExport(args) };
        return await this.ask('call', { name, args, client: clientName(), session: sessionRef.id });
      } catch (e) {
        const info = e.neon || { code: 'INTERNAL', message: String(e && e.message || e) };
        return { isError: true, content: [{ type: 'text', text: JSON.stringify(info) }] };
      }
    });
    return { server, clientName };
  }

  async readBody(req) {
    const chunks = [];
    let size = 0;
    for await (const c of req) { size += c.length; if (size > MAX_BODY) throw this.err('TOO_LARGE', 'Petición demasiado grande'); chunks.push(c); }
    const raw = Buffer.concat(chunks).toString('utf8');
    return raw ? JSON.parse(raw) : undefined;
  }

  authorized(req) {
    const h = req.headers.authorization || '';
    const m = /^Bearer\s+(.+)$/i.exec(h);
    if (!m) return false;
    const a = Buffer.from(m[1]), b = Buffer.from(this.token);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  async handle(req, res) {
    const url = new URL(req.url, 'http://127.0.0.1');
    const host = (req.headers.host || '').toLowerCase();
    if (!/^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(host)) { res.writeHead(403).end('host no permitido'); return; }
    if (url.pathname === '/health') { res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, version: this.version })); return; }
    if (url.pathname !== '/mcp') { res.writeHead(404).end(); return; }
    if (!this.authorized(req)) { res.writeHead(401, { 'www-authenticate': 'Bearer' }).end('token inválido'); return; }

    const sid = req.headers['mcp-session-id'];
    try {
      if (req.method === 'POST') {
        const body = await this.readBody(req);
        let s = sid ? this.sessions.get(String(sid)) : null;
        if (!s) {
          if (sid || !isInitializeRequest(body)) {
            res.writeHead(404, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32001, message: 'Sesión desconocida: inicializa de nuevo' }, id: null }));
            return;
          }
          const ref = { id: null };
          const { server, clientName } = this.makeServer(ref);
          const transport = new StreamableHTTPServerTransport({
            sessionIdGenerator: () => crypto.randomUUID(),
            enableJsonResponse: true,
            onsessioninitialized: (id) => {
              ref.id = id;
              this.sessions.set(id, { transport, server, client: 'mcp', since: Date.now(), clientName });
              this.broadcastSessions();
            },
            onsessionclosed: (id) => { this.sessions.delete(id); this.broadcastSessions(); },
          });
          transport.onclose = () => { if (ref.id) { this.sessions.delete(ref.id); this.broadcastSessions(); } };
          await server.connect(transport);
          await transport.handleRequest(req, res, body);
          const live = ref.id && this.sessions.get(ref.id);
          if (live) { live.client = clientName(); this.broadcastSessions(); }
          return;
        }
        await s.transport.handleRequest(req, res, body);
        return;
      }
      const s = sid ? this.sessions.get(String(sid)) : null;
      if (!s) { res.writeHead(404).end('sesión desconocida'); return; }
      await s.transport.handleRequest(req, res); // GET (SSE) / DELETE
    } catch (e) {
      if (!res.headersSent) res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32700, message: String(e && e.message || e) }, id: null }));
    }
  }

  async loadAuth() {
    try { return JSON.parse(await fsp.readFile(this.authFile, 'utf8')); } catch { return null; }
  }

  async saveAuth() {
    await fsp.mkdir(path.dirname(this.authFile), { recursive: true });
    await fsp.writeFile(this.authFile, JSON.stringify({ port: this.port, token: this.token, pid: process.pid, version: this.version }, null, 2), { mode: 0o600 });
    try { await fsp.chmod(this.authFile, 0o600); } catch { /* Windows */ }
  }

  listen(port) {
    return new Promise((resolve, reject) => {
      const srv = http.createServer((req, res) => { void this.handle(req, res); });
      srv.once('error', reject);
      srv.listen(port, '127.0.0.1', () => resolve(srv));
    });
  }

  async start() {
    const saved = await this.loadAuth();
    this.token = process.env.NEON_MCP_TOKEN || (saved && saved.token) || crypto.randomBytes(32).toString('hex');
    const wanted = Number(process.env.NEON_MCP_PORT) || (saved && saved.port) || 0;
    try { this.server = await this.listen(wanted); } catch { this.server = await this.listen(0); }
    this.port = this.server.address().port;
    await this.saveAuth();
    return this.info();
  }

  async rotateToken() {
    this.token = crypto.randomBytes(32).toString('hex');
    await this.saveAuth();
    return this.info();
  }

  /** El token solo se entrega a la UI cuando el usuario abre «Conectar agente». */
  secret() { return { token: this.token }; }

  stop() {
    for (const s of this.sessions.values()) { try { void s.transport.close(); } catch { /* ya cerrada */ } }
    this.sessions.clear();
    if (this.server) { this.server.close(); this.server.closeAllConnections(); }
    this.server = null;
    for (const p of this.pending.values()) { clearTimeout(p.timer); p.resolve({ isError: true, content: [{ type: 'text', text: JSON.stringify({ code: 'APP_CLOSING', message: 'NEON Studio se está cerrando' }) }] }); }
    this.pending.clear();
  }
}

module.exports = { McpHost, INSTRUCTIONS };
