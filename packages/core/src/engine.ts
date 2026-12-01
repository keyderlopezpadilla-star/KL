import { applyPatches, enablePatches, produceWithPatches, setAutoFreeze, type Patch } from 'immer';
import { commandRegistry, type ArgsOf, type CommandContext, type CommandName, type ResultOf } from './commands';
import { NeonError } from './errors';
import { newViolations, validateProject, type AssetMeta } from './invariants';
import type { Project } from './types';

enablePatches();
setAutoFreeze(false);

/** Quién hizo un cambio. La UI es `user`; cada cliente MCP es un `agent` con su nombre. */
export type Origin = { kind: 'user' } | { kind: 'agent'; client: string; session?: string };

export interface Commit {
  /** Revisión del documento tras este commit */
  rev: number;
  origin: Origin;
  label: string;
  at: number;
  patches: Patch[];
  inverse: Patch[];
}

export interface RunOptions { origin?: Origin; expectedRev?: number; dryRun?: boolean; /** 'tx': forma parte del gesto en curso */ mode?: 'commit' | 'tx' }
export interface RunResult<R> { rev: number; result: R; applied: boolean }

interface Tx { label: string; origin: Origin; patches: Patch[]; inverse: Patch[] }

type Listener = (doc: Project, rev: number) => void;

const USER: Origin = { kind: 'user' };
const MAX_HISTORY = 300;

/**
 * Motor de documento: único escritor del proyecto.
 * - Todo cambio produce parches immer y su inversa → deshacer exacto sin copiar el proyecto.
 * - Cada commit valida invariantes; si introduce una violación nueva se revierte entero.
 * - Transacciones: un gesto continuo (arrastrar, deslizar) agrupa muchos cambios en un paso de deshacer.
 * - `rev` crece con cada cambio: los agentes la usan para detectar ediciones concurrentes.
 */
export class DocumentEngine {
  private _doc: Project;
  private _rev = 0;
  private past: Commit[] = [];
  private future: Commit[] = [];
  private tx: Tx | null = null;
  private txBaseline: ReturnType<typeof validateProject> = [];
  private listeners = new Set<Listener>();

  constructor(doc: Project, private ctx: () => CommandContext) {
    this._doc = doc;
  }

  get doc() { return this._doc; }
  get rev() { return this._rev; }
  get canUndo() { return this.past.length > 0 || !!this.tx?.patches.length; }
  get canRedo() { return this.future.length > 0; }
  get inTransaction() { return !!this.tx; }
  history(limit = 50) { return this.past.slice(-limit).map(({ rev, origin, label, at }) => ({ rev, origin, label, at })); }

  subscribe(fn: Listener) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  private emit() { for (const l of this.listeners) l(this._doc, this._rev); }

  /** Sustituye el documento (abrir/nuevo proyecto): vacía el historial. */
  load(doc: Project) {
    this.tx = null;
    this._doc = doc;
    this.past = [];
    this.future = [];
    this._rev++;
    this.emit();
  }

  private validate(before: Project, after: Project) {
    const assets = this.ctx().assets;
    return newViolations(validateProject(before, assets), validateProject(after, assets));
  }

  private record(c: Omit<Commit, 'rev' | 'at'>) {
    this.past.push({ ...c, rev: this._rev, at: Date.now() });
    if (this.past.length > MAX_HISTORY) this.past.splice(0, this.past.length - MAX_HISTORY);
    this.future = [];
  }

  /**
   * Aplica una receta.
   * - mode 'commit': un paso de historial, validado ya.
   * - mode 'tx': se suma a la transacción abierta (o abre una implícita) y se valida al cerrarla.
   */
  edit<R>(label: string, recipe: (d: Project) => R, opts: { origin?: Origin; mode?: 'commit' | 'tx'; dryRun?: boolean } = {}): R {
    const origin = opts.origin ?? USER;
    const mode = opts.mode ?? 'commit';
    if (mode === 'commit') this.end();
    let result!: R;
    const before = this._doc;
    const [next, patches, inverse] = produceWithPatches(before, (d) => { result = recipe(d as Project); });
    if (!patches.length) return result;
    if (mode === 'commit' || opts.dryRun) {
      const bad = this.validate(before, next);
      if (bad.length) throw new NeonError('INVARIANT', bad.map((v) => v.message).join(' · '), 'Corrige los argumentos; el proyecto no ha cambiado', bad);
      if (opts.dryRun) return result;
      this._doc = next;
      this._rev++;
      this.record({ origin, label, patches, inverse });
    } else {
      if (!this.tx) this.begin(label, origin);
      this.tx!.patches.push(...patches);
      this.tx!.inverse.unshift(...inverse);
      this._doc = next;
      this._rev++;
    }
    this.emit();
    return result;
  }

  /** Ejecuta un comando registrado (validación zod de argumentos + invariantes). */
  run<N extends CommandName>(name: N, args: ArgsOf<N>, opts: RunOptions = {}): RunResult<ResultOf<N>> {
    const cmd = commandRegistry.get(name);
    if (!cmd) throw new NeonError('UNKNOWN_COMMAND', `Comando desconocido: ${name}`);
    const parsed = cmd.args.safeParse(args);
    if (!parsed.success) {
      throw new NeonError('BAD_ARGS', parsed.error.issues.map((i) => `${i.path.join('.') || 'args'}: ${i.message}`).join('; '), 'Revisa el esquema del comando', parsed.error.issues);
    }
    if (opts.expectedRev !== undefined && opts.expectedRev !== this._rev) {
      throw new NeonError('REVISION_CONFLICT', `El proyecto cambió (rev ${this._rev}, esperabas ${opts.expectedRev})`, 'Vuelve a leer el proyecto y reaplica tu cambio', { currentRev: this._rev });
    }
    const before = this._rev;
    const result = this.edit(cmd.label(parsed.data), (d) => cmd.apply(d, parsed.data, this.ctx()), { origin: opts.origin, dryRun: opts.dryRun, mode: opts.mode }) as ResultOf<N>;
    return { rev: this._rev, result, applied: !opts.dryRun && this._rev !== before };
  }

  /** Abre una transacción (gesto continuo). Cierra la anterior si la hubiera. */
  begin(label = 'Editar', origin: Origin = USER) {
    this.end();
    this.tx = { label, origin, patches: [], inverse: [] };
    this.txBaseline = validateProject(this._doc, this.ctx().assets);
  }

  /** Cierra la transacción: valida y la convierte en un paso de historial, o la revierte entera. */
  end(): { committed: boolean; reverted?: NeonError } {
    const tx = this.tx;
    this.tx = null;
    if (!tx || !tx.patches.length) return { committed: false };
    const bad = newViolations(this.txBaseline, validateProject(this._doc, this.ctx().assets));
    if (bad.length) {
      this._doc = applyPatches(this._doc, tx.inverse);
      this._rev++;
      this.emit();
      return { committed: false, reverted: new NeonError('INVARIANT', bad.map((v) => v.message).join(' · '), 'El gesto se ha deshecho', bad) };
    }
    this.record({ origin: tx.origin, label: tx.label, patches: tx.patches, inverse: tx.inverse });
    return { committed: true };
  }

  /** Descarta la transacción abierta y devuelve el documento a su estado anterior (lotes todo-o-nada). */
  abort() {
    const tx = this.tx;
    this.tx = null;
    if (!tx || !tx.patches.length) return;
    this._doc = applyPatches(this._doc, tx.inverse);
    this._rev++;
    this.emit();
  }

  /** Número de pasos en el historial (marca para revertir una sesión de agente). */
  get historySize() { return this.past.length; }

  /** Deshace hasta dejar `size` pasos en el historial (revertir todo lo de una sesión). */
  undoTo(size: number) {
    this.end();
    let n = 0;
    while (this.past.length > Math.max(0, size)) { this.undo(); n++; }
    return n;
  }

  /** Último commit (para describir qué acaba de cambiar). */
  last() { const c = this.past[this.past.length - 1]; return c ? { rev: c.rev, origin: c.origin, label: c.label, at: c.at } : null; }

  undo() {
    this.end();
    const c = this.past.pop();
    if (!c) throw new NeonError('NOTHING_TO_UNDO', 'No hay nada que deshacer');
    this._doc = applyPatches(this._doc, c.inverse);
    this._rev++;
    this.future.unshift(c);
    this.emit();
    return { label: c.label, origin: c.origin };
  }

  redo() {
    this.end();
    const c = this.future.shift();
    if (!c) throw new NeonError('NOTHING_TO_REDO', 'No hay nada que rehacer');
    this._doc = applyPatches(this._doc, c.patches);
    this._rev++;
    this.past.push(c);
    this.emit();
    return { label: c.label, origin: c.origin };
  }
}

export type { AssetMeta };
