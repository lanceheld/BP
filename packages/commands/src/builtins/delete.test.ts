import {
  createNode,
  DOC_REF_FIELDS,
  materializeInstance,
  REF_FIELDS,
  sequentialIds,
  validateDocument,
  type BpDocument,
  type Node,
  type NodeOf,
} from '@bp/model';
import { arbDocument, sampleDocument } from '@bp/model/testing';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createEditor } from '../editor';
import type { SelectionInput } from '../selection';
import { testRegistry } from '../testing';

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

function editorFor(doc: BpDocument, selection?: SelectionInput) {
  const editor = createEditor({ document: clone(doc), registry: testRegistry(), validate: 'every' });
  if (selection) {
    editor.setSelection(selection);
  }
  return editor;
}

/**
 * Deletes `ids` from `doc` and checks the ADR 0011 invariants: the result validates, nothing is
 * selected, undo gives back the original document and selection, redo the post-delete document.
 */
function expectDelete(doc: BpDocument, ids: string[], selection?: SelectionInput): BpDocument {
  const editor = editorFor(doc, selection);
  const before = editor.getState();
  expect(editor.dispatch('node.delete', { ids })).toEqual({ ok: true, recorded: true });
  const after = editor.getState();
  expect(validateDocument(after.document).ok).toBe(true);
  expect(after.selection.ids).toEqual([]);
  expect(after.undoLabel).toBe('Delete');
  expect(editor.undo()).toBe(true);
  expect(editor.getState().document).toStrictEqual(clone(doc));
  expect(editor.getState().selection).toStrictEqual(before.selection);
  expect(editor.redo()).toBe(true);
  expect(editor.getState().document).toStrictEqual(after.document);
  expect(editor.getState().selection).toStrictEqual(after.selection);
  return clone(after.document);
}

/** Dispatches a delete that must fail; checks that nothing changed and returns the error code. */
function rejected(doc: BpDocument, args: unknown): string | null {
  const editor = editorFor(doc);
  const before = editor.getState();
  const result = editor.dispatchCommand({ type: 'node.delete', args });
  expect(editor.getState()).toBe(before);
  return result.ok ? null : result.error.code;
}

const transition = (destinationId: string, id: string) => ({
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

/** The document after deleting `ids` (the dispatch must succeed). */
function deleted(doc: BpDocument, ids: string[]): BpDocument {
  const editor = editorFor(doc);
  expect(editor.dispatch('node.delete', { ids })).toEqual({ ok: true, recorded: true });
  return editor.getState().document;
}

const node = <T extends Node['type']>(doc: BpDocument, id: string) => doc.nodes[id] as NodeOf<T>;
const gone = (doc: BpDocument, ...ids: string[]) => ids.filter((id) => Object.hasOwn(doc.nodes, id));

describe('node.delete', () => {
  it('deletes a node and its subtree from its parent', () => {
    const after = expectDelete(sampleDocument(), ['n3']);
    expect(gone(after, 'n3', 'n4', 'n5')).toEqual([]);
    expect(node<'artboard'>(after, 'n1').children).toEqual(['n2', 'n6']);
  });

  it('deletes a page root', () => {
    const after = expectDelete(sampleDocument(), ['n7']);
    expect(after.pages[0]?.children).toEqual(['n1', 'n8']);
  });

  it('maskId: deleting the mask unmasks the group, which keeps its other children', () => {
    const after = expectDelete(sampleDocument(), ['n4']);
    const group = node<'group'>(after, 'n3');
    expect(group.children).toEqual(['n5']);
    expect('maskId' in group).toBe(false);
  });

  it('destinationId, homeArtboardId and flows: deleting an artboard removes the wires, home and flow to it', () => {
    const doc = sampleDocument();
    const target = (destinationId: string, id: string) => ({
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
    node<'line'>(doc, 'n7').interactions = [
      target('n8', 'i2'),
      target('n1', 'i3'),
      { id: 'i4', trigger: { type: 'tap' }, action: { type: 'scrollTo', destinationId: 'n8' } },
      target('n8', 'i5'),
    ];
    doc.homeArtboardId = 'n8';
    doc.flows?.push({ id: 'f3', name: 'Details', startArtboardId: 'n8' });
    const after = expectDelete(doc, ['n8']);
    expect(node<'rectangle'>(after, 'n2').interactions).toEqual([]);
    expect(node<'line'>(after, 'n7').interactions?.map((i) => i.id)).toEqual(['i3']);
    expect('homeArtboardId' in after).toBe(false);
    expect(after.flows?.map((f) => f.id)).toEqual(['f1', 'f2']);
  });

  it('a deleted subtree may hold interactions that point outside it (the home and a flow start too)', () => {
    const after = expectDelete(sampleDocument(), ['n1']);
    expect(gone(after, 'n1', 'n2', 'n3', 'n4', 'n5', 'n6')).toEqual([]);
    expect(Object.hasOwn(after.nodes, 'n8')).toBe(true);
    expect('homeArtboardId' in after).toBe(false);
    expect(after.flows?.map((f) => f.id)).toEqual(['f2']);
  });

  it('sourceId and states: deleting a master child removes its copies and its state overrides', () => {
    const after = expectDelete(sampleDocument(), ['n13']);
    expect(node<'symbolMaster'>(after, 'n12').children).toEqual(['n14']);
    expect(node<'symbolMaster'>(after, 'n12').states[1]?.overrides).toEqual({});
    expect(gone(after, 'n13', 'n16')).toEqual([]);
    expect(node<'symbolInstance'>(after, 'n15').children).toEqual(['n17']);
  });

  it('overridden: deleting a master child drops the instance override keys of its copies', () => {
    const after = expectDelete(sampleDocument(), ['n14']);
    expect(gone(after, 'n14', 'n17')).toEqual([]);
    expect(node<'symbolInstance'>(after, 'n15').overridden).toEqual({});
    expect(node<'symbolInstance'>(after, 'n15').children).toEqual(['n16']);
  });

  it('sourceId: removes the copies in nested instances too', () => {
    const doc = sampleDocument();
    // m1 [instance i1 of n12], and instance i2 of m1 (holding a copy of i1 and of its copies).
    const ids = sequentialIds('k');
    const m1 = createNode('symbolMaster', { name: 'Card' }, ids);
    const i1 = createNode('symbolInstance', { masterId: 'n12', stateId: 's1' }, ids);
    doc.nodes[m1.id] = m1;
    doc.nodes[i1.id] = i1;
    const inner = materializeInstance(doc, 'n12', i1.id, (id) => `${i1.id}_${id}`);
    Object.assign(doc.nodes, inner.nodes);
    i1.children = inner.children;
    m1.children = [i1.id];
    const i2 = createNode('symbolInstance', { masterId: m1.id, stateId: m1.defaultStateId }, ids);
    doc.nodes[i2.id] = i2;
    const outer = materializeInstance(doc, m1.id, i2.id, (id) => `${i2.id}_${id}`);
    Object.assign(doc.nodes, outer.nodes);
    i2.children = outer.children;
    node<'artboard'>(doc, 'n11').children.push(m1.id, i2.id);
    doc.assets?.components.push(m1.id);
    expect(validateDocument(doc).ok).toBe(true);

    const after = expectDelete(doc, ['n13']);
    const copies = Object.values(after.nodes).filter((n) => n.sourceId === 'n13');
    expect(copies).toEqual([]);
    expect(gone(after, 'n16', `${i1.id}_n13`, `${i2.id}_${i1.id}_n13`)).toEqual([]);
    expect(node<'symbolInstance'>(after, `${i2.id}_${i1.id}`).children).toEqual([`${i2.id}_${i1.id}_n14`]);

    // Deleting the nested instance from its master deletes its copy in i2.
    const after2 = expectDelete(doc, [i1.id]);
    expect(node<'symbolInstance'>(after2, i2.id).children).toEqual([]);
    expect(Object.keys(after2.nodes).filter((id) => id.startsWith(i2.id + '_'))).toEqual([]);
  });

  it('overrides: deleting a template descendant drops its cell overrides and emptied cells', () => {
    const doc = sampleDocument();
    const grid = node<'repeatGrid'>(doc, 'n18');
    grid.columns = 3;
    grid.overrides['2,0'] = { n20: { resourceId: 'a'.repeat(64) } };
    const after = expectDelete(doc, ['n20']);
    expect(node<'repeatGrid'>(after, 'n18').overrides).toEqual({ '1,0': { n21: { text: 'Second' } } });
    expect(node<'group'>(after, 'n19').children).toEqual(['n21']);
  });

  it('components: deleting an unused master removes it from assets.components', () => {
    const after = expectDelete(sampleDocument(), ['n15', 'n12']);
    expect(after.assets?.components).toEqual([]);
    expect(gone(after, 'n12', 'n13', 'n14', 'n15', 'n16', 'n17')).toEqual([]);
  });

  it('deleting an instance is allowed, with its copies and overrides', () => {
    const after = expectDelete(sampleDocument(), ['n15']);
    expect(gone(after, 'n15', 'n16', 'n17')).toEqual([]);
    expect(node<'artboard'>(after, 'n11').children).toEqual(['n12', 'n18', 'n22']);
  });

  it('a copy may be deleted together with its instance', () => {
    const after = expectDelete(sampleDocument(), ['n16', 'n15']);
    expect(gone(after, 'n15', 'n16', 'n17')).toEqual([]);
  });

  it('masterId: rejects deleting a master that has instances (master_in_use)', () => {
    expect(rejected(sampleDocument(), { ids: ['n12'] })).toBe('master_in_use');
    const doc = sampleDocument();
    // An instance on another page keeps the master in use even when its artboard goes.
    node<'artboard'>(doc, 'n11').children = ['n12', 'n18', 'n22'];
    doc.pages[0]?.children.push('n15');
    expect(validateDocument(doc).ok).toBe(true);
    expect(rejected(doc, { ids: ['n11'] })).toBe('master_in_use');
  });

  it('rejects deleting a copy inside an instance (inside_instance)', () => {
    expect(rejected(sampleDocument(), { ids: ['n16'] })).toBe('inside_instance');
    expect(rejected(sampleDocument(), { ids: ['n17', 'n2'] })).toBe('inside_instance');
  });

  it('cascade: the last operand of a boolean group deletes the group', () => {
    const one = expectDelete(sampleDocument(), ['n24']);
    expect(node<'booleanGroup'>(one, 'n23').children).toEqual(['n25']);
    const both = expectDelete(sampleDocument(), ['n24', 'n25']);
    expect(gone(both, 'n23')).toEqual([]);
    expect(node<'scrollGroup'>(both, 'n22').children).toEqual(['n26', 'n27']);
  });

  it('cascade: deleting the template of a repeat grid deletes the grid', () => {
    const after = expectDelete(sampleDocument(), ['n19']);
    expect(gone(after, 'n18', 'n19', 'n20', 'n21')).toEqual([]);
    const emptied = expectDelete(sampleDocument(), ['n20', 'n21']);
    expect(gone(emptied, 'n18', 'n19')).toEqual([]);
  });

  it('cascade: the last child of a group or scroll group deletes it, up the tree', () => {
    const group = expectDelete(sampleDocument(), ['n4', 'n5']);
    expect(gone(group, 'n3')).toEqual([]);
    expect(node<'artboard'>(group, 'n1').children).toEqual(['n2', 'n6']);
    const scroll = expectDelete(sampleDocument(), ['n24', 'n25', 'n26', 'n27']);
    expect(gone(scroll, 'n22', 'n23')).toEqual([]);
    expect(node<'artboard'>(scroll, 'n11').children).toEqual(['n12', 'n15', 'n18']);
  });

  it('cascade: artboards, masters and instances stay when emptied; empty groups are not touched', () => {
    const doc = sampleDocument();
    const empty = createNode('group', {}, sequentialIds('e'));
    doc.nodes[empty.id] = empty;
    node<'artboard'>(doc, 'n1').children.push(empty.id);
    const after = expectDelete(doc, ['n9', 'n10', 'n13', 'n14', 'n2']);
    expect(node<'artboard'>(after, 'n8').children).toEqual([]);
    expect(node<'artboard'>(after, 'n1').children).toEqual(['n3', 'n6', empty.id]);
    expect(node<'symbolMaster'>(after, 'n12').children).toEqual([]);
    expect(node<'symbolInstance'>(after, 'n15').children).toEqual([]);
    expect(node<'symbolInstance'>(after, 'n15').overridden).toEqual({});
  });

  it('stack gaps: removes one gap per removed child (first, middle, last, several)', () => {
    const doc = sampleDocument();
    const ids = sequentialIds('r');
    const kids = [1, 2, 3, 4].map(() => createNode('rectangle', {}, ids));
    for (const k of kids) {
      doc.nodes[k.id] = k;
    }
    const group = node<'group'>(doc, 'n3');
    group.children.push(...kids.map((k) => k.id)); // n4 n5 r1 r2 r3 r4
    group.layout = { stack: { axis: 'vertical', spacing: 8, gaps: [10, 20, 30, 40, 50] } };
    expect(validateDocument(doc).ok).toBe(true);
    const gaps = (after: BpDocument) => node<'group'>(after, 'n3').layout?.stack?.gaps;
    expect(gaps(expectDelete(doc, ['n4']))).toEqual([20, 30, 40, 50]);
    expect(gaps(expectDelete(doc, ['r2']))).toEqual([10, 20, 30, 50]); // r2 is child 3
    expect(gaps(expectDelete(doc, ['r4']))).toEqual([10, 20, 30, 40]);
    expect(gaps(expectDelete(doc, ['r1', 'r3', 'r4']))).toEqual([10, 20]);
    const pair = sampleDocument();
    node<'group'>(pair, 'n3').layout = { stack: { axis: 'vertical', spacing: 8, gaps: [7] } };
    expect(gaps(expectDelete(pair, ['n5']))).toEqual([]);
  });

  it('de-duplicates ids, and a parent with its child is one delete', () => {
    const twice = expectDelete(sampleDocument(), ['n2', 'n2']);
    expect(node<'artboard'>(twice, 'n1').children).toEqual(['n3', 'n6']);
    const nested = expectDelete(sampleDocument(), ['n4', 'n3']);
    expect(gone(nested, 'n3', 'n4', 'n5')).toEqual([]);
  });

  it('rejects unknown ids, reserved keys and page ids (not_found), and bad args (invalid_args)', () => {
    expect(rejected(sampleDocument(), { ids: ['ghost'] })).toBe('not_found');
    expect(rejected(sampleDocument(), { ids: ['n2', '__proto__'] })).toBe('not_found');
    expect(rejected(sampleDocument(), { ids: ['constructor'] })).toBe('not_found');
    expect(rejected(sampleDocument(), { ids: ['p1'] })).toBe('not_found');
    for (const args of [undefined, null, {}, { ids: [] }, { ids: 'n2' }, { ids: ['n2', 3] }]) {
      expect(rejected(sampleDocument(), args)).toBe('invalid_args');
    }
  });

  it('clears the selection and focused group; undo restores them', () => {
    const editor = editorFor(sampleDocument(), { ids: ['n4', 'n5'], focusedGroupId: 'n3' });
    const before = editor.getState().selection;
    editor.dispatch('node.delete', { ids: ['n3'] });
    expect(editor.getState().selection).toMatchObject({ pageId: 'p1', ids: [], focusedGroupId: null });
    editor.undo();
    expect(editor.getState().selection).toStrictEqual(before);
    expect(before).toMatchObject({ ids: ['n4', 'n5'], focusedGroupId: 'n3' });
    editor.redo();
    expect(editor.getState().selection).toMatchObject({ ids: [], focusedGroupId: null });
  });

  it('keeps a focused group that survives', () => {
    const editor = editorFor(sampleDocument(), { ids: ['n5'], focusedGroupId: 'n3' });
    editor.dispatch('node.delete', { ids: ['n5'] });
    expect(editor.getState().selection).toMatchObject({ ids: [], focusedGroupId: 'n3' });
  });

  it('every reference in sampleDocument survives deleting its target (or the delete is refused)', () => {
    const doc = sampleDocument();
    const targets = new Set([
      ...Object.values(doc.nodes).flatMap((n) => REF_FIELDS.flatMap((row) => row.collect(n).map((ref) => ref.id))),
      ...DOC_REF_FIELDS.flatMap((row) => row.collect(doc).map((ref) => ref.id)),
    ]);
    const outcomes: Record<string, string> = {};
    for (const id of [...targets].sort()) {
      const editor = editorFor(doc);
      const result = editor.dispatch('node.delete', { ids: [id] });
      outcomes[id] = result.ok ? 'deleted' : result.error.code;
      const after = editor.getState().document;
      expect(validateDocument(after).ok).toBe(true);
      expect(Object.hasOwn(after.nodes, id)).toBe(!result.ok);
    }
    expect(outcomes).toEqual({
      n1: 'deleted', // home, flow f1
      n11: 'deleted', // flow f2 (it holds the master and its only instance)
      n12: 'master_in_use', // masterId, components
      n13: 'deleted', // sourceId, states
      n14: 'deleted', // sourceId
      n17: 'inside_instance', // overridden
      n20: 'deleted', // overrides
      n21: 'deleted', // overrides
      n4: 'deleted', // maskId
      n8: 'deleted', // destinationId
    });
  });

  it('a node with id "doc" is not mistaken for the document (regression)', () => {
    const doc = sampleDocument();
    const ids = sequentialIds('m');
    const [mask, other] = [createNode('rectangle', {}, ids), createNode('rectangle', {}, ids)];
    const group = createNode('group', { children: [mask.id, other.id], maskId: mask.id }, () => 'doc');
    Object.assign(doc.nodes, { [mask.id]: mask, [other.id]: other, doc: group });
    node<'artboard'>(doc, 'n8').children.push('doc');
    expect(validateDocument(doc).ok).toBe(true);
    const after = expectDelete(doc, [mask.id]);
    expect('maskId' in node<'group'>(after, 'doc')).toBe(false);
    expect(after.homeArtboardId).toBe('n1');
    expect('maskId' in after).toBe(false);
  });

  it('gives the same document whatever the order of the ids', () => {
    const doc = sampleDocument();
    const orders = [
      [
        ['n8', 'n2', 'n3'],
        ['n3', 'n8', 'n2'],
        ['n2', 'n3', 'n8'],
      ],
      [
        ['n4', 'n3'],
        ['n3', 'n4'],
      ],
      [
        ['n16', 'n15'],
        ['n15', 'n16'],
      ],
      [
        ['n24', 'n25', 'n26', 'n27', 'n20'],
        ['n20', 'n27', 'n26', 'n25', 'n24'],
        ['n26', 'n20', 'n24', 'n27', 'n25'],
      ],
    ];
    for (const [first, ...rest] of orders) {
      const expected = deleted(doc, first as string[]);
      for (const ids of rest) {
        expect(deleted(doc, ids)).toStrictEqual(expected);
      }
    }
  });

  it('deletes nodes on different pages in one call', () => {
    const editor = editorFor(sampleDocument(), { pageId: 'p1', ids: ['n2'] });
    const before = editor.getState();
    expect(editor.dispatch('node.delete', { ids: ['n1', 'n11'] })).toEqual({ ok: true, recorded: true });
    const after = editor.getState();
    expect(validateDocument(after.document).ok).toBe(true);
    expect(after.document.pages.map((p) => p.children)).toEqual([['n7', 'n8'], []]);
    expect('homeArtboardId' in after.document).toBe(false);
    expect(after.document.flows).toEqual([]);
    expect(after.document.assets?.components).toEqual([]);
    expect(after.selection).toMatchObject({ pageId: 'p1', ids: [] });
    editor.undo();
    expect(editor.getState().document).toStrictEqual(sampleDocument());
    expect(editor.getState().selection).toStrictEqual(before.selection);
    editor.redo();
    expect(editor.getState().document).toStrictEqual(after.document);
  });

  it('combined: an artboard that is home, flow start and wire target, deleted with a mask that has interactions', () => {
    const doc = sampleDocument();
    node<'ellipse'>(doc, 'n4').interactions = [transition('n1', 'i6')];
    node<'line'>(doc, 'n7').interactions = [
      { id: 'i4', trigger: { type: 'tap' }, action: { type: 'scrollTo', destinationId: 'n8' } },
      transition('n1', 'i3'),
    ];
    doc.homeArtboardId = 'n8';
    doc.flows?.push({ id: 'f3', name: 'Details', startArtboardId: 'n8' });
    const after = expectDelete(doc, ['n8', 'n4']);
    expect(gone(after, 'n4', 'n8', 'n9', 'n10')).toEqual([]);
    expect('maskId' in node<'group'>(after, 'n3')).toBe(false);
    expect(node<'rectangle'>(after, 'n2').interactions).toEqual([]);
    expect(node<'line'>(after, 'n7').interactions?.map((i) => i.id)).toEqual(['i3']);
    expect('homeArtboardId' in after).toBe(false);
    expect(after.flows?.map((f) => f.id)).toEqual(['f1', 'f2']);
  });

  it('combined: a mask that owns a wire into the deleted set stays the mask and loses the wire', () => {
    const doc = sampleDocument();
    node<'ellipse'>(doc, 'n4').interactions = [transition('n8', 'i6'), transition('n1', 'i7')];
    const after = expectDelete(doc, ['n8']);
    expect(node<'group'>(after, 'n3').maskId).toBe('n4');
    expect(node<'ellipse'>(after, 'n4').interactions?.map((i) => i.id)).toEqual(['i7']);
  });

  it('two deletes in one gesture are one undo step', () => {
    const editor = editorFor(sampleDocument());
    editor.beginGesture();
    expect(editor.dispatch('node.delete', { ids: ['n2'] }).ok).toBe(true);
    expect(editor.dispatch('node.delete', { ids: ['n8'] }).ok).toBe(true);
    editor.endGesture();
    const after = editor.getState().document;
    expect(gone(after, 'n2', 'n8')).toEqual([]);
    expect(editor.getState().undoLabel).toBe('Delete');
    expect(editor.undo()).toBe(true);
    expect(editor.getState().document).toStrictEqual(sampleDocument());
    expect(editor.getState().canUndo).toBe(false);
    expect(editor.redo()).toBe(true);
    expect(editor.getState().document).toStrictEqual(after);
  });

  it('deleting each node of generated documents alone validates and undoes, or is refused for a known reason', () => {
    const outcomes: Record<string, number> = {};
    fc.assert(
      fc.property(arbDocument({ maxNodes: 15 }), (doc) => {
        for (const id of Object.keys(doc.nodes)) {
          const editor = editorFor(doc);
          const before = editor.getState();
          const result = editor.dispatch('node.delete', { ids: [id] });
          const outcome = result.ok ? 'deleted' : result.error.code;
          outcomes[outcome] = (outcomes[outcome] ?? 0) + 1;
          expect(['deleted', 'master_in_use', 'inside_instance']).toContain(outcome);
          expect(editor.getState().document === before.document).toBe(!result.ok); // refused: unchanged
          expect(validateDocument(editor.getState().document).ok).toBe(true);
          expect(editor.undo()).toBe(result.ok);
          expect(editor.getState().document).toStrictEqual(clone(doc));
        }
      }),
      { numRuns: 60, seed: 11 },
    );
    expect(outcomes.deleted).toBeGreaterThanOrEqual(200);
    expect(outcomes.master_in_use).toBeGreaterThanOrEqual(1);
    expect(outcomes.inside_instance).toBeGreaterThanOrEqual(1);
  });
});
