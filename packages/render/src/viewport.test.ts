import { describe, expect, it } from 'vitest';
import { DEFAULT_VIEWPORT, documentToScreen } from './viewport';

describe('documentToScreen', () => {
  it('is the identity for the default viewport', () => {
    expect(documentToScreen(DEFAULT_VIEWPORT, { x: 3, y: 4 })).toEqual({ x: 3, y: 4 });
  });

  it('applies zoom, then pan', () => {
    expect(documentToScreen({ zoom: 2, panX: 10, panY: -5 }, { x: 3, y: 4 })).toEqual({
      x: 16,
      y: 3,
    });
  });
});
