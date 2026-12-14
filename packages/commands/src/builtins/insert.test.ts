import {
  createNode,
  DEFAULT_CHARACTER_STYLE,
  materializeInstance,
  sequentialIds,
  validateDocument,
  type BpDocument,
  type Node,
  type NodeOf,
} from '@bp/model';
import { sampleDocument, SAMPLE_RESOURCE_ID, SAMPLE_VIDEO_RESOURCE_ID } from '@bp/model/testing';
import { describe, expect, it } from 'vitest';
import { createEditor } from '../editor';
import type { SelectionInput } from '../selection';
import { copySubtree, testRegistry } from '../testing';
import type { InsertArgs } from './insert';

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

function editorFor(doc: BpDocument, selection?: SelectionInput) {
  const editor = createEditor({ document: clone(doc), registry: testRegistry(), validate: 'every' });
  if (selection) {
    editor.setSelection(selection);
  }
  return editor;
}

/**
 * Inserts and checks the ADR 0011 invariants: the result validates, the root is selected (on the
 * parent's page), undo gives back the original document and selection, redo the inserted one.
 */
function expectInsert(doc: BpDocument, args: InsertArgs, pageId = 'p1'): BpDocument {
  const editor = editorFor(doc, { ids: ['n2'] });
  const before = editor.getState();
  expect(editor.dispatch('node.insert', args)).toEqual({ ok: true, recorded: true });
  const after = editor.getState();
  expect(validateDocument(after.document).ok).toBe(true);
  expect(after.selection).toMatchObject({ pageId, ids: [args.node.id] });
  for (const n of [args.node, ...(args.descendants ?? [])]) {
    expect(after.document.nodes[n.id]).toStrictEqual(n);
  }
  expect(editor.undo()).toBe(true);
  expect(editor.getState().document).toStrictEqual(clone(doc));
  expect(editor.getState().selection).toStrictEqual(before.selection);
  expect(editor.redo()).toBe(true);
  expect(editor.getState().document).toStrictEqual(after.document);
  expect(editor.getState().selection).toStrictEqual(after.selection);
  return clone(after.document);
}

/** Dispatches an insert that must fail; checks that nothing changed and returns the error code. */
function rejected(doc: BpDocument, args: unknown): string | null {
  const editor = editorFor(doc);
  const before = editor.getState();
  const result = editor.dispatchCommand({ type: 'node.insert', args });
  expect(editor.getState()).toBe(before);
  expect(editor.getState().document).toStrictEqual(clone(doc));
  return result.ok ? null : result.error.code;
}

const node = <T extends Node['type']>(doc: BpDocument, id: string) => doc.nodes[id] as NodeOf<T>;

const text = (id: string, value = 'Hi') =>
  createNode('text', { id, text: value, runs: [{ length: value.length, style: DEFAULT_CHARACTER_STYLE }] }, () => id);
const rect = (id: string, props: object = {}) => createNode('rectangle', { id, ...props }, () => id);
const group = (id: string, children: string[], props: object = {}) =>
  createNode('group', { id, children, ...props }, () => id);
const tap = (id: string, destinationId: string) => ({
  id,
  trigger: { type: 'tap' as const },
  action: {
    type: 'transition' as const,
    destinationId,
    animation: 'none' as const,
    easing: 'linear' as const,
    duration: 0.2,
  },
});

/** An instance of `masterId` with fresh copies, as insert args (without the parent). */
function instanceOf(doc: BpDocument, masterId: string, id: string, stateId = 's1') {
  const instance = createNode('symbolInstance', { id, masterId, stateId }, () => id);
  const copies = materializeInstance(doc, masterId, id, (original) => `${id}_${original}`);
  instance.children = copies.children;
  return { node: instance, descendants: Object.values(copies.nodes) };
}

/**
 * sampleDocument plus master m1 [group m1g [rectangle m1r]] and its instance u1 [u1_m1g [u1_m1r]]
 * on artboard n8, and master m2 [rectangle m2r] without instances.
 */
function withMasters(): BpDocument {
  const doc = sampleDocument();
  const m1 = createNode('symbolMaster', { id: 'm1', children: ['m1g'] }, () => 'm1');
  const m2 = createNode('symbolMaster', { id: 'm2', children: ['m2r'] }, () => 'm2');
  Object.assign(doc.nodes, { m1, m1g: group('m1g', ['m1r']), m1r: rect('m1r'), m2, m2r: rect('m2r') });
  const u1 = instanceOf(doc, 'm1', 'u1', m1.defaultStateId);
  for (const n of [u1.node, ...u1.descendants]) {
    doc.nodes[n.id] = n;
  }
  node<'artboard'>(doc, 'n8').children.push('m1', 'u1', 'm2');
  expect(validateDocument(doc).ok).toBe(true);
  return doc;
}

describe('node.insert with a subtree: success', () => {
  it('a group with children, at an index; descendants in any order', () => {
    const args = { parentId: 'n1', index: 1, node: group('g', ['a', 'b']), descendants: [text('b'), rect('a')] };
    const after = expectInsert(sampleDocument(), args);
    expect(node<'artboard'>(after, 'n1').children).toEqual(['n2', 'g', 'n3', 'n6']);
    expect(node<'group'>(after, 'g').children).toEqual(['a', 'b']);
  });

  it('a masked group, nested groups, and wires to an existing artboard', () => {
    const args = {
      parentId: 'p1',
      node: group('g', ['m', 'h'], { maskId: 'm' }),
      descendants: [
        createNode('ellipse', { id: 'm', interactions: [tap('x1', 'n8')] }, () => 'm'),
        group('h', ['r']),
        rect('r', {
          interactions: [{ id: 'x2', trigger: { type: 'tap' }, action: { type: 'scrollTo', destinationId: 'n9' } }],
        }),
      ],
    };
    const after = expectInsert(sampleDocument(), args);
    expect(after.pages[0]?.children).toEqual(['n1', 'n7', 'n8', 'g']);
  });

  it('stack gaps: into a stack with gaps (first, middle, end), and a stacked root with its own gaps', () => {
    const doc = sampleDocument();
    node<'group'>(doc, 'n3').layout = { stack: { axis: 'vertical', spacing: 8, gaps: [5] } };
    const gaps = (after: BpDocument) => node<'group'>(after, 'n3').layout?.stack?.gaps;
    expect(gaps(expectInsert(doc, { parentId: 'n3', index: 0, node: rect('r') }))).toEqual([8, 5]);
    expect(gaps(expectInsert(doc, { parentId: 'n3', index: 1, node: rect('r') }))).toEqual([5, 8]);
    expect(gaps(expectInsert(doc, { parentId: 'n3', node: rect('r') }))).toEqual([5, 8]);
    const stacked = group('s', ['a', 'b', 'c'], {
      layout: { stack: { axis: 'horizontal', spacing: 4, gaps: [1, 2] } },
    });
    const after = expectInsert(doc, {
      parentId: 'n3',
      index: 1,
      node: stacked,
      descendants: [rect('a'), rect('b'), rect('c')],
    });
    expect(node<'group'>(after, 'n3').children).toEqual(['n4', 's', 'n5']);
    expect(gaps(after)).toEqual([5, 8]);
  });

  it('an instance materialized with materializeInstance, with an override on a copy', () => {
    const doc = sampleDocument();
    const args = instanceOf(doc, 'n12', 'u', 's2');
    args.node.overridden = { u_n14: { text: true } };
    const after = expectInsert(doc, { parentId: 'n8', ...args });
    expect(node<'symbolInstance'>(after, 'u').children).toEqual(['u_n13', 'u_n14']);
    expect(node<'text'>(after, 'u_n14').sourceId).toBe('n14');
  });

  it('a copy of every container in sampleDocument, with its subtree (artboards to the page)', () => {
    const doc = sampleDocument();
    for (const [id, parentId, pageId] of [
      ['n1', 'p1', 'p1'],
      ['n3', 'n8', 'p1'],
      ['n11', 'p2', 'p2'],
      ['n12', 'n11', 'p2'],
      ['n15', 'n11', 'p2'],
      ['n18', 'n11', 'p2'],
      ['n22', 'n11', 'p2'],
      ['n23', 'n22', 'p2'],
    ] as const) {
      const copy = copySubtree(doc, id, sequentialIds('c'));
      expect(copy?.descendants.length).toBeGreaterThan(0);
      expectInsert(doc, { parentId, ...copy! }, pageId);
    }
  });

  it('into a master that has no instances, and into the template cell of a repeat grid', () => {
    expectInsert(withMasters(), { parentId: 'm2', node: group('g', ['a']), descendants: [rect('a')] });
    const after = expectInsert(sampleDocument(), { parentId: 'n19', node: rect('r') }, 'p2');
    expect(node<'group'>(after, 'n19').children).toEqual(['n20', 'n21', 'r']);
  });

  it('slice 1 callers: a single node, and descendants: []', () => {
    expect(
      node<'artboard'>(expectInsert(sampleDocument(), { parentId: 'n1', node: rect('r') }), 'n1').children,
    ).toEqual(['n2', 'n3', 'n6', 'r']);
    const after = expectInsert(sampleDocument(), { parentId: 'p1', node: group('g', []), descendants: [] });
    expect(after.pages[0]?.children).toEqual(['n1', 'n7', 'n8', 'g']);
  });

  it('labels the undo step from the root type and leaves the caller objects unfrozen', () => {
    const editor = editorFor(sampleDocument());
    const args = { parentId: 'n1', node: group('g', ['a']), descendants: [rect('a')] };
    editor.dispatch('node.insert', args);
    expect(editor.getState().undoLabel).toBe('Group');
    expect(Object.isFrozen(args.descendants[0])).toBe(false);
    expect(Object.isFrozen(args.node)).toBe(false);
  });
});

describe('node.insert parent lookups', () => {
  /** sampleDocument plus master big [b1..b12] on artboard n8, without instances. */
  function bigMaster(): BpDocument {
    const doc = sampleDocument();
    const children = Array.from({ length: 12 }, (_, i) => `b${i + 1}`);
    doc.nodes.big = createNode('symbolMaster', { id: 'big', children }, () => 'big');
    for (const id of children) {
      doc.nodes[id] = rect(id);
    }
    node<'artboard'>(doc, 'n8').children.push('big');
    return doc;
  }

  it('an instance with more copies than targeted lookups (falls back to one scan)', () => {
    const doc = bigMaster();
    const args = instanceOf(doc, 'big', 'u', 'big');
    expectInsert(doc, { parentId: 'n3', ...args });
    const swapped = instanceOf(doc, 'big', 'u', 'big');
    swapped.descendants[11]!.sourceId = 'n2'; // not inside the master
    expect(rejected(doc, { parentId: 'n3', ...swapped })).toBe('source_not_in_master');
  });

  it('deeply nested parents: inside_instance and master_in_use are found through every ancestor', () => {
    const doc = sampleDocument();
    // Master dm [d1 [d2 [d3]]] and its instance du [du_d1 [du_d2 [du_d3]]], inside group n3 on artboard n1.
    const dm = createNode('symbolMaster', { id: 'dm', children: ['d1'] }, () => 'dm');
    Object.assign(doc.nodes, { dm, d1: group('d1', ['d2']), d2: group('d2', ['d3']), d3: group('d3', []) });
    const du = instanceOf(doc, 'dm', 'du', 'dm');
    for (const n of [du.node, ...du.descendants]) {
      doc.nodes[n.id] = n;
    }
    node<'group'>(doc, 'n3').children.push('dm', 'du');
    expect(validateDocument(doc).ok).toBe(true);
    expect(rejected(doc, { parentId: 'du_d3', node: rect('r') })).toBe('inside_instance');
    expect(rejected(doc, { parentId: 'd3', node: rect('r') })).toBe('master_in_use');
    const after = expectInsert(doc, { parentId: 'n3', node: group('g1', ['g2']), descendants: [group('g2', [])] });
    expectInsert(after, { parentId: 'g2', node: rect('r') });
  });

  it('keeps a "__proto__" key in pluginData an own key and leaves Object.prototype alone', () => {
    const node = JSON.parse(
      `{"id":"r","type":"rectangle","name":"R","transform":[1,0,0,1,0,0],"width":1,"height":1,"pluginData":{"__proto__":{"polluted":true}}}`,
    ) as Node;
    const editor = editorFor(sampleDocument());
    const result = editor.dispatch('node.insert', {
      parentId: 'n1',
      node: { ...rect('r'), pluginData: node.pluginData },
    });
    expect(result).toEqual({ ok: true, recorded: true });
    const stored = editor.getState().document.nodes.r as Node;
    expect(Object.hasOwn(stored.pluginData ?? {}, '__proto__')).toBe(true);
    expect(Object.getPrototypeOf(stored.pluginData)).toBe(Object.prototype);
    expect(({} as { polluted?: boolean }).polluted).toBeUndefined();
  });
});

describe('node.insert with a subtree: one rejection per code, state unchanged', () => {
  const doc = sampleDocument();
  const g = (children: string[], props: object = {}) => group('g', children, props);

  it('ids (§3 step 1)', () => {
    expect(rejected(doc, { parentId: 'n1', node: g(['a', 'b']), descendants: [rect('a'), rect('a')] })).toBe(
      'duplicate_id',
    );
    expect(rejected(doc, { parentId: 'n1', node: g(['a']), descendants: [rect('a'), rect('g')] })).toBe('duplicate_id');
    expect(rejected(doc, { parentId: 'n1', node: g(['n2']), descendants: [rect('n2')] })).toBe('duplicate_id');
    for (const id of ['constructor', 'toString', 'hasOwnProperty']) {
      expect(rejected(doc, { parentId: 'n1', node: g([id]), descendants: [rect(id)] })).toBe('invalid_args');
    }
    const wired = (id: string, it: string) => rect(id, { interactions: [tap(it, 'n8')] });
    expect(
      rejected(doc, { parentId: 'n1', node: g(['a', 'b']), descendants: [wired('a', 'x'), wired('b', 'x')] }),
    ).toBe('duplicate_id');
    expect(rejected(doc, { parentId: 'n1', node: g(['a']), descendants: [wired('a', 'i1')] })).toBe('duplicate_id');
  });

  it('tree shape (§3 step 2)', () => {
    expect(rejected(doc, { parentId: 'n1', node: g(['ghost']) })).toBe('dangling_ref');
    expect(rejected(doc, { parentId: 'n1', node: g(['a', 'n2']), descendants: [rect('a')] })).toBe('multiple_parents');
    expect(rejected(doc, { parentId: 'n1', node: g(['a', 'a']), descendants: [rect('a')] })).toBe('multiple_parents');
    // A cycle through the root: the root is listed again.
    expect(rejected(doc, { parentId: 'n1', node: g(['h']), descendants: [group('h', ['g'])] })).toBe(
      'multiple_parents',
    );
    // A cycle away from the root is never reached from it.
    const cycle = [group('h', ['k']), group('k', ['h'])];
    expect(rejected(doc, { parentId: 'n1', node: g([]), descendants: cycle })).toBe('orphan');
    expect(rejected(doc, { parentId: 'n1', node: g(['a']), descendants: [rect('a'), rect('b')] })).toBe('orphan');
    const board = createNode('artboard', { id: 'ab' }, () => 'ab');
    expect(rejected(doc, { parentId: 'p1', node: g(['ab']), descendants: [board] })).toBe('artboard_not_root');
  });

  it('references (§3 step 3)', () => {
    expect(rejected(doc, { parentId: 'n1', node: g(['a'], { maskId: 'ghost' }), descendants: [rect('a')] })).toBe(
      'dangling_ref',
    );
    expect(rejected(doc, { parentId: 'n1', node: rect('r', { interactions: [tap('x', 'ghost')] }) })).toBe(
      'dangling_ref',
    );
    expect(rejected(doc, { parentId: 'n1', node: rect('r', { interactions: [tap('x', 'n2')] }) })).toBe(
      'wrong_ref_type',
    );
    const notMaster = createNode('symbolInstance', { id: 'u', masterId: 'n2', stateId: 's1' }, () => 'u');
    expect(rejected(doc, { parentId: 'n1', node: notMaster })).toBe('wrong_ref_type');
    const master = createNode('symbolMaster', { id: 'm', children: ['a'] }, () => 'm');
    master.states.push({ id: 'hover', name: 'Hover', overrides: { n2: { opacity: 0.5 } } });
    expect(rejected(doc, { parentId: 'n1', node: master, descendants: [rect('a')] })).toBe('override_target_outside');
    const missing = createNode('image', { id: 'im', resourceId: 'f'.repeat(64) }, () => 'im');
    expect(rejected(doc, { parentId: 'n1', node: missing })).toBe('missing_resource');
    const wrongKind = createNode('image', { id: 'im', resourceId: SAMPLE_VIDEO_RESOURCE_ID }, () => 'im');
    expect(rejected(doc, { parentId: 'n1', node: wrongKind })).toBe('wrong_resource_kind');
    const imageFill = rect('r', {
      fills: [{ type: 'image', visible: true, resourceId: SAMPLE_VIDEO_RESOURCE_ID, scaleMode: 'cover' }],
    });
    expect(rejected(doc, { parentId: 'n1', node: imageFill })).toBe('wrong_resource_kind');
    const ok = createNode('image', { id: 'im', resourceId: SAMPLE_RESOURCE_ID }, () => 'im');
    expectInsert(doc, { parentId: 'n1', node: ok });
  });

  it('parent context (§3 step 4)', () => {
    const masters = withMasters();
    for (const parentId of ['u1', 'u1_m1g', 'n15']) {
      expect(rejected(masters, { parentId, node: rect('r') })).toBe('inside_instance');
    }
    for (const parentId of ['m1', 'm1g', 'n12']) {
      expect(rejected(masters, { parentId, node: rect('r') })).toBe('master_in_use');
    }
    expect(rejected(doc, { parentId: 'n18', node: rect('r') })).toBe('not_container');
    expect(rejected(doc, { parentId: 'n2', node: rect('r') })).toBe('not_container');
    expect(rejected(doc, { parentId: 'ghost', node: rect('r') })).toBe('not_found');
    expect(rejected(doc, { parentId: '__proto__', node: rect('r') })).toBe('not_found');
    expect(rejected(doc, { parentId: 'n1', index: 4, node: rect('r') })).toBe('bad_index');
    const board = createNode('artboard', { id: 'ab' }, () => 'ab');
    expect(rejected(doc, { parentId: 'n3', node: board })).toBe('artboard_not_root');
    expect(rejected(doc, { parentId: 'n1', node: board })).toBe('artboard_not_root');
  });

  it('rows that depend on context (§3 step 5)', () => {
    expect(rejected(doc, { parentId: 'n1', node: g(['a'], { maskId: 'n2' }), descendants: [rect('a')] })).toBe(
      'mask_not_child',
    );
    expect(rejected(doc, { parentId: 'n23', node: text('t') })).toBe('child_type_not_allowed');
    const master = createNode('symbolMaster', { id: 'm' }, () => 'm');
    expect(rejected(doc, { parentId: 'n19', node: master })).toBe('master_nested');
    const empty = createNode('symbolInstance', { id: 'u', masterId: 'n12', stateId: 's1' }, () => 'u');
    expect(rejected(doc, { parentId: 'n1', node: empty })).toBe('instance_structure_mismatch');
    const short = instanceOf(doc, 'n12', 'u');
    short.node.children.pop();
    short.descendants.pop();
    expect(rejected(doc, { parentId: 'n1', ...short })).toBe('instance_structure_mismatch');
    expect(rejected(doc, { parentId: 'n1', node: rect('r', { sourceId: 'n13' }) })).toBe('source_outside_instance');
    const stacked = g(['a', 'b'], { layout: { stack: { axis: 'vertical', spacing: 4, gaps: [] } } });
    expect(rejected(doc, { parentId: 'n1', node: stacked, descendants: [rect('a'), rect('b')] })).toBe(
      'gaps_length_mismatch',
    );
    const runs = createNode(
      'text',
      { id: 't', text: 'Hello', runs: [{ length: 2, style: DEFAULT_CHARACTER_STYLE }] },
      () => 't',
    );
    expect(rejected(doc, { parentId: 'n1', node: runs })).toBe('run_length_mismatch');
    // An instance of m2 inside m2 itself (m2 has no instances yet).
    const masters = withMasters();
    expect(rejected(masters, { parentId: 'm2', ...instanceOf(masters, 'm2', 'u2', 'm2') })).toBe('symbol_cycle');
  });

  it('bad args (invalid_args)', () => {
    for (const args of [
      { parentId: 'n1', node: rect('r'), descendants: 'a' },
      { parentId: 'n1', node: rect('r'), descendants: [{ id: 'a' }] },
      { parentId: 'n1', node: g(['a']), descendants: [rect('a'), null] },
    ]) {
      expect(rejected(doc, args)).toBe('invalid_args');
    }
  });
});
