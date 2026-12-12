import { describe, expect, it } from 'vitest';
import { compactPatches, History, type HistoryEntry } from './history';
import { emptySelection } from './selection';
import { sampleDocument } from '@bp/model/testing';
import type { Patch } from 'immer';

const sel = emptySelection(sampleDocument());
const entry = (id: number, ops = 1): HistoryEntry => ({
  id,
  label: `E${id}`,
  patches: Array.from({ length: ops }, () => ({ op: 'replace', path: ['a'], value: 1 }) as Patch),
  inversePatches: [],
  selectionBefore: sel,
  selectionAfter: sel,
});

describe('History', () => {
  it('evicts the oldest entries over maxEntries and tracks cost', () => {
    const h = new History({ maxEntries: 2, maxPatchOps: Infinity });
    [1, 2, 3].forEach((i) => h.push(entry(i)));
    expect([h.undoSize, h.totalCost, h.undoTop?.id]).toEqual([2, 2, 3]);
    h.popUndo();
    expect([h.redoSize, h.redoTop?.id, h.undoTop?.id]).toEqual([1, 3, 2]);
    h.push(entry(4));
    expect([h.redoSize, h.totalCost]).toEqual([0, 2]);
    expect(h.popRedo()).toBeUndefined();
    h.clear();
    expect([h.undoSize, h.totalCost, h.popUndo()]).toEqual([0, 0, undefined]);
  });

  it('evicts by cost but keeps the newest entry', () => {
    const h = new History({ maxEntries: Infinity, maxPatchOps: 3 });
    h.push(entry(1, 2));
    h.push(entry(2, 2));
    expect([h.undoSize, h.undoTop?.id]).toEqual([1, 2]);
    h.push(entry(3, 10));
    expect([h.undoSize, h.undoTop?.id]).toEqual([1, 3]);
  });
});

describe('compactPatches', () => {
  const r = (path: (string | number)[], value: unknown): Patch => ({ op: 'replace', path, value });
  it('keeps the last forward and the earliest inverse per path', () => {
    const out = compactPatches([r(['a'], 1), r(['a'], 2), r(['b'], 5)], [r(['b'], 0), r(['a'], 1), r(['a'], 0)]);
    expect(out.patches).toEqual([r(['a'], 2), r(['b'], 5)]);
    expect(out.inversePatches).toEqual([r(['b'], 0), r(['a'], 0)]);
  });
  it('leaves non-replace ops, prefixes and empty input alone', () => {
    const add: Patch = { op: 'add', path: ['a'], value: 1 };
    expect(compactPatches([add], [r(['a'], 0)]).patches).toEqual([add]);
    const p = [r(['a'], 1), r(['a', 0], 1)];
    expect(compactPatches(p, []).patches).toBe(p);
    expect(compactPatches([], []).patches).toEqual([]);
  });
});
