// Test de contrato MCP: la app real + el SDK oficial como cliente, por HTTP y por el puente stdio (`neon mcp`).
//   npm run build && npm run build:cli && xvfb-run -a node tests/e2e/mcp.mjs
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { _electron as electron } from 'playwright-core';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'neon-mcp-'));
const videos = path.join(work, 'Videos');
const outside = path.join(work, 'fuera');
fs.mkdirSync(videos, { recursive: true });
fs.mkdirSync(outside);
const ff = (...a) => execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...a]);
ff('-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-t', '3', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', path.join(videos, 'a.mp4'));
ff('-f', 'lavfi', '-i', 'mandelbrot=size=640x360:rate=30', '-t', '2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', path.join(videos, 'b.mp4'));
fs.copyFileSync(path.join(videos, 'a.mp4'), path.join(outside, 'secreto.mp4'));

let failures = 0;
const check = (name, ok, info = '') => { console.log(`${ok ? '✔' : '✘'} ${name}${info ? ' — ' + info : ''}`); if (!ok) failures++; };
const env = { ...process.env, NEON_E2E: '1', HOME: work, USERPROFILE: work, XDG_CONFIG_HOME: path.join(work, '.config') };
const userData = path.join(work, '.config', 'NEON Studio');

const launch = () => electron.launch({
  cwd: appDir,
  args: ['.', '--no-sandbox', ...(process.platform === 'linux' ? ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : [])],
  env,
});
let app = await launch();
await app.firstWindow();
const authFile = path.join(userData, 'mcp_auth.json');
for (let i = 0; i < 100 && !fs.existsSync(authFile); i++) await new Promise((r) => setTimeout(r, 100));
const auth = JSON.parse(fs.readFileSync(authFile, 'utf8'));
const url = `http://127.0.0.1:${auth.port}/mcp`;

const call = async (c, name, args = {}) => {
  const r = await c.callTool({ name, arguments: args });
  const text = r.content.find((x) => x.type === 'text')?.text ?? '{}';
  return { err: !!r.isError, data: JSON.parse(text), raw: r };
};

try {
  // 1 · Seguridad del transporte
  const noTok = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  check('sin token → 401', noTok.status === 401);
  const { request } = await import('node:http');
  const badHost = await new Promise((res) => {
    const r = request({ host: '127.0.0.1', port: auth.port, path: '/mcp', method: 'POST', headers: { host: 'evil.example', 'content-type': 'application/json', authorization: `Bearer ${auth.token}` } }, (x) => { x.resume(); res({ status: x.statusCode }); });
    r.end('{}');
  });
  check('Host ajeno → 403 (DNS rebinding)', badHost.status === 403);
  if (process.platform !== 'win32') check('mcp_auth.json con permisos 0600', (fs.statSync(authFile).mode & 0o777) === 0o600);

  // 2 · Cliente HTTP oficial
  const http = new Client({ name: 'contract-test', version: '1.0.0' });
  await http.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization: `Bearer ${auth.token}` } } }));
  check('instrucciones en initialize', (http.getInstructions() ?? '').includes('microsegundos'));
  const { tools } = await http.listTools();
  const names = tools.map((t) => t.name);
  check('catálogo compacto', tools.length >= 18 && tools.length <= 25, `${tools.length} herramientas`);
  check('esquemas JSON de entrada', tools.every((t) => t.inputSchema?.type === 'object'));

  // 3 · Política de rutas
  const out = await call(http, 'media_import', { paths: [path.join(outside, 'secreto.mp4')] });
  check('importar fuera de las raíces → rechazado', out.err && out.data.code === 'OUTSIDE_ROOTS', out.data.code);
  const rel = await call(http, 'media_import', { paths: ['a.mp4'] });
  check('ruta relativa → rechazada', rel.err && rel.data.code === 'BAD_PATH');
  const imp = await call(http, 'media_import', { paths: [path.join(videos, 'a.mp4'), path.join(videos, 'b.mp4')] });
  check('importar desde Vídeos', !imp.err && imp.data.imported.length === 2, JSON.stringify(imp.data.imported?.map((a) => [a.name, a.duration_us])));
  const [A, B] = imp.data.imported;

  // 4 · Edición
  const s0 = (await call(http, 'project_read', { view: 'summary' })).data;
  const add = await call(http, 'clips_add', { items: [{ asset_id: A.id }, { asset_id: B.id }], expected_rev: s0.rev });
  check('clips_add', !add.err && add.data.clips.length === 2 && add.data.clips[1].start_us === 3_000_000, JSON.stringify(add.data.clips?.map((c) => [c.start_us, c.duration_us])));
  const [ca, cb] = add.data.clips.map((c) => c.id);
  const stale = await call(http, 'clips_update', { items: [{ clip_id: ca, set: { filter: 'neon' } }], expected_rev: s0.rev });
  check('expected_rev obsoleta → REVISION_CONFLICT', stale.err && stale.data.code === 'REVISION_CONFLICT');
  const upd = await call(http, 'clips_update', { items: [{ clip_id: ca, set: { filter: 'neon', adjust: { contrast: 0.3 }, transform: { scale: 1.2 }, fade_in_us: 500000 } }] });
  check('clips_update', !upd.err && upd.data.clips[0].filter === 'neon');
  const bad = await call(http, 'clips_update', { items: [{ clip_id: ca, set: { hacker: true } }] });
  check('campo desconocido → BAD_ARGS', bad.err && bad.data.code === 'BAD_ARGS');
  const overlap = await call(http, 'clips_move', { items: [{ clip_id: cb, start_us: 1_000_000 }] });
  check('solape → INVARIANT (magnética o rechazo)', overlap.err ? overlap.data.code === 'INVARIANT' : overlap.data.clips[0].start_us === 3_000_000, JSON.stringify(overlap.data).slice(0, 120));

  // 5 · Lotes todo-o-nada
  const before = (await call(http, 'project_read', { view: 'summary' })).data;
  const failBatch = await call(http, 'edit_batch', { ops: [
    { tool: 'text_add', args: { at_us: 0, content: 'HOLA' } },
    { tool: 'clips_update', args: { items: [{ clip_id: 'no-existe', set: { volume: 1 } }] } },
  ] });
  const after = (await call(http, 'project_read', { view: 'summary' })).data;
  check('lote con fallo no aplica nada', failBatch.err && failBatch.data.details?.failed_index === 1 && after.clips_total === before.clips_total, failBatch.data.message);
  const okBatch = await call(http, 'edit_batch', { label: 'Títulos', ops: [
    { tool: 'text_add', args: { at_us: 0, content: 'NEON', style: { glow: 1 } } },
    { tool: 'graphic_add', args: { kind: 'effect', at_us: 0, effect: 'vhs', duration_us: 2_000_000 } },
    { tool: 'markers', args: { action: 'add', t_us: 1_000_000 } },
  ] });
  const hist = (await call(http, 'project_read', { view: 'history' })).data.steps;
  check('lote = un paso de deshacer con origen del agente', !okBatch.err && hist.at(-1).label === 'Títulos' && hist.at(-1).origin.kind === 'agent' && hist.at(-1).origin.client === 'contract-test', JSON.stringify(hist.at(-1)));

  // 6 · Keyframes, fotograma
  const kf = await call(http, 'keyframes_set', { clip_id: ca, prop: 'scale', keys: [{ t_us: 0, value: 1 }, { t_us: 2_000_000, value: 1.5, ease: 'easeOut' }] });
  check('keyframes_set', !kf.err && kf.data.clip.kf.scale.length === 2);
  const snap = await http.callTool({ name: 'frame_snapshot', arguments: { t_us: 1_000_000, width: 320 } });
  const img = snap.content.find((x) => x.type === 'image');
  check('frame_snapshot devuelve PNG', !!img && Buffer.from(img.data, 'base64').subarray(1, 4).toString() === 'PNG');

  // 7 · Sesión de agente + deshacer
  const sess = await call(http, 'agent_session', { action: 'begin', reason: 'Prueba' });
  check('agent_session begin', !sess.err && sess.data.session.client === 'contract-test');
  await call(http, 'clips_split', { at_us: 1_500_000 });
  const undo = await call(http, 'history', { action: 'undo' });
  check('history undo del propio agente', !undo.err && undo.data.done[0] === 'Dividir');
  const endS = await call(http, 'agent_session', { action: 'end' });
  check('agent_session end', !endS.err && endS.data.session.ended === true);

  // 8 · Exportación
  const target = path.join(videos, 'salida.mp4');
  const job = await call(http, 'export_start', { kind: 'video', path: target, height: 180, fps: 10, quality: 'medium' });
  let st = job.data.job;
  for (let i = 0; i < 40 && st.state === 'running'; i++) st = (await call(http, 'export_status', { job_id: st.job_id, wait_s: 15 })).data.job;
  check('export_start + export_status', st.state === 'done' && fs.existsSync(target), st.error ?? st.info);
  const again = await call(http, 'export_start', { kind: 'video', path: target });
  check('no sobrescribe sin overwrite → EXISTS', again.err && again.data.code === 'EXISTS');
  const evil = await call(http, 'export_start', { kind: 'frame', path: path.join(outside, 'x.png') });
  check('exportar fuera de raíces → rechazado', evil.err && evil.data.code === 'OUTSIDE_ROOTS');
  await http.close();

  // 9 · Puente stdio (neon mcp), como lo lanzan Claude/Codex/Gemini/Cursor
  const neon = path.join(userData, 'cli', process.platform === 'win32' ? 'neon.exe' : 'neon');
  check('puente instalado en userData/cli', fs.existsSync(neon) && fs.existsSync(path.join(userData, 'cli', 'launch.json')));
  const stdio = new Client({ name: 'stdio-test', version: '1.0.0' });
  await stdio.connect(new StdioClientTransport({ command: neon, args: ['mcp'], env }));
  const t2 = await stdio.listTools();
  const sum = await call(stdio, 'project_read', { view: 'summary' });
  check('stdio: herramientas y lectura', t2.tools.length === tools.length && !sum.err && sum.data.clips_total > 0, `rev ${sum.data.rev}`);

  // 10 · Reinicio de la app: el puente recupera la sesión solo
  const proc = app.process();
  const exited = new Promise((r) => proc.once('exit', r));
  const t0 = Date.now();
  await Promise.race([app.close(), new Promise((r) => setTimeout(r, 8000))]);
  if (proc.exitCode === null) await Promise.race([exited, new Promise((r) => setTimeout(r, 5000))]);
  check('la app se cierra limpia con un cliente conectado', proc.exitCode !== null || proc.signalCode !== null, `${Date.now() - t0} ms`);
  if (proc.exitCode === null && proc.signalCode === null) { proc.kill('SIGKILL'); await exited; }
  app = await launch();
  await Promise.race([app.firstWindow(), new Promise((_, rej) => setTimeout(() => rej(new Error('la app no volvió a abrir')), 20000))]);
  await new Promise((r) => setTimeout(r, 1500));
  const sum2 = await Promise.race([call(stdio, 'project_read', { view: 'summary' }), new Promise((_, rej) => setTimeout(() => rej(new Error('stdio sin respuesta tras reinicio')), 30000))]);
  check('stdio sobrevive a un reinicio de la app', !sum2.err && typeof sum2.data.rev === 'number');
  await stdio.close();
} catch (e) {
  check('excepción', false, e.stack ?? String(e));
} finally {
  await Promise.race([app.close(), new Promise((r) => setTimeout(r, 4000))]);
  fs.rmSync(work, { recursive: true, force: true });
}
console.log(failures ? `\n${failures} fallo(s)` : '\nTodo correcto');
process.exit(failures ? 1 : 0);
