import type { BpDocument, IdGenerator } from '@bp/model';
import type { Draft } from 'immer';
import type { Selection, SelectionInput } from './selection';

export interface CommandContext {
  /** Selection when the command started. */
  readonly selection: Selection;
  /** Becomes `selectionAfter`; pruned and normalized. */
  setSelection(next: SelectionInput): void;
  readonly ids: IdGenerator;
}

export interface CommandDefinition<A = void> {
  /** Dotted, lowercase, unique: 'node.move'. */
  readonly type: string;
  /** Noun phrase, Title Case: 'Move', 'Rename'. */
  readonly label: string | ((args: A) => string);
  /** Required for commands reachable from plugins: rejects untrusted args before `run`. */
  readonly isArgs?: (args: unknown) => args is A;
  run(draft: Draft<BpDocument>, args: A, ctx: CommandContext): void;
}

const TYPE_PATTERN = /^[a-z][a-zA-Z0-9]*(\.[a-z][a-zA-Z0-9]*)+$/;

export function defineCommand<A = void>(def: CommandDefinition<A>): CommandDefinition<A> {
  if (!TYPE_PATTERN.test(def.type)) {
    throw new TypeError(`invalid command type "${def.type}": expected dotted names such as "node.move"`);
  }
  return def;
}

export class CommandRegistry {
  // oxlint-disable-next-line no-explicit-any
  private readonly defs = new Map<string, CommandDefinition<any>>();

  // oxlint-disable-next-line no-explicit-any
  register(...defs: CommandDefinition<any>[]): void {
    for (const def of defs) {
      if (this.defs.has(def.type)) {
        throw new Error(`command "${def.type}" is already registered`);
      }
      this.defs.set(def.type, def);
    }
  }

  // oxlint-disable-next-line no-explicit-any
  get(type: string): CommandDefinition<any> | undefined {
    return this.defs.get(type);
  }
}
