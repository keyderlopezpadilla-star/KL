'use strict';
/**
 * NEON Studio — proceso principal.
 * Ventana sin marco, protocolo neon-media:// con soporte de Range (seek fluido en vídeos grandes),
 * escritura de archivos por posición (exportación y grabación en streaming) y puente Live.
 */
const { app, BrowserWindow, ipcMain, dialog, protocol, shell, screen } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const { LiveBridge } = require('./live-bridge.cjs');

const isDev = !!process.env.VITE_DEV_SERVER_URL;

// Linux en root (contenedores / CI) exige --no-sandbox.
if (process.platform === 'linux' && process.getuid && process.getuid() === 0) {
  app.commandLine.appendSwitch('no-sandbox');
}
// Decodificación por hardware y GPU rasterization cuando el driver lo permite.
app.commandLine.appendSwitch('enable-features', 'VaapiVideoDecoder,VaapiVideoEncoder,CanvasOopRasterization');
app.commandLine.appendSwitch('enable-gpu-rasterization');

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'neon-media',
    privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true, corsEnabled: true, bypassCSP: true },
  },
]);

const MIME = {
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.mkv': 'video/x-matroska',
  '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.opus': 'audio/ogg', '.flac': 'audio/flac',
  '.cube': 'text/plain; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.avif': 'image/avif',
};

/** neon-media://file/<encodeURIComponent(absPath)> → respuesta con Range. */
async function handleMedia(request) {
  const url = new URL(request.url);
  const filePath = decodeURIComponent(url.pathname.slice(1));
  let stat;
  try { stat = await fsp.stat(filePath); } catch { return new Response('Not found', { status: 404 }); }
  const type = MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
  const base = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-cache' };
  const range = request.headers.get('range');
  if (!range) {
    return new Response(fs.createReadStream(filePath), { status: 200, headers: { ...base, 'Content-Length': String(stat.size) } });
  }
  const m = /bytes=(\d*)-(\d*)/.exec(range);
  let start = m && m[1] ? Number(m[1]) : 0;
  let end = m && m[2] ? Number(m[2]) : stat.size - 1;
  if (m && !m[1] && m[2]) { start = Math.max(0, stat.size - Number(m[2])); end = stat.size - 1; }
  end = Math.min(end, stat.size - 1);
  if (start > end) return new Response(null, { status: 416, headers: { ...base, 'Content-Range': `bytes */${stat.size}` } });
  return new Response(fs.createReadStream(filePath, { start, end }), {
    status: 206,
    headers: { ...base, 'Content-Length': String(end - start + 1), 'Content-Range': `bytes ${start}-${end}/${stat.size}` },
  });
}

/** @type {BrowserWindow | null} */
let win = null;
const live = new LiveBridge(() => win);
const sinks = new Map(); // id -> fs.FileHandle
let sinkSeq = 0;

function createWindow() {
  const { width, height } = screen.getPrimaryDisplay().workAreaSize;
  win = new BrowserWindow({
    width: Math.min(1680, width), height: Math.min(1020, height), minWidth: 1100, minHeight: 680,
    frame: false, backgroundColor: '#050507', show: false, title: 'NEON Studio',
    icon: path.join(__dirname, '..', 'build', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false,
    },
  });
  win.once('ready-to-show', () => win && win.show());
  win.on('maximize', () => win && win.webContents.send('win:state', { maximized: true }));
  win.on('unmaximize', () => win && win.webContents.send('win:state', { maximized: false }));
  win.on('closed', () => { live.stop(); win = null; });
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
  if (isDev) win.loadURL(process.env.VITE_DEV_SERVER_URL + (process.env.NEON_DEBUG ? '?debug=1' : ''));
  else win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'), process.env.NEON_DEBUG ? { query: { debug: '1' } } : undefined);
}

app.whenReady().then(() => {
  protocol.handle('neon-media', handleMedia);

  // Ventana
  ipcMain.on('win:minimize', () => win && win.minimize());
  ipcMain.on('win:maximize', () => win && (win.isMaximized() ? win.unmaximize() : win.maximize()));
  ipcMain.on('win:close', () => win && win.close());
  ipcMain.on('win:fullscreen', () => win && win.setFullScreen(!win.isFullScreen()));
  ipcMain.on('win:ontop', (_e, v) => win && win.setAlwaysOnTop(!!v, 'floating'));

  // Diálogos
  ipcMain.handle('dlg:openMedia', async () => {
    const r = await dialog.showOpenDialog(win, {
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Medios', extensions: Object.keys(MIME).filter((e) => e !== '.cube').map((e) => e.slice(1)) }],
    });
    return r.canceled ? [] : r.filePaths;
  });
  ipcMain.handle('dlg:open', async (_e, opts) => {
    const r = await dialog.showOpenDialog(win, { properties: ['openFile'], ...opts });
    return r.canceled ? [] : r.filePaths;
  });
  ipcMain.handle('dlg:save', async (_e, opts) => {
    const r = await dialog.showSaveDialog(win, opts);
    return r.canceled ? null : r.filePath;
  });
  ipcMain.handle('dlg:openProject', async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: 'Proyecto NEON', extensions: ['neon'] }] });
    if (r.canceled || !r.filePaths[0]) return null;
    return { path: r.filePaths[0], json: await fsp.readFile(r.filePaths[0], 'utf8') };
  });

  // Archivos
  ipcMain.handle('fs:writeText', (_e, p, text) => fsp.writeFile(p, text, 'utf8'));
  ipcMain.handle('fs:exists', (_e, p) => fs.existsSync(p));
  ipcMain.handle('fs:userDir', async (_e, sub) => {
    const dir = path.join(app.getPath('videos'), 'NEON Studio', sub || '');
    await fsp.mkdir(dir, { recursive: true });
    return dir;
  });
  ipcMain.handle('fs:reveal', (_e, p) => shell.showItemInFolder(p));
  // Sink posicional: compatible con StreamTarget de mediabunny (write en offset arbitrario).
  ipcMain.handle('sink:open', async (_e, p) => {
    const fh = await fsp.open(p, 'w');
    const id = ++sinkSeq;
    sinks.set(id, fh);
    return id;
  });
  ipcMain.handle('sink:write', async (_e, id, position, data) => {
    const fh = sinks.get(id);
    if (!fh) throw new Error('sink cerrado');
    const buf = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    await fh.write(buf, 0, buf.length, position);
  });
  ipcMain.handle('sink:close', async (_e, id) => {
    const fh = sinks.get(id);
    sinks.delete(id);
    if (fh) await fh.close();
  });

  // Live
  ipcMain.handle('live:start', (_e, opts) => live.start(opts || {}));
  ipcMain.handle('live:stop', () => live.stop());
  ipcMain.handle('live:probe', () => live.probe());

  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('window-all-closed', () => { live.stop(); app.quit(); });
