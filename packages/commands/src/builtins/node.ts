import { isContainer, type BpDocument, NodeSchema, type Node, type NodeId, type Id } from '@bp/model';
import { original } from 'immer';
import { CommandError } from '../command';
import { defineCommand } from '../registry';
import { nodeDelete } from './delete';
import { findPageId, ownNode } from '../selection';

export interface InsertArgs {
  /** A node (container) or a page. */
  parentId: NodeId | Id;
  /** Defaults to the end (top of the z-order). */
  index?: number;
  node: Node;
}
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
    'node.insert': InsertArgs;
    'node.move': MoveArgs;
    'node.rename': RenameArgs;
  }
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

export const nodeInsert = defineCommand<InsertArgs>({
  type: 'node.insert',
  label: (args) => labelFor(args.node.type),
  isArgs: (a): a is InsertArgs =>
    isObject(a) &&
    typeof a.parentId === 'string' &&
    (a.index === undefined || (Number.isInteger(a.index) && (a.index as number) >= 0)) &&
    NodeSchema.safeParse(a.node).success,
  run(draft, { parentId, index, node }, ctx) {
    if (ownNode(draft.nodes, node.id)) {
      throw new CommandError('duplicate_id', `node "${node.id}" already exists`);
    }
    if (node.id in draft.nodes) {
      throw new CommandError('invalid_args', `"${node.id}" is a reserved id`);
    }
    if (isContainer(node) && node.children.length > 0) {
      throw new CommandError('invalid_args', 'an inserted container must start with no children');
    }
    const page = draft.pages.find((p) => p.id === parentId);
    const parent = page ?? ownNode(draft.nodes, parentId);
    if (!parent) {
      throw new CommandError('not_found', `parent "${parentId}" not found`);
    }
    if (!page && !isContainer(parent as Node)) {
      throw new CommandError('not_container', `"${parentId}" cannot have children`);
    }
    const children = (parent as { children: string[] }).children;
    const at = index ?? children.length;
    if (at > children.length) {
      throw new CommandError('bad_index', `index ${at} is past the end (${children.length})`);
    }
    // Clone so Immer's auto-freeze doesn't freeze the caller's object.
    draft.nodes[node.id] = JSON.parse(JSON.stringify(node)) as Node;
    const stack = (parent as { layout?: { stack?: { spacing: number; gaps?: number[] } } }).layout?.stack;
    if (stack?.gaps && children.length > 0) {
      stack.gaps.splice(at, 0, stack.spacing); // keep gaps.length === children - 1
    }
    children.splice(at, 0, node.id);
    const pageId = page ? page.id : findPageId(original(draft) as BpDocument, parentId, ctx.selection.pageId);
    ctx.setSelection({ pageId, ids: [node.id] });
  },
});

/** "Rectangle", "Symbol Master": the node type as a Title Case noun phrase. */
function labelFor(type: string): string {
  const words = type.replace(/([A-Z])/g, ' $1').trim();
  return words.charAt(0).toUpperCase() + words.slice(1).replace(/ ([a-z])/g, (_, c: string) => ' ' + c.toUpperCase());
}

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
