import { describe, expect, it } from 'vitest';
import { inCone, placeRoot, placeSubmenu, typeaheadMatch } from './menu-geometry';

const viewport = { width: 1440, height: 900 };

describe('placeRoot', () => {
  it('goes under the button, left edges level', () => {
    expect(placeRoot({ left: 8, top: 0, right: 48, bottom: 40 }, { width: 240, height: 700 }, viewport)).toEqual({
      left: 8,
      top: 40,
      maxHeight: 852,
    });
  });

  it('keeps inside a narrow window, and scrolls at 600px', () => {
    const placed = placeRoot(
      { left: 8, top: 0, right: 48, bottom: 40 },
      { width: 240, height: 300 },
      { width: 200, height: 600 },
    );
    expect(placed).toEqual({ left: 8, top: 40, maxHeight: 552 });
  });
});

describe('placeSubmenu', () => {
  const parent = { left: 8, top: 40, right: 248, bottom: 300 };
  const size = { width: 300, height: 200 };

  it('goes right of the parent, overlapping by 2px, level with the parent row', () => {
    expect(placeSubmenu(parent, 100, size, viewport)).toEqual({ left: 246, top: 96, maxHeight: 796 });
  });

  it('flips to the parent left edge when it would pass the right edge', () => {
    const wide = { left: 1000, top: 40, right: 1240, bottom: 300 };
    expect(placeSubmenu(wide, 100, size, viewport).left).toBe(1000 + 2 - 300);
  });

  it('insets into the parent when neither side fits', () => {
    const narrow = { left: 8, top: 40, right: 248, bottom: 300 };
    const placed = placeSubmenu(narrow, 100, { width: 300, height: 200 }, { width: 320, height: 600 });
    expect(placed.left).toBe(12); // 8 + 16 = 24, then kept 8px inside the window: 320 - 8 - 300
  });

  it('shifts up to stay 8px above the bottom, and never above 8px from the top', () => {
    expect(placeSubmenu(parent, 700, { width: 300, height: 400 }, viewport)).toMatchObject({ top: 492 });
    expect(placeSubmenu(parent, 700, { width: 300, height: 2000 }, viewport)).toMatchObject({ top: 8, maxHeight: 884 });
  });
});

describe('inCone', () => {
  const apex = { x: 100, y: 50 };
  const top = { x: 250, y: 0 };
  const bottom = { x: 250, y: 200 };

  it('is true inside the triangle and false outside', () => {
    expect(inCone({ x: 150, y: 60 }, apex, top, bottom)).toBe(true);
    expect(inCone({ x: 150, y: 90 }, apex, top, bottom)).toBe(true);
    expect(inCone({ x: 150, y: 150 }, apex, top, bottom)).toBe(false); // below the lower edge
    expect(inCone({ x: 120, y: 5 }, apex, top, bottom)).toBe(false);
    expect(inCone({ x: 50, y: 50 }, apex, top, bottom)).toBe(false); // behind the apex
  });

  it('works with the submenu on the left', () => {
    expect(inCone({ x: 60, y: 60 }, { x: 100, y: 50 }, { x: 10, y: 0 }, { x: 10, y: 200 })).toBe(true);
  });
});

describe('typeaheadMatch', () => {
  const labels = ['New', 'Open…', 'Open Recent', 'Close', 'Save'];

  it('starts after the focused row and wraps', () => {
    expect(typeaheadMatch(labels, 1, 'o', false)).toBe(2);
    expect(typeaheadMatch(labels, 2, 'o', false)).toBe(1);
    expect(typeaheadMatch(labels, 4, 'n', false)).toBe(0);
  });

  it('is case-insensitive, and an extended prefix may stay on the focused row', () => {
    expect(typeaheadMatch(labels, 2, 'OPEN R', true)).toBe(2);
    expect(typeaheadMatch(labels, 1, 'open', true)).toBe(1);
  });

  it('is -1 for no match', () => {
    expect(typeaheadMatch(labels, 0, 'z', false)).toBe(-1);
  });
});
