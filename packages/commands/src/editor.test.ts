import { createNode, sequentialIds, type BpDocument } from '@bp/model';
import { sampleDocument } from '@bp/model/testing';
import { describe, expect, it, vi } from 'vitest';
import { CommandError, CommandValidationError } from './command';
import { changedNodeIds, createEditor, type EditorChange, type EditorOptions } from './editor';
import { defineCommand, CommandRegistry } from './registry';
import { testRegistry } from './testing';

function make(opts: Partial<EditorOptions> = {}) {
  return createEditor({
    document: sampleDocument(),
    registry: testRegistry(),
    ids: sequentialIds('x'),
    validate: 'every',
    ...opts,
  });
}

const x = (doc: BpDocument, id: string) => (doc.nodes[id] as { transform: number[] }).transform[4];

describe('dispatch', () => {
  it('runs a command, records it, labels it and clears nothing else', () => {
    const editor = make();
    expect(editor.getState()).toMatchObject({ canUndo: false, canRedo: false, undoLabel: null, dirty: false });
    const result = editor.dispatch('node.move', { ids: ['n2'], dx: 5, dy: 0 });
    expect(result).toEqual({ ok: true, recorded: true });
    const state = editor.getState();
    expect(x(state.document, 'n2')).toBe(25);
    expect(state).toMatchObject({ canUndo: true, undoLabel: 'Move', redoLabel: null, dirty: true });
    expect(editor.getLastCommand()).toEqual({ type: 'node.move', args: { ids: ['n2'], dx: 5, dy: 0 } });
  });

  it('labels node.insert from the node type and rename as Rename', () => {
    const editor = make();
    editor.dispatch('node.insert', { parentId: 'n1', node: createNode('rectangle', {}, sequentialIds('r')) });
    expect(editor.getState().undoLabel).toBe('Rectangle');
    editor.dispatch('node.insert', { parentId: 'n1', node: createNode('symbolMaster', {}, sequentialIds('m')) });
    expect(editor.getState().undoLabel).toBe('Symbol Master');
    editor.dispatch('node.rename', { id: 'n2', name: 'Box' });
    expect(editor.getState().undoLabel).toBe('Rename');
  });

  it('supports function labels from the definition', () => {
    const registry = new CommandRegistry();
    registry.register(defineCommand<string>({ type: 'x.name', label: (a) => `Name ${a}`, run() {} }));
    const editor = make({ registry });
    expect(editor.dispatchCommand({ type: 'x.name', args: 'a' })).toEqual({ ok: true, recorded: false });
  });

  it('does not record a no-op and keeps the same state object', () => {
    const editor = make();
    const before = editor.getState();
    expect(editor.dispatch('node.move', { ids: ['n2'], dx: 0, dy: 0 })).toEqual({ ok: true, recorded: false });
    expect(editor.dispatchCommand({ type: 'test.noop' })).toEqual({ ok: true, recorded: false });
    expect(editor.getState()).toBe(before);
    expect(editor.undo()).toBe(false);
  });

  it('returns errors without changing state', () => {
    const editor = make();
    const before = editor.getState();
    const listener = vi.fn<() => void>();
    editor.subscribe(listener);
    const results = [
      editor.dispatchCommand({ type: 'nope.nope' }),
      editor.dispatchCommand({ type: 'node.move', args: { ids: 'n2', dx: 1, dy: 1 } }),
      editor.dispatchCommand({ type: 'node.move', args: { ids: ['missing'], dx: 1, dy: 1 } }),
      editor.dispatchCommand({ type: 'test.fail' }),
    ];
    expect(results.map((r) => (r.ok ? null : r.error.code))).toEqual([
      'unknown_command',
      'invalid_args',
      'not_found',
      'test_failure',
    ]);
    expect(results.every((r) => !r.ok && r.error instanceof CommandError)).toBe(true);
    expect(editor.getState()).toBe(before);
    expect(listener).not.toHaveBeenCalled();
  });

  it('rethrows unexpected errors from a command', () => {
    const registry = new CommandRegistry();
    registry.register(
      defineCommand({
        type: 'x.boom',
        label: 'Boom',
        run() {
          throw new RangeError('bug');
        },
      }),
    );
    expect(() => make({ registry }).dispatchCommand({ type: 'x.boom' })).toThrow(RangeError);
  });

  it('the document is frozen', () => {
    const editor = make();
    editor.dispatch('node.move', { ids: ['n2'], dx: 1, dy: 1 });
    const doc = editor.getState().document;
    expect(() => {
      (doc.nodes.n2 as { name: string }).name = 'x';
    }).toThrow(TypeError);
    expect(() => {
      doc.pages[0]!.children.push('z');
    }).toThrow(TypeError);
    editor.undo();
    expect(Object.isFrozen(editor.getState().document.nodes.n2)).toBe(true);
  });

  it('does not freeze objects passed in args', () => {
    const editor = make();
    const node = createNode('rectangle', {}, sequentialIds('r'));
    editor.dispatch('node.insert', { parentId: 'n1', node });
    expect(Object.isFrozen(node)).toBe(false);
  });
});

describe('undo and redo', () => {
  it('undo and redo restore the document, move entries between stacks and keep labels', () => {
    const editor = make();
    const original = editor.getState().document;
    editor.dispatch('node.move', { ids: ['n2'], dx: 5, dy: 0 });
    editor.dispatch('node.rename', { id: 'n2', name: 'Box' });
    expect(editor.undo()).toBe(true);
    expect(editor.getState()).toMatchObject({ undoLabel: 'Move', redoLabel: 'Rename', canRedo: true });
    expect(editor.undo()).toBe(true);
    expect(editor.getState().document).toStrictEqual(original);
    expect(editor.undo()).toBe(false);
    expect(editor.redo()).toBe(true);
    expect(editor.redo()).toBe(true);
    expect(editor.redo()).toBe(false);
    expect(editor.getState().document.nodes.n2).toMatchObject({ name: 'Box' });
  });

  it('redo reapplies patches: generated ids stay identical', () => {
    const editor = make();
    const node = createNode('rectangle', {}, sequentialIds('r'));
    editor.dispatch('node.insert', { parentId: 'n1', node });
    const inserted = editor.getState().document;
    editor.undo();
    editor.redo();
    expect(editor.getState().document).toStrictEqual(inserted);
  });

  it('a new command clears the redo stack', () => {
    const editor = make();
    editor.dispatch('node.move', { ids: ['n2'], dx: 5, dy: 0 });
    editor.undo();
    expect(editor.getState().canRedo).toBe(true);
    editor.dispatch('node.rename', { id: 'n2', name: 'B' });
    expect(editor.getState().canRedo).toBe(false);
    expect(editor.redo()).toBe(false);
  });

  it('notifies listeners with the right source and patches', () => {
    const editor = make();
    const changes: EditorChange[] = [];
    const off = editor.subscribe((_, change) => changes.push(change));
    editor.dispatch('node.move', { ids: ['n2'], dx: 5, dy: 0 });
    editor.undo();
    editor.redo();
    editor.setSelection({ ids: ['n2'] });
    editor.markSaved();
    editor.reset(sampleDocument());
    off();
    editor.setSelection({ ids: ['n2'] });
    expect(changes.map((c) => c.source)).toEqual(['command', 'undo', 'redo', 'selection', 'meta', 'reset']);
    expect(changes[0]?.patches).toEqual([{ op: 'replace', path: ['nodes', 'n2', 'transform', 4], value: 25 }]);
    expect(changes[1]?.patches).toEqual([{ op: 'replace', path: ['nodes', 'n2', 'transform', 4], value: 20 }]);
    expect(changes[5]?.patches).toBeNull();
    expect([...changedNodeIds(changes[0]!.patches!)]).toEqual(['n2']);
    expect(changedNodeIds([{ op: 'add', path: ['pages', 0], value: 1 }]).size).toBe(0);
  });

  it('getState is stable until something changes', () => {
    const editor = make();
    expect(editor.getState()).toBe(editor.getState());
    const s = editor.getState();
    editor.setSelection({});
    expect(editor.getState()).toBe(s);
  });
});

describe('caps', () => {
  it('maxEntries drops the oldest entries first', () => {
    const editor = make({ history: { maxEntries: 2 } });
    const start = editor.getState().document;
    for (const name of ['a', 'b', 'c']) {
      editor.dispatch('node.rename', { id: 'n2', name });
    }
    expect(editor.undo()).toBe(true);
    expect(editor.undo()).toBe(true);
    expect(editor.undo()).toBe(false);
    expect(editor.getState().document.nodes.n2).toMatchObject({ name: 'a' });
    expect(editor.getState().document).not.toStrictEqual(start);
  });

  it('maxPatchOps drops oldest entries but never the newest', () => {
    const editor = make({ history: { maxPatchOps: 4 } });
    for (const name of ['a', 'b', 'c']) {
      editor.dispatch('node.rename', { id: 'n2', name }); // 2 ops each
    }
    editor.undo();
    editor.undo();
    expect(editor.undo()).toBe(false); // only 2 entries fit
    const tiny = make({ history: { maxPatchOps: 1 } });
    tiny.dispatch('node.rename', { id: 'n2', name: 'a' });
    expect(tiny.getState().canUndo).toBe(true);
    tiny.dispatch('node.rename', { id: 'n2', name: 'b' });
    tiny.undo();
    expect(tiny.undo()).toBe(false);
    expect(tiny.getState().document.nodes.n2).toMatchObject({ name: 'a' });
  });

  it('redo entries count toward the cap and are released by a new command', () => {
    const editor = make({ history: { maxPatchOps: 4 } });
    editor.dispatch('node.rename', { id: 'n2', name: 'a' });
    editor.dispatch('node.rename', { id: 'n2', name: 'b' });
    editor.undo();
    editor.dispatch('node.rename', { id: 'n2', name: 'c' });
    editor.dispatch('node.rename', { id: 'n2', name: 'd' });
    editor.undo();
    expect(editor.undo()).toBe(true);
    expect(editor.undo()).toBe(false);
  });
});

describe('dirty tracking', () => {
  it('follows save, undo, redo and eviction', () => {
    const editor = make({ history: { maxEntries: 1 } });
    expect(editor.getState().dirty).toBe(false);
    editor.dispatch('node.rename', { id: 'n2', name: 'a' });
    expect(editor.getState().dirty).toBe(true);
    editor.markSaved();
    expect(editor.getState().dirty).toBe(false);
    editor.undo();
    expect(editor.getState().dirty).toBe(true);
    editor.redo();
    expect(editor.getState().dirty).toBe(false);
    editor.dispatch('node.rename', { id: 'n2', name: 'b' }); // evicts the saved entry
    editor.undo(); // back at the state that was saved
    expect(editor.getState().dirty).toBe(false);
    editor.redo();
    expect(editor.getState().dirty).toBe(true);
  });

  it('stays dirty when the saved entry is cleared from redo', () => {
    const editor = make();
    editor.dispatch('node.rename', { id: 'n2', name: 'a' });
    editor.markSaved();
    editor.undo();
    editor.dispatch('node.rename', { id: 'n2', name: 'b' });
    editor.undo();
    expect(editor.getState().dirty).toBe(true); // the saved entry is gone for good
  });

  it('reset marks clean and clears history', () => {
    const editor = make();
    editor.dispatch('node.rename', { id: 'n2', name: 'a' });
    editor.reset(sampleDocument());
    expect(editor.getState()).toMatchObject({ dirty: false, canUndo: false, canRedo: false });
    expect(editor.getLastCommand()).toBeNull();
  });
});

describe('save points', () => {
  const rename = (editor: ReturnType<typeof make>, name: string) => editor.dispatch('node.rename', { id: 'n2', name });
  const dirty = (editor: ReturnType<typeof make>) => editor.getState().dirty;

  it('savePoint changes no state, notifies nobody and holds the current document', () => {
    const editor = make();
    rename(editor, 'a');
    const before = editor.getState();
    const listener = vi.fn<() => void>();
    editor.subscribe(listener);
    const point = editor.savePoint();
    expect(point.document).toBe(before.document);
    expect(Object.isFrozen(point)).toBe(true);
    expect(editor.getState()).toBe(before);
    expect(listener).not.toHaveBeenCalled();
  });

  it('an edit after the point stays dirty after markSaved(point); undoing it is clean', () => {
    const editor = make();
    rename(editor, 'a');
    const point = editor.savePoint();
    rename(editor, 'b');
    editor.markSaved(point);
    expect(dirty(editor)).toBe(true);
    editor.undo();
    expect(editor.getState().document).toEqual(point.document);
    expect(dirty(editor)).toBe(false);
  });

  it('an undo during the save is dirty; redo is clean', () => {
    const editor = make();
    rename(editor, 'a');
    const point = editor.savePoint();
    editor.undo();
    editor.markSaved(point);
    expect(dirty(editor)).toBe(true);
    editor.redo();
    expect(dirty(editor)).toBe(false);
  });

  it('a point taken in a gesture has the document from before it; cancel is clean', () => {
    const editor = make();
    rename(editor, 'a');
    const before = editor.getState().document;
    editor.beginGesture();
    editor.dispatch('node.move', { ids: ['n2'], dx: 5, dy: 0 });
    const point = editor.savePoint();
    expect(point.document).toBe(before);
    editor.markSaved(point);
    expect(editor.getState()).toMatchObject({ dirty: true, inGesture: true });
    editor.cancelGesture();
    expect(editor.getState().document).toEqual(point.document);
    expect(dirty(editor)).toBe(false);
  });

  it('a point taken in a gesture is dirty once the gesture ends, and clean after undo', () => {
    const editor = make();
    editor.beginGesture();
    editor.dispatch('node.move', { ids: ['n2'], dx: 5, dy: 0 });
    const point = editor.savePoint();
    editor.endGesture();
    editor.markSaved(point);
    expect(dirty(editor)).toBe(true);
    editor.undo();
    expect(dirty(editor)).toBe(false);
  });

  it('is dirty when the entry of the point was evicted during the save', () => {
    const editor = make({ history: { maxEntries: 1 } });
    rename(editor, 'a');
    const point = editor.savePoint();
    rename(editor, 'b');
    rename(editor, 'c');
    editor.markSaved(point);
    expect(dirty(editor)).toBe(true);
    editor.undo(); // back to 'b', as far as undo goes
    expect(dirty(editor)).toBe(true);
  });

  it('ignores a point from before reset(), without an event', () => {
    const editor = make();
    const clean = editor.savePoint();
    rename(editor, 'a');
    const edited = editor.savePoint();
    editor.reset(sampleDocument());
    rename(editor, 'b'); // a new history
    const before = editor.getState();
    const listener = vi.fn<() => void>();
    editor.subscribe(listener);
    editor.markSaved(clean);
    editor.markSaved(edited);
    expect(editor.getState()).toBe(before);
    expect(before.dirty).toBe(true);
    expect(listener).not.toHaveBeenCalled();
  });

  it('markSaved() without a point saves the current state and sends one meta event', () => {
    const editor = make();
    rename(editor, 'a');
    const changes: EditorChange[] = [];
    editor.subscribe((_, change) => changes.push(change));
    editor.markSaved();
    expect(dirty(editor)).toBe(false);
    expect(changes).toEqual([{ source: 'meta', patches: [] }]);
  });
});

describe('gestures', () => {
  it('50 moves in a gesture are one undo step labelled "Move"', () => {
    const editor = make();
    const start = editor.getState().document;
    editor.beginGesture();
    expect(editor.getState().inGesture).toBe(true);
    for (let i = 0; i < 50; i++) {
      editor.dispatch('node.move', { ids: ['n2'], dx: 1, dy: 2 });
    }
    expect(x(editor.getState().document, 'n2')).toBe(70); // live during the gesture
    expect(editor.getState()).toMatchObject({ undoLabel: 'Move', dirty: true });
    editor.endGesture();
    expect(editor.getState()).toMatchObject({ inGesture: false, undoLabel: 'Move' });
    expect(editor.undo()).toBe(true);
    expect(editor.getState().document).toStrictEqual(start);
    expect(editor.undo()).toBe(false);
    editor.redo();
    expect(x(editor.getState().document, 'n2')).toBe(70);
  });

  it('compacts replace-only gestures to one op pair per path', () => {
    const editor = make();
    editor.beginGesture();
    for (let i = 0; i < 20; i++) {
      editor.dispatch('node.move', { ids: ['n2'], dx: 1, dy: 1 });
    }
    const changes: EditorChange[] = [];
    editor.subscribe((_, c) => changes.push(c));
    editor.endGesture();
    editor.undo();
    expect(changes.map((c) => c.patches?.length)).toEqual([0, 2]);
    editor.redo();
    expect(changes[2]?.patches).toHaveLength(2);
  });

  it('does not compact when ops are not all replaces', () => {
    const editor = make();
    editor.beginGesture('Draw');
    editor.dispatch('node.insert', { parentId: 'n1', node: createNode('rectangle', {}, sequentialIds('r')) });
    editor.dispatch('node.move', { ids: ['r1'], dx: 3, dy: 3 });
    editor.endGesture();
    expect(editor.getState().undoLabel).toBe('Draw');
    editor.undo();
    expect(editor.getState().document.nodes.r1).toBeUndefined();
    editor.redo();
    expect(x(editor.getState().document, 'r1')).toBe(3);
  });

  it('does not compact when one path is a prefix of another', () => {
    const registry = new CommandRegistry();
    registry.register(
      defineCommand({
        type: 'x.t1',
        label: 'T1',
        run(d) {
          d.nodes.n2!.transform = [1, 0, 0, 1, 7, 7];
        },
      }),
      defineCommand({
        type: 'x.t2',
        label: 'T2',
        run(d) {
          d.nodes.n2!.transform[4] = 9;
        },
      }),
    );
    const editor = make({ registry });
    const start = editor.getState().document;
    editor.beginGesture();
    editor.dispatchCommand({ type: 'x.t1' });
    editor.dispatchCommand({ type: 'x.t2' });
    editor.endGesture();
    expect(editor.getState().undoLabel).toBe('T1');
    editor.undo();
    expect(editor.getState().document).toStrictEqual(start);
  });

  it('an empty gesture records nothing', () => {
    const editor = make();
    editor.beginGesture();
    editor.dispatch('node.move', { ids: ['n2'], dx: 0, dy: 0 });
    editor.endGesture();
    expect(editor.getState()).toMatchObject({ canUndo: false, inGesture: false, dirty: false });
    editor.endGesture(); // no gesture open: ignored
    editor.cancelGesture();
  });

  it('cancelGesture restores the document and selection and records nothing', () => {
    const editor = make();
    editor.setSelection({ ids: ['n2'] });
    const start = editor.getState();
    editor.beginGesture();
    editor.dispatch('node.move', { ids: ['n2'], dx: 10, dy: 10 });
    editor.dispatch('node.insert', { parentId: 'n1', node: createNode('rectangle', {}, sequentialIds('r')) });
    editor.cancelGesture();
    expect(editor.getState().document).toStrictEqual(start.document);
    expect(editor.getState().selection).toStrictEqual(start.selection);
    expect(editor.getState()).toMatchObject({ canUndo: false, inGesture: false, dirty: false });
  });

  it('undo during a gesture cancels it, and redo returns false', () => {
    const editor = make();
    editor.dispatch('node.rename', { id: 'n2', name: 'a' });
    editor.undo();
    const start = editor.getState().document;
    editor.beginGesture();
    editor.dispatch('node.move', { ids: ['n2'], dx: 10, dy: 10 });
    expect(editor.redo()).toBe(false);
    expect(editor.getState()).toMatchObject({ canRedo: false, canUndo: true });
    expect(editor.undo()).toBe(true);
    expect(editor.getState().document).toStrictEqual(start);
    expect(editor.getState().canRedo).toBe(false); // the gesture's first change cleared redo
  });

  it('the first patch-producing dispatch clears redo; beginGesture twice throws', () => {
    const editor = make();
    editor.dispatch('node.rename', { id: 'n2', name: 'a' });
    editor.undo();
    editor.beginGesture();
    expect(() => editor.beginGesture()).toThrow(/gesture/);
    editor.dispatch('node.move', { ids: ['n2'], dx: 0, dy: 0 });
    editor.dispatch('node.move', { ids: ['n2'], dx: 1, dy: 0 });
    editor.endGesture();
    expect(editor.getState().canRedo).toBe(false);
  });

  it('reset discards an open gesture', () => {
    const editor = make();
    editor.beginGesture();
    editor.dispatch('node.rename', { id: 'n2', name: 'a' });
    editor.reset(sampleDocument());
    expect(editor.getState().inGesture).toBe(false);
  });
});

describe('selection', () => {
  it('insert selects the new node; undo restores the old selection and redo the new one', () => {
    const editor = make();
    editor.setSelection({ ids: ['n2'] });
    editor.dispatch('node.insert', { parentId: 'n1', node: createNode('rectangle', {}, sequentialIds('r')) });
    expect(editor.getState().selection.ids).toEqual(['r1']);
    editor.undo();
    expect(editor.getState().selection.ids).toEqual(['n2']);
    editor.redo();
    expect(editor.getState().selection.ids).toEqual(['r1']);
  });

  it('prunes selected nodes that undo removes', () => {
    const editor = make();
    editor.dispatch('node.insert', { parentId: 'n1', node: createNode('rectangle', {}, sequentialIds('r')) });
    editor.setSelection({ ids: ['r1', 'n2'] });
    editor.undo();
    expect(editor.getState().selection.ids).toEqual([]);
    editor.setSelection({ ids: ['n2'], focusedGroupId: 'n3' });
    expect(editor.getState().selection).toMatchObject({ ids: ['n2'], focusedGroupId: 'n3' });
  });

  it('prunes a later selection when undo removes it, even if selectionBefore had it', () => {
    const editor = make();
    editor.dispatch('node.insert', { parentId: 'n1', node: createNode('rectangle', {}, sequentialIds('r')) });
    editor.setSelection({ ids: ['n2'] });
    editor.dispatch('node.insert', { parentId: 'n1', node: createNode('rectangle', {}, sequentialIds('s')) });
    editor.undo();
    editor.undo();
    editor.redo();
    editor.redo();
    expect(editor.getState().selection.ids).toEqual(['s1']);
  });

  it('a selection-only change records nothing and is deduplicated', () => {
    const editor = make();
    const listener = vi.fn<() => void>();
    editor.subscribe(listener);
    editor.setSelection({ ids: ['n2', 'n2', 'ghost', 'n6'] });
    expect(editor.getState().selection.ids).toEqual(['n2', 'n6']);
    expect(editor.getState().canUndo).toBe(false);
    editor.setSelection({ ids: ['n2', 'n6'] });
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('selection can change inside a gesture without a history entry', () => {
    const editor = make();
    editor.beginGesture();
    editor.setSelection({ ids: ['n2'] });
    editor.endGesture();
    expect(editor.getState().canUndo).toBe(false);
  });

  it('a command that removes nothing keeps the selection object', () => {
    const editor = make();
    editor.setSelection({ ids: ['n2'] });
    const sel = editor.getState().selection;
    editor.dispatch('node.move', { ids: ['n2'], dx: 1, dy: 1 });
    expect(editor.getState().selection).toBe(sel);
    editor.dispatchCommand({ type: 'node.rename', args: { id: 'n2', name: 'zz' } });
    expect(editor.getState().selection).toBe(sel);
  });

  it('a selection change from a no-op command is applied and notified', () => {
    const registry = new CommandRegistry();
    registry.register(
      defineCommand({ type: 'x.select', label: 'Select', run: (_d, _a, ctx) => ctx.setSelection({ ids: ['n2'] }) }),
    );
    const editor = make({ registry });
    const listener = vi.fn<(s: unknown, c: unknown) => void>();
    editor.subscribe(listener);
    expect(editor.dispatchCommand({ type: 'x.select' })).toEqual({ ok: true, recorded: false });
    expect(editor.getState().selection.ids).toEqual(['n2']);
    expect(listener.mock.calls[0]?.[1]).toEqual({ source: 'selection', patches: [] });
  });
});

describe('validation', () => {
  const badRegistry = () => {
    const registry = new CommandRegistry();
    registry.register(
      defineCommand({
        type: 'x.break',
        label: 'Break',
        run(d) {
          d.pages[0]!.children.push('ghost');
        },
      }),
    );
    return registry;
  };

  it("'every' throws CommandValidationError and leaves state unchanged", () => {
    const editor = make({ registry: badRegistry(), validate: 'every' });
    const before = editor.getState();
    expect(() => editor.dispatchCommand({ type: 'x.break' })).toThrow(CommandValidationError);
    expect(editor.getState()).toBe(before);
    expect(editor.getLastCommand()).toBeNull();
  });

  it("'off' does not validate", () => {
    const editor = make({ registry: badRegistry(), validate: 'off' });
    expect(editor.dispatchCommand({ type: 'x.break' })).toEqual({ ok: true, recorded: true });
  });

  it("'commit' skips gesture steps and validates at endGesture, reverting on failure", () => {
    const editor = make({ registry: badRegistry(), validate: 'commit' });
    const before = editor.getState().document;
    expect(() => editor.dispatchCommand({ type: 'x.break' })).toThrow(CommandValidationError);
    editor.beginGesture();
    editor.dispatchCommand({ type: 'x.break' });
    expect(() => editor.endGesture()).toThrow(CommandValidationError);
    expect(editor.getState()).toMatchObject({ inGesture: false, canUndo: false });
    expect(editor.getState().document).toStrictEqual(before);
  });

  it("'every' validates each gesture step; 'commit' passes valid gestures", () => {
    const editor = make({ registry: badRegistry(), validate: 'every' });
    editor.beginGesture();
    expect(() => editor.dispatchCommand({ type: 'x.break' })).toThrow(CommandValidationError);
    editor.cancelGesture();
    const ok = make({ validate: 'commit' });
    ok.beginGesture();
    ok.dispatch('node.move', { ids: ['n2'], dx: 1, dy: 1 });
    ok.endGesture();
    expect(ok.getState().canUndo).toBe(true);
  });
});

describe('node.insert errors', () => {
  it('rejects bad parents, indexes and duplicate ids', () => {
    const editor = make();
    const node = createNode('rectangle', {}, sequentialIds('r'));
    const code = (parentId: string, extra: object = {}, n = node) => {
      const r = editor.dispatchCommand({ type: 'node.insert', args: { parentId, node: n, ...extra } });
      return r.ok ? 'ok' : r.error.code;
    };
    expect(code('ghost')).toBe('not_found');
    expect(code('n2')).toBe('not_container');
    expect(code('n1', { index: 99 })).toBe('bad_index');
    expect(code('n1', { index: -1 })).toBe('invalid_args');
    expect(code('n1', {}, { ...node, id: 'n2' })).toBe('duplicate_id');
    expect(code('n1', {}, { ...node, id: '' })).toBe('invalid_args');
    expect(code('p1', { index: 0 })).toBe('ok');
    expect(editor.getState().document.pages[0]!.children[0]).toBe('r1');
    expect(editor.getState().selection.pageId).toBe('p1');
  });

  it('selects the page of a node on another page', () => {
    const editor = make();
    const node = createNode('rectangle', {}, sequentialIds('r'));
    editor.dispatch('node.insert', { parentId: 'n11', node });
    expect(editor.getState().selection).toMatchObject({ pageId: 'p2', ids: ['r1'] });
    editor.undo();
    expect(editor.getState().selection.pageId).toBe('p1');
  });

  it('keeps stack gaps valid', () => {
    const editor = make();
    editor.dispatchCommand({
      type: 'node.insert',
      args: { parentId: 'n3', index: 1, node: createNode('rectangle', {}, sequentialIds('r')) },
    });
    expect(editor.getState().document.nodes.n3).toMatchObject({ children: ['n4', 'r1', 'n5'] });
  });

  it('moves several nodes and renames', () => {
    const editor = make();
    editor.dispatch('node.move', { ids: ['n2', 'n2', 'n3'], dx: 1, dy: 1 });
    expect(x(editor.getState().document, 'n2')).toBe(21);
    expect(editor.dispatchCommand({ type: 'node.rename', args: { id: 'ghost', name: 'a' } })).toMatchObject({
      ok: false,
    });
  });
});

describe('dirty tracking after eviction', () => {
  it('is dirty when undo reaches the state after the last evicted entry', () => {
    const editor = make({ history: { maxEntries: 1 } });
    editor.dispatch('node.rename', { id: 'n2', name: 'a' });
    editor.dispatch('node.rename', { id: 'n2', name: 'b' }); // evicts entry 1
    editor.undo();
    expect(editor.getState().document.nodes.n2).toMatchObject({ name: 'a' });
    expect(editor.getState().dirty).toBe(true);
  });

  it('markSaved on an emptied-by-eviction stack, then redo, is dirty; undo is clean again', () => {
    const editor = make({ history: { maxEntries: 1 } });
    editor.dispatch('node.rename', { id: 'n2', name: 'a' });
    editor.dispatch('node.rename', { id: 'n2', name: 'b' });
    editor.undo();
    editor.markSaved();
    expect(editor.getState().dirty).toBe(false);
    editor.redo();
    expect(editor.getState().dirty).toBe(true);
    editor.undo();
    expect(editor.getState().dirty).toBe(false);
  });

  it('a saved entry that was evicted is clean when undo returns to it', () => {
    const editor = make({ history: { maxEntries: 1 } });
    editor.dispatch('node.rename', { id: 'n2', name: 'a' });
    editor.markSaved();
    editor.dispatch('node.rename', { id: 'n2', name: 'b' });
    expect(editor.getState().dirty).toBe(true);
    editor.undo();
    expect(editor.getState().dirty).toBe(false);
  });
});

describe('node.insert containers and selection input', () => {
  it('rejects an inserted container whose children are not in the subtree (ADR 0011 §3 step 2)', () => {
    const editor = make();
    const before = editor.getState();
    const codes = [
      ['n2', 'ghost'],
      ['ghost', 'n2'],
    ].map((children) => {
      const group = createNode('group', { id: 'gX', children }, sequentialIds('g'));
      const result = editor.dispatchCommand({ type: 'node.insert', args: { parentId: 'p1', node: group } });
      return result.ok ? 'ok' : result.error.code;
    });
    expect(codes).toEqual(['multiple_parents', 'dangling_ref']);
    expect(editor.getState()).toBe(before);
  });

  it('setSelection ignores explicit undefined fields', () => {
    const editor = make();
    editor.setSelection({ ids: ['n2'] });
    editor.setSelection({ ids: undefined, pageId: undefined, focusedGroupId: undefined });
    expect(editor.getState().selection.ids).toEqual(['n2']);
  });
});

describe('reserved ids (prototype keys)', () => {
  const reserved = ['__proto__', 'constructor', 'toString', 'hasOwnProperty'];
  const node = createNode('rectangle', {}, sequentialIds('r'));

  it.each(reserved)('rename, move and insert parent "%s" fail cleanly', (id) => {
    const editor = make();
    const before = editor.getState();
    const results = [
      editor.dispatchCommand({ type: 'node.rename', args: { id, name: 'PWNED' } }),
      editor.dispatchCommand({ type: 'node.move', args: { ids: [id], dx: 1, dy: 1 } }),
      editor.dispatchCommand({ type: 'node.insert', args: { parentId: id, node } }),
      editor.dispatchCommand({ type: 'node.insert', args: { parentId: 'p1', node: { ...node, id } } }),
    ];
    expect(results.map((r) => (r.ok ? 'ok' : r.error.code))).toEqual([
      'not_found',
      'not_found',
      'not_found',
      'invalid_args',
    ]);
    expect(editor.getState()).toBe(before);
    expect(Object.hasOwn(Object.prototype, 'name')).toBe(false);
    expect(({} as { name?: string }).name).toBeUndefined();
  });

  it('selection ignores reserved ids', () => {
    const editor = make();
    editor.setSelection({ ids: ['__proto__', 'constructor', 'n2'] });
    expect(editor.getState().selection.ids).toEqual(['n2']);
  });
});
