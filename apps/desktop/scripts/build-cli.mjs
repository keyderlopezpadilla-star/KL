// Compila el puente stdio `neon` (Go, sin dependencias) para Linux y Windows en resources/cli/<plataforma>/.
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const src = path.resolve(here, '../../cli');
const out = path.resolve(here, '../resources/cli');
const targets = [
  { goos: 'linux', goarch: 'amd64', dir: 'linux', exe: 'neon' },
  { goos: 'windows', goarch: 'amd64', dir: 'win', exe: 'neon.exe' },
  { goos: 'darwin', goarch: 'arm64', dir: 'mac', exe: 'neon' },
];
try { execFileSync('go', ['version'], { stdio: 'ignore' }); } catch { console.warn('⚠ Go no está instalado: se omite el puente stdio (MCP solo por HTTP).'); process.exit(0); }
for (const t of targets) {
  mkdirSync(path.join(out, t.dir), { recursive: true });
  execFileSync('go', ['build', '-trimpath', '-ldflags', '-s -w', '-o', path.join(out, t.dir, t.exe), '.'], {
    cwd: src, stdio: 'inherit', env: { ...process.env, CGO_ENABLED: '0', GOOS: t.goos, GOARCH: t.goarch },
  });
  console.log(`✓ neon ${t.goos}/${t.goarch}`);
}
