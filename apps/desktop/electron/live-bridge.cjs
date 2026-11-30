'use strict';
/**
 * Live Bridge — pantalla del iPhone por USB sin capturadora (Linux).
 *
 * qvh (quicktime_video_hack) activa la configuración USB oculta que usa QuickTime y vuelca
 * el vídeo como H.264 Annex B. Lo redirigimos a una FIFO, separamos NALUs en tiempo real y
 * enviamos access units al renderer, que los decodifica por hardware con WebCodecs.
 * Sin re-codificación: latencia mínima y calidad original.
 */
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const START_CODE = Buffer.from([0, 0, 0, 1]);
const SC3 = Buffer.from([0, 0, 1]);
const APPLE_VENDOR = '05ac';

function which(bin) {
  const dirs = (process.env.PATH || '').split(path.delimiter);
  for (const d of dirs) {
    const p = path.join(d, bin);
    try { fs.accessSync(p, fs.constants.X_OK); return p; } catch { /* sigue */ }
  }
  return null;
}

function findQvh() {
  const candidates = [
    process.env.NEON_QVH_BIN,
    process.resourcesPath && path.join(process.resourcesPath, 'bin', 'qvh'),
    path.join(__dirname, '..', 'resources', 'linux', 'bin', 'qvh'),
  ].filter(Boolean);
  for (const c of candidates) { try { fs.accessSync(c, fs.constants.X_OK); return c; } catch { /* sigue */ } }
  return which('qvh');
}

/** Lista dispositivos Apple conectados leyendo sysfs (sin depender de lsusb). */
function appleUsbDevices() {
  const root = '/sys/bus/usb/devices';
  const out = [];
  try {
    for (const d of fs.readdirSync(root)) {
      try {
        const vendor = fs.readFileSync(path.join(root, d, 'idVendor'), 'utf8').trim();
        if (vendor !== APPLE_VENDOR) continue;
        const read = (f) => { try { return fs.readFileSync(path.join(root, d, f), 'utf8').trim(); } catch { return ''; } };
        out.push({ product: read('product') || 'iPhone', serial: read('serial'), busPath: d });
      } catch { /* no es un dispositivo */ }
    }
  } catch { /* sysfs no disponible */ }
  return out;
}

/** Parser incremental Annex B → access units (una slice por frame, como codifica iOS). */
class AnnexBParser {
  constructor(onUnit, onConfig) {
    this.buf = Buffer.alloc(0);
    this.sps = null;
    this.pps = null;
    this.gotKey = false;
    this.au = null;
    this.lastAu = false;
    this.multiSlice = false;
    this.onUnit = onUnit;
    this.onConfig = onConfig;
  }

  /** Acepta start codes de 3 y 4 bytes (qvh usa 4; otros encoders mezclan ambos). */
  push(chunk) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    let start = this.buf.indexOf(SC3);
    if (start < 0) { if (this.buf.length > 3) this.buf = Buffer.from(this.buf.subarray(this.buf.length - 3)); return; }
    for (;;) {
      const next = this.buf.indexOf(SC3, start + 3);
      if (next < 0) break;
      // Un 0x00 previo al 00 00 01 forma parte del start code de 4 bytes
      const end = next > 0 && this.buf[next - 1] === 0 ? next - 1 : next;
      this.nalu(this.buf.subarray(start + 3, end));
      start = next;
    }
    this.buf = Buffer.from(this.buf.subarray(start));
  }

  nalu(n) {
    if (!n.length) return;
    const type = n[0] & 0x1f;
    if (type === 7) {
      const changed = !this.sps || !this.sps.equals(n);
      this.sps = Buffer.from(n);
      if (changed) this.onConfig(this.sps);
      return;
    }
    if (type === 8) { this.pps = Buffer.from(n); return; }
    if (type !== 1 && type !== 5) return; // SEI, AUD, etc.
    // first_mb_in_slice == 0 (primer bit ue(v) = 1) → empieza un frame nuevo
    const firstSlice = n.length > 1 && (n[1] & 0x80) !== 0;
    if (firstSlice) {
      this.flush();
      this.au = { key: type === 5, nalus: [n] };
      // iOS codifica una slice por frame: si así ha sido hasta ahora, se emite sin esperar (0 frames de latencia)
      if (!this.multiSlice) this.flush();
    } else if (this.au) {
      this.multiSlice = true;
      this.au.nalus.push(n);
    } else if (this.lastAu) {
      // slice adicional de un frame ya emitido (detección tardía de multi-slice): se descarta
      this.multiSlice = true;
    }
  }

  flush() {
    const au = this.au;
    this.au = null;
    if (!au) return;
    this.lastAu = true;
    if (!au.key && !this.gotKey) return; // esperar al primer IDR
    const parts = [];
    if (au.key) {
      if (!this.sps || !this.pps) return;
      this.gotKey = true;
      parts.push(START_CODE, this.sps, START_CODE, this.pps);
    }
    for (const n of au.nalus) parts.push(START_CODE, n);
    this.onUnit(au.key, Buffer.concat(parts));
  }
}

function codecFromSps(sps) {
  const hex = (b) => b.toString(16).padStart(2, '0');
  return `avc1.${hex(sps[1])}${hex(sps[2])}${hex(sps[3])}`;
}

class LiveBridge {
  /** @param {() => import('electron').BrowserWindow | null} getWin */
  constructor(getWin) {
    this.getWin = getWin;
    this.proc = null;
    this.fifo = null;
    this.wav = null;
    this.stream = null;
  }

  send(channel, payload) {
    const w = this.getWin();
    if (w && !w.isDestroyed()) w.webContents.send(channel, payload);
  }

  status(state, extra = {}) { this.send('live:status', { state, ...extra }); }

  probe() {
    const platform = process.platform;
    if (platform !== 'linux') {
      return {
        platform, supported: false, qvh: null, devices: [],
        hint: 'La captura USB sin capturadora no es posible en Windows: Apple no expone el modo pantalla y el protocolo abierto (qvh) no tiene puerto. Usa "Dispositivo de captura" o Linux.',
      };
    }
    const qvh = findQvh();
    return {
      platform, supported: true, qvh, devices: appleUsbDevices(),
      hint: qvh ? null : 'No se encontró qvh. Ejecuta scripts/linux/install-live.sh una vez.',
    };
  }

  start({ udid } = {}) {
    if (this.proc) return { ok: true };
    const info = this.probe();
    if (!info.supported || !info.qvh) {
      this.status('error', { message: info.hint });
      return { ok: false, message: info.hint };
    }
    const tag = `neon-live-${process.pid}-${Date.now()}`;
    this.fifo = path.join(os.tmpdir(), `${tag}.h264`);
    this.wav = path.join(os.tmpdir(), `${tag}.wav`);
    try { execFileSync('mkfifo', [this.fifo]); } catch (e) {
      this.status('error', { message: 'No se pudo crear la FIFO: ' + e.message });
      return { ok: false };
    }

    const parser = new AnnexBParser(
      (key, data) => {
        const ts = Number(process.hrtime.bigint() / 1000n);
        this.send('live:frame', { key, ts, data });
      },
      (sps) => this.status('config', { codec: codecFromSps(sps) }),
    );

    this.stream = fs.createReadStream(this.fifo, { highWaterMark: 1 << 18 });
    this.stream.on('data', (c) => parser.push(c));
    this.stream.on('error', (e) => this.send('live:log', `fifo: ${e.message}`));

    const args = ['record', this.fifo, this.wav];
    if (udid) args.push(`--udid=${udid}`);
    this.proc = spawn(info.qvh, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const log = (b) => {
      for (const line of b.toString().split('\n')) {
        if (!line.trim()) continue;
        this.send('live:log', line.trim());
        if (/no .*device|device not found|could not find/i.test(line)) this.status('error', { message: 'iPhone no detectado. Conéctalo, desbloquéalo y pulsa "Confiar".' });
        if (/access denied|permission|LIBUSB_ERROR_ACCESS/i.test(line)) this.status('error', { message: 'Sin permisos USB. Ejecuta scripts/linux/install-live.sh (regla udev).' });
      }
    };
    this.proc.stdout.on('data', log);
    this.proc.stderr.on('data', log);
    this.proc.on('exit', (code, signal) => {
      this.proc = null;
      this.cleanup();
      this.status('stopped', { code, signal });
    });
    this.proc.on('error', (e) => this.status('error', { message: e.message }));
    this.status('connecting');
    return { ok: true };
  }

  stop() {
    const p = this.proc;
    if (!p) { this.cleanup(); return; }
    // SIGINT: qvh desactiva la config USB del iPhone antes de salir.
    p.kill('SIGINT');
    const t = setTimeout(() => { if (this.proc === p) p.kill('SIGKILL'); }, 3000);
    p.once('exit', () => clearTimeout(t));
  }

  cleanup() {
    if (this.stream) { this.stream.destroy(); this.stream = null; }
    if (this.fifo) {
      // Desbloquea un open() de lectura pendiente si qvh nunca llegó a escribir.
      try { const fd = fs.openSync(this.fifo, fs.constants.O_WRONLY | fs.constants.O_NONBLOCK); fs.closeSync(fd); } catch { /* sin lector */ }
      try { fs.unlinkSync(this.fifo); } catch { /* ya borrada */ }
      this.fifo = null;
    }
    if (this.wav) { try { fs.unlinkSync(this.wav); } catch { /* ok */ } this.wav = null; }
  }
}

module.exports = { LiveBridge, AnnexBParser, codecFromSps };
