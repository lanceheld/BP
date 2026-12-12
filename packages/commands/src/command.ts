import type { ValidationIssue } from '@bp/model';

/** A named, serializable intent to change the document. */
export interface Command<K extends string = string> {
  readonly type: K;
  readonly args?: unknown;
}

export function isCommand(value: unknown): value is Command {
  return typeof value === 'object' && value !== null && typeof (value as { type?: unknown }).type === 'string';
}

/**
 * Maps command type to argument type for compile-time checked `dispatch`. Each command module
 * adds its entry with declaration merging.
 */
// oxlint-disable-next-line no-empty-interface
export interface CommandArgsMap {}

/** A command refused to run (or the bus refused it); nothing changed. Returned, never thrown, by dispatch. */
export class CommandError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'CommandError';
    this.code = code;
  }
}

/** The document produced by a command failed validation (see the editor's `validate` option). */
export class CommandValidationError extends Error {
  readonly issues: readonly ValidationIssue[];
  constructor(issues: readonly ValidationIssue[]) {
    super(`command produced an invalid document: ${issues[0]?.message ?? 'unknown issue'}`);
    this.name = 'CommandValidationError';
    this.issues = issues;
  }
}
