import { uid } from './defaults';
import { mediaUrlForPath } from './native';

/** LUTs 3D (.cube) parseados a RGBA8, compartidos por todos los compositores. */
export const lutStore = new Map<string, { n: number; data: Uint8Array; name: string }>();

export function parseCube(text: string): { n: number; data: Uint8Array } {
  let n = 0;
  let dmin = [0, 0, 0], dmax = [1, 1, 1];
  const vals: number[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const up = line.toUpperCase();
    if (up.startsWith('LUT_3D_SIZE')) { n = parseInt(line.split(/\s+/)[1], 10); continue; }
    if (up.startsWith('DOMAIN_MIN')) { dmin = line.split(/\s+/).slice(1, 4).map(Number); continue; }
    if (up.startsWith('DOMAIN_MAX')) { dmax = line.split(/\s+/).slice(1, 4).map(Number); continue; }
    if (/^[A-Z_]/.test(up)) continue; // TITLE, LUT_1D_SIZE…
    const p = line.split(/\s+/).map(Number);
    if (p.length >= 3 && p.every((v) => Number.isFinite(v))) vals.push(p[0], p[1], p[2]);
  }
  if (!n || vals.length < n * n * n * 3) throw new Error('Archivo .cube no válido (se requiere LUT 3D)');
  const data = new Uint8Array(n * n * n * 4);
  for (let i = 0; i < n * n * n; i++) {
    for (let c = 0; c < 3; c++) {
      const v = (vals[i * 3 + c] - dmin[c]) / Math.max(1e-6, dmax[c] - dmin[c]);
      data[i * 4 + c] = Math.round(Math.min(1, Math.max(0, v)) * 255);
    }
    data[i * 4 + 3] = 255;
  }
  return { n, data };
}

export async function loadLut(path: string, id = uid('l_')) {
  const text = await (await fetch(mediaUrlForPath(path))).text();
  const { n, data } = parseCube(text);
  const name = path.split(/[\\/]/).pop()!.replace(/\.cube$/i, '');
  lutStore.set(id, { n, data, name });
  return { id, name, path };
}

export async function loadLutText(text: string, name: string, id = uid('l_')) {
  const { n, data } = parseCube(text);
  lutStore.set(id, { n, data, name });
  return { id, name };
}
