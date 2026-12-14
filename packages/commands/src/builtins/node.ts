import type { NodeId } from '@bp/model';
import { CommandError } from '../command';
import { defineCommand } from '../registry';
import { nodeDelete } from './delete';
import { nodeInsert } from './insert';
import { ownNode } from '../selection';

export interface MoveArgs {
  ids: NodeId[];
  dx: number;
  dy: number;
}
export interface RenameArgs {
  id: NodeId;
  name: string;
}

declare module '../command' {
  interface CommandArgsMap {
    'node.move': MoveArgs;
    'node.rename': RenameArgs;
  }
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

export const nodeMove = defineCommand<MoveArgs>({
  type: 'node.move',
  label: 'Move',
  isArgs: (a): a is MoveArgs =>
    isObject(a) &&
    Array.isArray(a.ids) &&
    a.ids.length > 0 &&
    a.ids.every((id) => typeof id === 'string') &&
    Number.isFinite(a.dx) &&
    Number.isFinite(a.dy),
  run(draft, { ids, dx, dy }) {
    for (const id of new Set(ids)) {
      const node = ownNode(draft.nodes, id);
      if (!node) {
        throw new CommandError('not_found', `node "${id}" not found`);
      }
      node.transform[4] += dx;
      node.transform[5] += dy;
    }
  },
});

export const nodeRename = defineCommand<RenameArgs>({
  type: 'node.rename',
  label: 'Rename',
  isArgs: (a): a is RenameArgs => isObject(a) && typeof a.id === 'string' && typeof a.name === 'string',
  run(draft, { id, name }) {
    const node = ownNode(draft.nodes, id);
    if (!node) {
      throw new CommandError('not_found', `node "${id}" not found`);
    }
    node.name = name;
  },
});

export const coreCommands = [nodeInsert, nodeMove, nodeRename, nodeDelete] as const;
