import { sequentialIds, validateDocument, type BpDocument } from '@bp/model';
import { arbDocument } from '@bp/model/testing';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createEditor, type Editor } from './editor';
import type { Selection } from './selection';
import { arbStep, resolveStep, testRegistry, type Step } from './testing';

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

interface Snap {
  doc: BpDocument;
  sel: Selection;
}
interface ModelEntry {
  before: Snap;
  after: Snap;
}

function setup(doc: BpDocument) {
  const editor = createEditor({
    document: clone(doc),
    registry: testRegistry(),
    ids: sequentialIds('x'),
    validate: 'every',
  });
  return { editor, stepIds: sequentialIds('t') };
}

const snap = (editor: Editor): Snap => ({ doc: editor.getState().document, sel: editor.getState().selection });

/** Runs one step; returns the entry it recorded, if any. */
function run(editor: Editor, step: Step, stepIds: () => string): ModelEntry | null {
  const before = snap(editor);
  const resolved = resolveStep(before.doc, before.sel.pageId, step, stepIds);
  if ('selection' in resolved) {
    editor.setSelection(resolved.selection);
    return null;
  }
  const result = editor.dispatchCommand(resolved.command);
  if (result.ok && result.recorded) {
    return { before, after: snap(editor) };
  }
  expect(editor.getState().document).toBe(before.doc);
  return null;
}

/** Checks the editor shows `expected` (when an undo or redo happened). */
function expectSnap(editor: Editor, expected: Snap | undefined): void {
  const actual = expected ?? snap(editor);
  expect(snap(editor)).toStrictEqual(actual);
}

function expectValid(editor: Editor): void {
  expect(validateDocument(editor.getState().document).ok).toBe(true);
}

const arbSteps = fc.array(arbStep(), { minLength: 1, maxLength: 30 });
const doc = () => arbDocument({ maxNodes: 15 });

describe('undo/redo properties', () => {
  it('undo-all returns the original document and redo-all the final one', () => {
    fc.assert(
      fc.property(doc(), arbSteps, (initial, steps) => {
        const { editor, stepIds } = setup(initial);
        const original = editor.getState().document;
        const entries: ModelEntry[] = [];
        for (const step of steps) {
          const entry = run(editor, step, stepIds);
          if (entry) {
            entries.push(entry);
          }
          expectValid(editor);
        }
        const final = editor.getState().document;
        for (const entry of [...entries].reverse()) {
          expect(editor.undo()).toBe(true);
          expect(editor.getState().document).toStrictEqual(entry.before.doc);
          expect(editor.getState().selection).toStrictEqual(entry.before.sel);
          expectValid(editor);
        }
        expect(editor.getState().canUndo).toBe(false);
        expect(editor.getState().document).toStrictEqual(clone(initial));
        expect(editor.getState().document).toStrictEqual(original);
        for (const entry of entries) {
          expect(editor.redo()).toBe(true);
          expect(editor.getState().selection).toStrictEqual(entry.after.sel);
          expectValid(editor);
        }
        expect(editor.getState().canRedo).toBe(false);
        expect(editor.getState().document).toStrictEqual(final);
      }),
      { numRuns: 100 },
    );
  });

  it('holds when commands are grouped into random gestures', () => {
    const arbGroup = fc.record({ gesture: fc.boolean(), steps: fc.array(arbStep(), { minLength: 1, maxLength: 6 }) });
    fc.assert(
      fc.property(doc(), fc.array(arbGroup, { minLength: 1, maxLength: 8 }), (initial, groups) => {
        const { editor, stepIds } = setup(initial);
        const entries: ModelEntry[] = [];
        for (const group of groups) {
          const before = snap(editor);
          if (group.gesture) {
            editor.beginGesture();
            let recorded = false;
            for (const step of group.steps) {
              recorded = run(editor, step, stepIds) !== null || recorded;
              expectValid(editor);
            }
            editor.endGesture();
            if (recorded) {
              entries.push({ before, after: snap(editor) });
            }
          } else {
            for (const step of group.steps) {
              const entry = run(editor, step, stepIds);
              if (entry) {
                entries.push(entry);
              }
            }
          }
        }
        const final = snap(editor);
        for (const entry of [...entries].reverse()) {
          expect(editor.undo()).toBe(true);
          expect(editor.getState().document).toStrictEqual(entry.before.doc);
          expect(editor.getState().selection).toStrictEqual(entry.before.sel);
        }
        expect(editor.getState().canUndo).toBe(false);
        expect(editor.getState().document).toStrictEqual(clone(initial));
        for (const entry of entries) {
          expect(editor.redo()).toBe(true);
          expect(editor.getState().selection).toStrictEqual(entry.after.sel);
        }
        expect(editor.getState().document).toStrictEqual(final.doc);
      }),
      { numRuns: 100 },
    );
  });

  it('interleaved undo, redo and new commands match a snapshot model (redo cleared on new command)', () => {
    const arbOp = fc.oneof(
      { arbitrary: arbStep().map((step) => ({ op: 'step' as const, step })), weight: 3 },
      { arbitrary: fc.constant({ op: 'undo' as const }), weight: 2 },
      { arbitrary: fc.constant({ op: 'redo' as const }), weight: 2 },
    );
    fc.assert(
      fc.property(doc(), fc.array(arbOp, { minLength: 1, maxLength: 40 }), (initial, ops) => {
        const { editor, stepIds } = setup(initial);
        const undo: ModelEntry[] = [];
        let redo: ModelEntry[] = [];
        for (const op of ops) {
          let did: boolean | null = null; // result of undo()/redo(), if the op was one
          let moved: ModelEntry | undefined;
          let expected: Snap | undefined;
          if (op.op === 'step') {
            const entry = run(editor, op.step, stepIds);
            if (entry) {
              undo.push(entry);
              redo = [];
            }
          } else if (op.op === 'undo') {
            moved = undo.pop();
            did = editor.undo();
            expected = moved?.before;
            if (moved) {
              redo.push(moved);
            }
          } else {
            moved = redo.pop();
            did = editor.redo();
            expected = moved?.after;
            if (moved) {
              undo.push(moved);
            }
          }
          expect(did ?? null).toBe(did === null ? null : moved !== undefined);
          expectSnap(editor, expected);
          expect(editor.getState().canUndo).toBe(undo.length > 0);
          expect(editor.getState().canRedo).toBe(redo.length > 0);
          expectValid(editor);
        }
      }),
      { numRuns: 100 },
    );
  });
});

describe('random sessions exercise node.delete', () => {
  it('a fixed seed reaches successful deletes and both rejections', () => {
    const outcomes: Record<string, number> = {};
    fc.assert(
      fc.property(doc(), arbSteps, (initial, steps) => {
        const { editor, stepIds } = setup(initial);
        for (const step of steps) {
          const state = editor.getState();
          const resolved = resolveStep(state.document, state.selection.pageId, step, stepIds);
          if ('command' in resolved && resolved.command.type === 'node.delete') {
            const result = editor.dispatchCommand(resolved.command);
            const outcome = result.ok ? 'deleted' : result.error.code;
            outcomes[outcome] = (outcomes[outcome] ?? 0) + 1;
          } else if ('command' in resolved) {
            editor.dispatchCommand(resolved.command);
          }
        }
      }),
      { numRuns: 300, seed: 7 },
    );
    // Guards against resolveStep silently turning deletes into no-ops (QA, PR #137).
    expect(outcomes.deleted).toBeGreaterThanOrEqual(200);
    expect(outcomes.master_in_use).toBeGreaterThanOrEqual(1);
    expect(outcomes.inside_instance).toBeGreaterThanOrEqual(1);
    expect(Object.keys(outcomes).sort()).toEqual(['deleted', 'inside_instance', 'master_in_use']);
  });
});

describe('random sessions exercise subtree node.insert', () => {
  it('a fixed seed reaches copies of every editable kind, and they all succeed', () => {
    const outcomes: Record<string, number> = {};
    const types = new Set<string>();
    fc.assert(
      fc.property(doc(), arbSteps, (initial, steps) => {
        const { editor, stepIds } = setup(initial);
        for (const step of steps) {
          const state = editor.getState();
          const resolved = resolveStep(state.document, state.selection.pageId, step, stepIds);
          if ('command' in resolved && step.kind === 'insertSubtree' && resolved.command.type === 'node.insert') {
            const args = resolved.command.args as { node: { type: string }; descendants: unknown[] };
            const result = editor.dispatchCommand(resolved.command);
            const outcome = result.ok ? (args.descendants.length > 0 ? 'subtree' : 'single') : result.error.code;
            outcomes[outcome] = (outcomes[outcome] ?? 0) + 1;
            if (result.ok) {
              types.add(args.node.type);
            }
          } else if ('command' in resolved) {
            editor.dispatchCommand(resolved.command);
          } else {
            editor.setSelection(resolved.selection);
          }
        }
      }),
      { numRuns: 300, seed: 7 },
    );
    // A copy of a valid subtree into an editable container is always accepted.
    expect(Object.keys(outcomes).sort()).toEqual(['single', 'subtree']);
    expect(outcomes.subtree).toBeGreaterThanOrEqual(25);
    expect(outcomes.single).toBeGreaterThanOrEqual(100);
    for (const type of ['artboard', 'group', 'symbolMaster', 'symbolInstance', 'repeatGrid', 'booleanGroup']) {
      expect(types).toContain(type);
    }
  });
});
