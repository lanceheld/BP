import type { Selection } from '@bp/commands';
import { createDocument, createNode, type BpDocument, type NodeId } from '@bp/model';
import type { HitResult } from '@bp/render';
import { describe, expect, it } from 'vitest';
import type { CanvasHit } from './CanvasView';
import { pickNode, selectionForContextMenu } from './pick';

// Page: artboard `ab` with a rectangle `r` and a group `g` (members `m1`, and a group `g2` with `m2`); a group `pg`
// on the pasteboard with `p`.
function makeDoc(): BpDocument {
  const doc = createDocument(() => 'doc');
  const page = doc.pages[0] as BpDocument['pages'][number];
  const add = (node: ReturnType<typeof createNode>) => {
    doc.nodes[node.id] = node;
  };
  add(createNode('artboard', { id: 'ab', children: ['r', 'g'] }));
  add(createNode('rectangle', { id: 'r' }));
  add(createNode('group', { id: 'g', children: ['m1', 'g2'] }));
  add(createNode('rectangle', { id: 'm1' }));
  add(createNode('group', { id: 'g2', children: ['m2'] }));
  add(createNode('rectangle', { id: 'm2' }));
  add(createNode('group', { id: 'pg', children: ['p'] }));
  add(createNode('rectangle', { id: 'p' }));
  page.children.push('ab', 'pg');
  return doc;
}
const doc = makeDoc();

const node = (path: NodeId[], part: HitResult['part'] = 'fill'): CanvasHit => ({
  kind: 'node',
  hit: { id: path[path.length - 1] as NodeId, path, part },
});
const HANDLE: CanvasHit = { kind: 'handle', handle: 'nw' };
const TITLE: CanvasHit = { kind: 'artboardTitle', id: 'ab' };
const BACKGROUND = node(['ab'], 'background');
const sel = (ids: NodeId[], focusedGroupId: NodeId | null = null): Selection => ({
  pageId: doc.pages[0]?.id as string,
  ids,
  focusedGroupId,
});

describe('pickNode', () => {
  it.each<[string, CanvasHit | null, NodeId | null, ReturnType<typeof pickNode>]>([
    ['no hit', null, null, null],
    ['a handle', HANDLE, null, null],
    ['an artboard title', TITLE, null, { id: 'ab', focusedGroupId: null }],
    ['an artboard title, with a focused group', TITLE, 'g', { id: 'ab', focusedGroupId: null }],
    ['the artboard background', BACKGROUND, null, { id: 'ab', focusedGroupId: null }],
    ['an object in an artboard', node(['ab', 'r']), null, { id: 'r', focusedGroupId: null }],
    ['an object in a group: the group', node(['ab', 'g', 'm1']), null, { id: 'g', focusedGroupId: null }],
    ['deep in nested groups: the top group', node(['ab', 'g', 'g2', 'm2']), null, { id: 'g', focusedGroupId: null }],
    ['a group outside artboards', node(['pg', 'p']), null, { id: 'pg', focusedGroupId: null }],
    ['inside the focused group: its child', node(['ab', 'g', 'm1']), 'g', { id: 'm1', focusedGroupId: 'g' }],
    ['inside the focused group: the next level', node(['ab', 'g', 'g2', 'm2']), 'g', { id: 'g2', focusedGroupId: 'g' }],
    ['outside the focused group: the top level', node(['ab', 'r']), 'g', { id: 'r', focusedGroupId: null }],
    ['outside the focused group, in another group', node(['pg', 'p']), 'g', { id: 'pg', focusedGroupId: null }],
    ['the focused group itself is the hit: top level', node(['ab', 'g']), 'g', { id: 'g', focusedGroupId: null }],
  ])('%s', (_name, hit, focused, expected) => {
    expect(pickNode(doc, hit, focused)).toEqual(expected);
  });
});

describe('selectionForContextMenu', () => {
  it.each<[string, CanvasHit | null, Selection, ReturnType<typeof selectionForContextMenu>]>([
    ['a handle changes nothing', HANDLE, sel(['r']), null],
    ['nothing hit clears the selection', null, sel(['r'], 'g'), { ids: [], focusedGroupId: null }],
    ['nothing hit with nothing selected', null, sel([]), { ids: [], focusedGroupId: null }],
    ['an unselected object selects it', node(['ab', 'r']), sel([]), { ids: ['r'], focusedGroupId: null }],
    [
      'an unselected object replaces the selection',
      node(['ab', 'r']),
      sel(['pg']),
      { ids: ['r'], focusedGroupId: null },
    ],
    ['the selected object keeps it', node(['ab', 'r']), sel(['r']), null],
    ['one of several selected keeps them all', node(['ab', 'r']), sel(['pg', 'r']), null],
    ['a selected group’s member keeps the group', node(['ab', 'g', 'g2', 'm2']), sel(['g']), null],
    ['a member reached by deep select keeps it', node(['ab', 'g', 'm1']), sel(['m1'], 'g'), null],
    [
      'a sibling in the focused group selects it there',
      node(['ab', 'g', 'm1']),
      sel(['g2'], 'g'),
      { ids: ['m1'], focusedGroupId: 'g' },
    ],
    [
      'an object in a selected artboard selects the object',
      node(['ab', 'r']),
      sel(['ab']),
      { ids: ['r'], focusedGroupId: null },
    ],
    [
      'a group in a selected artboard selects the group',
      node(['ab', 'g', 'm1']),
      sel(['ab']),
      { ids: ['g'], focusedGroupId: null },
    ],
    ['the background of a selected artboard keeps it', BACKGROUND, sel(['ab']), null],
    ['the title of a selected artboard keeps it', TITLE, sel(['r', 'ab']), null],
    ['the artboard background selects the artboard', BACKGROUND, sel(['r']), { ids: ['ab'], focusedGroupId: null }],
    ['the title selects the artboard', TITLE, sel([]), { ids: ['ab'], focusedGroupId: null }],
  ])('%s', (_name, hit, selection, expected) => {
    expect(selectionForContextMenu(doc, hit, selection)).toEqual(expected);
  });
});
