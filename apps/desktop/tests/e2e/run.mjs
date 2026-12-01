// E2E de NEON Studio: lanza la app real (Electron) y recorre el flujo de edición completo.
// Requisitos: build hecho (npm run build), ffmpeg/ffprobe en PATH y, en Linux sin pantalla, xvfb-run.
//   xvfb-run -a npm run test:e2e
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright-core';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'neon-e2e-'));
const media = path.join(work, 'media');
fs.mkdirSync(media);
const ff = (...a) => execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...a]);

// ——— Medios sintéticos ———
ff('-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-t', '4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', path.join(media, 'a.mp4'));
ff('-f', 'lavfi', '-i', 'mandelbrot=size=960x540:rate=30', '-t', '3', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', path.join(media, 'b.mp4'));
ff('-f', 'lavfi', '-i', "aevalsrc='0.9*sin(2*PI*80*t)*exp(-30*mod(t,0.5))':s=44100:d=6", '-c:a', 'libmp3lame', path.join(media, 'beat.mp3'));
ff('-f', 'lavfi', '-i', 'color=c=0x00ff00:size=640x480,drawbox=x=160:y=120:w=320:h=240:color=red:t=fill', '-frames:v', '1', path.join(media, 'key.png'));
const n = 9, cube = ['LUT_3D_SIZE 9'];
for (let b = 0; b < n; b++) for (let g = 0; g < n; g++) for (let r = 0; r < n; r++) cube.push(`${Math.min(1, r / 8 * 1.1)} ${g / 8 * 0.95} ${Math.min(1, b / 8 * 0.8 + 0.1)}`);
fs.writeFileSync(path.join(media, 'warm.cube'), cube.join('\n'));

let failures = 0;
const check = (name, ok, info = '') => { console.log(`${ok ? '✔' : '✘'} ${name}${info ? ' — ' + info : ''}`); if (!ok) failures++; };

const app = await electron.launch({
  cwd: appDir,
  args: ['.', '--no-sandbox', ...(process.platform === 'linux' ? ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : [])],
  env: { ...process.env, NEON_E2E: '1', NEON_DEBUG: '1', HOME: work, USERPROFILE: work },
});
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(e.message));
await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1600, 960));
await win.waitForFunction(() => !!window.__neon, null, { timeout: 20000 });
const ev = (fn, arg) => win.evaluate(fn, arg);

try {
  // 1 · Importar y montar (pista magnética desactivada para comprobar arrastres libres)
  const r1 = await ev(async (dir) => {
    const n = window.__neon; const S = () => n.store.getState();
    S().set('magnet', false);
    const [a, b, beat, key] = await n.media.importPaths(['a.mp4', 'b.mp4', 'beat.mp3', 'key.png'].map((f) => dir + '/' + f));
    window.__a = { a, b, beat, key };
    const ca = S().addClipFromAsset(a.id), cb = S().addClipFromAsset(b.id), cm = S().addClipFromAsset(beat.id, 0);
    window.__c = { ca, cb, cm };
    return { clips: S().project.clips.map((c) => [c.label, +c.start.toFixed(2), +c.duration.toFixed(2)]), durA: a.duration, thumbs: a.thumbs.length, peaks: beat.peaks.length };
  }, media);
  check('importar y añadir', r1.clips.length === 3 && Math.abs(r1.durA - 4) < 0.05, JSON.stringify(r1.clips));
  check('miniaturas y forma de onda', r1.thumbs > 0 && r1.peaks > 0);

  // 2 · Arrastrar con el ratón: un gesto = un paso de deshacer
  // Se arrastra el segundo clip (el primero no puede avanzar sin pisarlo: el imán de solapes lo impide)
  const clipBox = await win.locator('.clip.video').nth(1).boundingBox();
  const startOf = () => ev(() => window.__neon.store.getState().project.clips.find((c) => c.id === window.__c.cb).start);
  await win.mouse.move(clipBox.x + 40, clipBox.y + clipBox.height / 2);
  await win.mouse.down();
  for (let i = 1; i <= 10; i++) await win.mouse.move(clipBox.x + 40 + i * 4, clipBox.y + clipBox.height / 2);
  await win.mouse.up();
  await win.waitForTimeout(100);
  const moved = await startOf();
  await ev(() => window.__neon.store.getState().undo());
  check('arrastrar mueve el clip', Math.abs(moved - 4.5) < 0.05, `start=${moved.toFixed(3)}`);
  check('arrastre completo = un deshacer', (await startOf()) === 4);

  // 3 · Recortar por el borde
  const box2 = await win.locator('.clip.video').first().boundingBox();
  await win.mouse.move(box2.x + box2.width - 3, box2.y + box2.height / 2);
  await win.mouse.down();
  await win.mouse.move(box2.x + box2.width - 83, box2.y + box2.height / 2, { steps: 6 });
  await win.mouse.up();
  await win.waitForTimeout(100);
  const dur = await ev(() => window.__neon.store.getState().project.clips.find((c) => c.id === window.__c.ca).duration);
  check('recortar borde derecho', Math.abs(dur - 3) < 0.05, `dur=${dur.toFixed(3)}`);

  // 4 · Pista magnética: al activarla se cierran los huecos
  const gap = await ev(() => { const S = window.__neon.store.getState(); S.set('magnet', true); S.compact(); const p = window.__neon.store.getState().project; const b = p.clips.find((c) => c.id === window.__c.cb); return b.start; });
  check('pista magnética', Math.abs(gap - 3) < 0.05, `b.start=${gap}`);

  // 5 · Herramientas del editor
  const r5 = await ev(async (dir) => {
    const n = window.__neon; const S = () => n.store.getState(); const c = window.__c;
    S().updateClip(c.cb, (x) => { x.xfade = { type: 'dissolve', duration: 0.5 }; x.filter = 'cyber'; x.mask = { ...x.mask, type: 'circle', width: 0.8, height: 0.8 }; });
    S().updateClip(c.ca, (x) => { x.curve = { preset: 'hero', points: [1, 1, 0.25, 0.2, 0.25, 1, 1] }; });
    S().setPlayhead(0.5);
    const fx = S().addEffect('vhs');
    const sh = S().addShape('star');
    const tx = S().addTextClip(0);
    const lut = await n.lut.loadLut(dir + '/warm.cube');
    S().mutate((p) => { p.luts.push(lut); p.clips.find((x) => x.id === c.cb).lut = { id: lut.id, amount: 1 }; });
    const beatInfo = (() => { const cl = S().project.clips.find((x) => x.id === c.cm); const as = S().assets[cl?.assetId]; return { cl: !!cl, peaks: as?.peaks.length, rate: as?.peaksRate }; })();
    n.tools.detectBeats(c.cm, 0.5);
    const toastAfterBeats = S().toast?.text;
    S().extractAudio(c.ca);
    S().setPlayhead(1);
    await n.tools.freezeFrame(c.ca, 1);
    S().select([c.cb]); S().copyAttributes(); S().select([c.ca]); S().pasteAttributes();
    const p = S().project;
    return { fx: !!fx, sh: !!sh, tx: !!tx, markers: p.markers.length, muted: p.clips.find((x) => x.id === c.ca).muted, frozen: p.clips.some((x) => x.label === 'Congelado'), pasted: p.clips.find((x) => x.id === c.ca).filter, errors: S().toast?.tone === 'error' ? S().toast.text : null, beatInfo, toastAfterBeats };
  }, media);
  check('efecto, forma y texto', r5.fx && r5.sh && r5.tx);
  check('detectar ritmo', r5.markers >= 8, `${r5.markers} marcas · ${JSON.stringify(r5.beatInfo)} · ${r5.toastAfterBeats}`);
  check('separar audio', r5.muted);
  check('congelar fotograma', r5.frozen);
  check('pegar efectos', r5.pasted === 'cyber');
  check('sin errores de invariantes', !r5.errors, r5.errors ?? '');

  // 6 · Deshacer hasta el principio y rehacer hasta el final
  const r6 = await ev(() => {
    const S = () => window.__neon.store.getState();
    const end = JSON.stringify(S().project);
    let n = 0; while (S().canUndo && n < 500) { S().undo(); n++; }
    const empty = S().project.clips.length;
    let m = 0; while (S().canRedo && m < 500) { S().redo(); m++; }
    return { n, m, empty, same: JSON.stringify(S().project) === end };
  });
  check('deshacer/rehacer completo', r6.empty === 0 && r6.same && r6.n === r6.m, JSON.stringify(r6));

  // 7 · Exportación (vídeo, fotograma y audio)
  const out = path.join(work, 'out.mp4');
  const r7 = await ev(async (o) => {
    const n = window.__neon; const s = n.store.getState();
    await n.exportProject(s.project, s.assets, { width: 640, height: 360, fps: 15, quality: 'medium', path: o.out, signal: new AbortController().signal, onProgress: () => {} });
    const png = await n.exportMod.exportFrame(s.project, s.assets, 1.2, 640, 360);
    await n.exportMod.exportAudio(s.project, s.assets, o.m4a, new AbortController().signal);
    return { png: png.size, dur: s.project.clips.reduce((m, c) => Math.max(m, c.start + c.duration), 0) };
  }, { out, m4a: path.join(work, 'out.m4a') });
  const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name,width,height:format=duration', '-of', 'json', out]).toString());
  const v = probe.streams.find((s) => s.codec_name === 'h264'), a = probe.streams.find((s) => s.codec_name === 'aac');
  check('exportar MP4 H.264 + AAC', !!v && !!a && v.width === 640 && Math.abs(+probe.format.duration - r7.dur) < 0.2, `${probe.format.duration}s / ${r7.dur}s`);
  check('exportar fotograma PNG', r7.png > 10000);
  check('exportar solo audio', fs.statSync(path.join(work, 'out.m4a')).size > 10000);
  check('sin errores de página', errors.length === 0, errors.join(' | '));
} catch (e) {
  check('excepción', false, e.stack ?? String(e));
} finally {
  await Promise.race([app.close(), new Promise((r) => setTimeout(r, 4000))]);
  fs.rmSync(work, { recursive: true, force: true });
}
console.log(failures ? `\n${failures} fallo(s)` : '\nTodo correcto');
process.exit(failures ? 1 : 0);
