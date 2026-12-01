import type { StreamTargetChunk } from 'mediabunny';

/** Puente tipado hacia el proceso principal (electron/preload.cjs). null en navegador. */

export interface LiveProbe { platform: string; supported: boolean; qvh: string | null; devices: { product: string; serial: string }[]; hint: string | null }
export type LiveStatus =
  | { state: 'connecting' }
  | { state: 'config'; codec: string }
  | { state: 'error'; message: string }
  | { state: 'stopped'; code: number | null; signal: string | null };
export interface LiveFrame { key: boolean; ts: number; data: Uint8Array }

export interface McpSession { id: string; client: string; since: number }
export interface McpInfo { running: boolean; port: number; url: string; sessions: McpSession[]; roots: string[]; authFile: string; cli: { path: string | null; userData: string } }
export interface McpRequest { id: number; kind: 'list' | 'call'; name?: string; args?: Record<string, unknown>; client?: string; session?: string }
export interface McpToolResult { content: ({ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string })[]; isError?: boolean; structuredContent?: Record<string, unknown> }

export interface NeonNative {
  platform: 'linux' | 'win32' | 'darwin';
  win: { minimize(): void; maximize(): void; close(): void; fullscreen(): void; setOnTop(v: boolean): void; onState(cb: (s: { maximized: boolean }) => void): () => void };
  dialog: {
    openMedia(): Promise<string[]>;
    open(opts: { title?: string; filters?: { name: string; extensions: string[] }[] }): Promise<string[]>;
    save(opts: { title?: string; defaultPath?: string; filters?: { name: string; extensions: string[] }[] }): Promise<string | null>;
    openProject(): Promise<{ path: string; json: string } | null>;
  };
  fs: { pathForFile(f: File): string; writeText(p: string, t: string): Promise<void>; exists(p: string): Promise<boolean>; userDir(sub?: string): Promise<string>; reveal(p: string): Promise<void> };
  sink: { open(p: string): Promise<number>; write(id: number, position: number, data: Uint8Array): Promise<void>; close(id: number): Promise<void> };
  mcp: {
    info(): Promise<McpInfo>;
    secret(): Promise<{ token: string }>;
    rotate(): Promise<McpInfo>;
    setProjectDir(dir: string | null): void;
    respond(id: number, result: unknown): void;
    ready(on: boolean): void;
    onRequest(cb: (r: McpRequest) => void): () => void;
    onSessions(cb: (s: McpSession[]) => void): () => void;
  };
  live: {
    probe(): Promise<LiveProbe>;
    start(opts?: { udid?: string }): Promise<{ ok: boolean; message?: string }>;
    stop(): Promise<void>;
    on(ch: 'live:frame', cb: (f: LiveFrame) => void): () => void;
    on(ch: 'live:status', cb: (s: LiveStatus) => void): () => void;
    on(ch: 'live:log', cb: (line: string) => void): () => void;
  };
}

declare global { interface Window { neon?: NeonNative } }

export const native: NeonNative | null = typeof window !== 'undefined' ? window.neon ?? null : null;

export const mediaUrlForPath = (p: string) => `neon-media://file/${encodeURIComponent(p)}`;

/** WritableStream posicional → archivo en disco (para StreamTarget de mediabunny). */
export async function diskWritable(path: string): Promise<{ stream: WritableStream<StreamTargetChunk>; done: () => Promise<void> }> {
  if (!native) throw new Error('Escritura a disco solo disponible en la app de escritorio');
  const id = await native.sink.open(path);
  const stream = new WritableStream<StreamTargetChunk>({
    write: (chunk) => native!.sink.write(id, chunk.position, chunk.data),
  });
  return { stream, done: () => native!.sink.close(id) };
}
