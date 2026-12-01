/** Errores estructurados: código estable + mensaje + cómo arreglarlo (lo leen humanos y agentes). */
export type ErrorCode =
  | 'BAD_ARGS'
  | 'UNKNOWN_COMMAND'
  | 'NOT_FOUND'
  | 'INVARIANT'
  | 'REVISION_CONFLICT'
  | 'NOTHING_TO_UNDO'
  | 'NOTHING_TO_REDO'
  | 'LOCKED'
  | 'CONFIRM_REQUIRED';

export class NeonError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly fix?: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'NeonError';
  }
  toJSON() { return { code: this.code, message: this.message, fix: this.fix, details: this.details }; }
}

export const isNeonError = (e: unknown): e is NeonError => e instanceof NeonError;
