import { sampleDocument } from '@bp/model/testing';
import { describe, expect, it } from 'vitest';
import { emptySelection, findPageId, normalizeSelection } from './selection';

describe('normalizeSelection', () => {
  const doc = sampleDocument();
  const sel = (over: object = {}) => ({ pageId: 'p1', ids: ['n2'], focusedGroupId: null, ...over });

  it('returns the same object when nothing changes', () => {
    const frozen = normalizeSelection(doc, sel());
    expect(normalizeSelection(doc, frozen)).toBe(frozen);
  });

  it('drops missing, duplicate and off-page ids; clears a gone focused group', () => {
    const out = normalizeSelection(doc, sel({ ids: ['n2', 'n2', 'zzz', 'n12'], focusedGroupId: 'zzz' }));
    expect(out).toEqual({ pageId: 'p1', ids: ['n2'], focusedGroupId: null });
    expect(Object.isFrozen(out) && Object.isFrozen(out.ids)).toBe(true);
  });

  it('keeps a focused group that is on the page', () => {
    expect(normalizeSelection(doc, sel({ focusedGroupId: 'n3' })).focusedGroupId).toBe('n3');
  });

  it('falls back to the first page when the page is gone', () => {
    expect(normalizeSelection(doc, sel({ pageId: 'gone', ids: [] })).pageId).toBe('p1');
  });

  it('empty selection and findPageId', () => {
    expect(emptySelection(doc)).toEqual({ pageId: 'p1', ids: [], focusedGroupId: null });
    expect(findPageId(doc, 'n12')).toBe('p2');
    expect(findPageId(doc, 'p2')).toBe('p2');
    expect(findPageId(doc, 'nope')).toBeUndefined();
    expect(emptySelection({ ...doc, pages: [] }).pageId).toBe('');
    expect(normalizeSelection({ ...doc, pages: [] }, sel()).ids).toEqual([]);
  });
});
