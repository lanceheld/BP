import fc from 'fast-check';
import { afterEach, describe, expect, it } from 'vitest';
import { buildParentIndex } from '../geometry/bounds';
import { multiply, rotate } from '../matrix';
import { makeDoc, PAGE, RecordingBackend, translateM, type TestDoc } from '../test-helpers';
import type { FrameInfo } from './backend';
import { drawScene } from './draw-scene';
import {
  drawOverlay,
  hitTestOverlay,
  layoutArtboardTitles,
  layoutHover,
  layoutSelection,
  titleStatesFor,
  MAX_TITLE_CODE_POINTS,
  resetTitleCaches,
  sanitizeTitle,
  truncateTitle,
  type OverlayFont,
} from './overlay';
import { parseColor } from './paint';
import {
  ARTBOARD_TITLE_COLOR,
  ARTBOARD_TITLE_COLOR_HOVER,
  ARTBOARD_TITLE_COLOR_SELECTED,
  ARTBOARD_TITLE_FONT_SIZE,
  ARTBOARD_TITLE_GAP,
  ARTBOARD_TITLE_HIT_PAD,
  ARTBOARD_TITLE_MIN_WIDTH,
  HANDLE_FILL,
  HANDLE_MIN_BOX,
  HANDLE_STROKE,
  HOVER_COLOR,
  SELECTION_COLOR,
} from './theme';

const ELLIPSIS = '\u2026';

/** 6 px per code point, 3 px spaces, 8 px ellipsis, 2 px combining marks: easy arithmetic, no WASM. */
function advanceOf(ch: string): number {
  if (ch === ELLIPSIS) {
    return 8;
  }
  if (ch === ' ') {
    return 3;
  }
  return /\p{M}/u.test(ch) ? 2 : 6;
}
const font: OverlayFont = { advances: (text) => Array.from(text, advanceOf) };
const widthOf = (text: string) => Array.from(text, advanceOf).reduce((a, b) => a + b, 0);

afterEach(() => resetTitleCaches());

function frame(zoom = 1, panX = 0, panY = 0, dpr = 1, cssWidth = 1000, cssHeight = 800): FrameInfo {
  return { viewport: { zoom, panX, panY }, dpr, cssWidth, cssHeight };
}

function board(t: TestDoc, id: string, x: number, y: number, width = 400, props: Record<string, unknown> = {}) {
  t.add('artboard', id, { name: `Board ${id}`, width, height: 300, transform: translateM(x, y), ...props } as never);
}

describe('truncateTitle', () => {
  it('keeps text that fits, up to exactly the width', () => {
    expect(truncateTitle('Artboard', 48, font)).toEqual({ text: 'Artboard', width: 48 });
    expect(truncateTitle('Artboard', 1000, font)).toEqual({ text: 'Artboard', width: 48 });
  });

  it('cuts a long name to the longest prefix plus an ellipsis within the width', () => {
    // 'Artbo' is 30 px and the ellipsis 8 px; 'Artboa' + ellipsis would be 44.
    expect(truncateTitle('Artboard 1', 40, font)).toEqual({ text: `Artbo${ELLIPSIS}`, width: 38 });
    expect(truncateTitle('Artboard 1', 47.9, font)).toEqual({ text: `Artboa${ELLIPSIS}`, width: 44 });
  });

  it('trims trailing spaces before the ellipsis', () => {
    // 'abcd ' fits (27 + 8 = 35), 'abcd e' doesn't (33 + 8 = 41).
    expect(truncateTitle('abcd efgh', 36, font)).toEqual({ text: `abcd${ELLIPSIS}`, width: 32 });
  });

  it('draws nothing when not even one character and the ellipsis fit (no bare ellipsis)', () => {
    expect(truncateTitle('Artboard', 13.9, font)).toBeNull();
    expect(truncateTitle('Artboard', 14, font)).toEqual({ text: `A${ELLIPSIS}`, width: 14 });
    expect(truncateTitle(' Artboard', 13, font)).toBeNull();
    expect(truncateTitle('', 100, font)).toBeNull();
    expect(truncateTitle('A', 0, font)).toBeNull();
    expect(truncateTitle('A', Number.NaN, font)).toBeNull();
  });

  it('never splits a surrogate pair', () => {
    const r = truncateTitle('\u{1F600}\u{1F600}\u{1F600}\u{1F600}', 20, font);
    expect(r).toEqual({ text: `\u{1F600}\u{1F600}${ELLIPSIS}`, width: 20 });
  });

  it('never cuts a base letter from its combining mark', () => {
    // Each 'e' + U+0301 is one 8 px cluster. Cutting between them would fit 'é' + 'e' (14) + ellipsis in 22.
    expect(truncateTitle('e\u0301e\u0301e\u0301e\u0301', 22, font)?.text).toBe(`e\u0301${ELLIPSIS}`);
  });

  it('keeps joined emoji whole, with and without Intl.Segmenter', () => {
    const family = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}';
    const text = `${family}${family}${family}`;
    // A family is 5 code points: 6 + 6 + 6 + 6 + 6 = 30 px (the fake font measures the joiners too).
    for (const segmenter of [true, false]) {
      resetTitleCaches(segmenter);
      expect(truncateTitle(text, 40, font)?.text).toBe(`${family}${ELLIPSIS}`);
      expect(truncateTitle('e\u0301e\u0301e\u0301e\u0301', 22, font)?.text).toBe(`e\u0301${ELLIPSIS}`);
    }
  });

  it('always fits and is a prefix of the input (property)', () => {
    const unit = fc.constantFrom('a', 'W', ' ', '\u00E9', 'e\u0301', '\u{1F600}', '\u4E2D', '\u0416');
    fc.assert(
      fc.property(fc.string({ unit, maxLength: 40 }), fc.double({ min: 0, max: 300, noNaN: true }), (text, max) => {
        const r = truncateTitle(text, max, font);
        const kept = r === null || r.text === text ? (r?.text ?? '') : r.text.slice(0, -1);
        // null, the whole text, or a trimmed whole-cluster prefix plus the ellipsis, never wider than allowed.
        expect(r === null || r.width <= max).toBe(true);
        expect(r === null || Math.abs(r.width - widthOf(r.text)) < 1e-9).toBe(true);
        expect(r === null || r.text === text || r.text === `${kept}${ELLIPSIS}`).toBe(true);
        expect(text.startsWith(kept)).toBe(true);
        expect(r === null || r.text === text || kept === kept.trimEnd()).toBe(true);
        expect(kept).not.toMatch(/[\uD800-\uDBFF]$/);
      }),
    );
  });
});

describe('sanitizeTitle', () => {
  it('turns controls, tabs and line breaks into single spaces and trims', () => {
    expect(sanitizeTitle('Home\nscreen')).toBe('Home screen');
    expect(sanitizeTitle('Home\r\n\tscreen')).toBe('Home screen');
    expect(sanitizeTitle('a\u2028b\u2029c\u0085d\u0000e\u007f')).toBe('a b c d e');
    expect(sanitizeTitle('  spaced    out  ')).toBe('spaced out');
    expect(sanitizeTitle('\n\n ')).toBe('');
  });

  it('removes bidi controls so a name cannot reorder text', () => {
    expect(sanitizeTitle('\u202Eevil\u202C name\u200F\u2066x\u2069')).toBe('evil namex');
  });

  it('replaces lone surrogates and keeps pairs', () => {
    expect(sanitizeTitle('a\uD800b\uDC00c')).toBe('a\uFFFDb\uFFFDc');
    expect(sanitizeTitle('\u{1F600}')).toBe('\u{1F600}');
  });

  it('caps a name at 256 code points and marks the cut', () => {
    const long = sanitizeTitle('\u{1F600}'.repeat(300));
    expect(Array.from(long)).toHaveLength(MAX_TITLE_CODE_POINTS + 1);
    expect(long.endsWith(ELLIPSIS)).toBe(true);
    expect(sanitizeTitle('a'.repeat(256))).toBe('a'.repeat(256));
    const huge = sanitizeTitle('x'.repeat(1_000_000));
    expect(huge).toBe(`${'x'.repeat(256)}${ELLIPSIS}`);
  });
});

describe('layoutArtboardTitles', () => {
  it('puts the title flush left, its baseline 6 px above the top edge, with the spec hit region', () => {
    const t = makeDoc();
    board(t, 'a', 100, 100, 600, { name: 'Artboard' });
    // The e2e fixture's view: zoom 1.25, pan (-50, -60), so the artboard's corner is at (75, 65).
    const [title] = layoutArtboardTitles(t.doc, PAGE, frame(1.25, -50, -60), font);
    expect(title).toEqual({
      id: 'a',
      text: 'Artboard',
      x: 75,
      baseline: 65 - ARTBOARD_TITLE_GAP,
      width: 48,
      box: {
        x: 75 - ARTBOARD_TITLE_HIT_PAD,
        y: 65 - ARTBOARD_TITLE_GAP - ARTBOARD_TITLE_FONT_SIZE - ARTBOARD_TITLE_HIT_PAD,
        width: 48 + 2 * ARTBOARD_TITLE_HIT_PAD,
        height: ARTBOARD_TITLE_GAP + ARTBOARD_TITLE_FONT_SIZE + ARTBOARD_TITLE_HIT_PAD,
      },
      state: 'default',
    });
  });

  it('keeps the same size at every zoom and follows pan and zoom', () => {
    const t = makeDoc();
    board(t, 'a', 100, 200, 4000);
    const heights = new Set<number>();
    for (const zoom of [0.025, 0.1, 1, 8, 64]) {
      const panX = 10;
      const panY = 700;
      const [title] = layoutArtboardTitles(t.doc, PAGE, frame(zoom, panX, panY, 1, 1e6, 1e6), font);
      expect(title?.x).toBeCloseTo(Math.round(100 * zoom + panX), 9);
      expect(title?.baseline).toBeCloseTo(Math.round(200 * zoom + panY) - ARTBOARD_TITLE_GAP, 9);
      heights.add(title?.box.height ?? -1);
    }
    expect([...heights]).toEqual([ARTBOARD_TITLE_GAP + ARTBOARD_TITLE_FONT_SIZE + ARTBOARD_TITLE_HIT_PAD]);
  });

  it('truncates to the artboard width on screen', () => {
    const t = makeDoc();
    board(t, 'a', 0, 100, 100, { name: 'A very long artboard name' });
    const [wide] = layoutArtboardTitles(t.doc, PAGE, frame(2), font);
    const [narrow] = layoutArtboardTitles(t.doc, PAGE, frame(0.5), font);
    expect(wide?.width).toBeLessThanOrEqual(200);
    expect(narrow?.width).toBeLessThanOrEqual(50);
    expect(narrow?.text.length).toBeLessThan(wide?.text.length ?? 0);
    expect(narrow?.text.endsWith(ELLIPSIS)).toBe(true);
    expect(narrow?.box.width).toBeLessThanOrEqual(50 + 2 * ARTBOARD_TITLE_HIT_PAD);
  });

  it('hides the title of an artboard narrower than the threshold on screen', () => {
    const t = makeDoc();
    board(t, 'a', 0, 100, 100, { name: 'Ab' });
    const below = (ARTBOARD_TITLE_MIN_WIDTH - 0.1) / 100;
    expect(layoutArtboardTitles(t.doc, PAGE, frame(below), font)).toEqual([]);
    expect(layoutArtboardTitles(t.doc, PAGE, frame(ARTBOARD_TITLE_MIN_WIDTH / 100), font)).toHaveLength(1);
  });

  it('skips hidden artboards and empty names, keeps locked ones, ignores everything but top-level artboards', () => {
    const t = makeDoc();
    board(t, 'shown', 0, 100);
    board(t, 'hidden', 500, 100, 400, { visible: false });
    board(t, 'locked', 0, 500, 400, { locked: true });
    board(t, 'empty', 500, 500, 400, { name: '' });
    board(t, 'blank', 1000, 500, 400, { name: ' \n\t ' });
    t.add('rectangle', 'rect', { name: 'Rectangle', width: 100, height: 100, transform: translateM(1000, 100) });
    t.add('group', 'g', { name: 'Group' }, 'shown');
    const titles = layoutArtboardTitles(t.doc, PAGE, frame(1, 0, 0, 1, 2000, 2000), font);
    expect(titles.map((x) => x.id)).toEqual(['shown', 'locked']);
    expect(layoutArtboardTitles(t.doc, 'no-such-page', frame(), font)).toEqual([]);
  });

  it('culls titles whose strip is off the canvas, keeping one whose strip is partly visible', () => {
    const t = makeDoc();
    board(t, 'right', 1100, 100);
    board(t, 'left', -500, 100, 400);
    board(t, 'below', 0, 830);
    board(t, 'above', 0, -400, 400);
    board(t, 'peek', 500, 5, 400);
    board(t, 'peekLeft', -390, 300, 400);
    const ids = layoutArtboardTitles(t.doc, PAGE, frame(), font).map((x) => x.id);
    expect(ids).toEqual(['peek', 'peekLeft']);
  });

  it('lays out in CSS px whatever the DPR, snapping to device pixels', () => {
    const t = makeDoc();
    board(t, 'a', 100, 100);
    const one = layoutArtboardTitles(t.doc, PAGE, frame(1, 0, 0, 1), font);
    const two = layoutArtboardTitles(t.doc, PAGE, frame(1, 0, 0, 2), font);
    expect(two).toEqual(one);
    const [half1] = layoutArtboardTitles(t.doc, PAGE, frame(1, 0.3, 0.3, 1), font);
    const [half2] = layoutArtboardTitles(t.doc, PAGE, frame(1, 0.3, 0.3, 2), font);
    expect([half1?.x, half1?.baseline]).toEqual([100, 94]);
    expect([half2?.x, half2?.baseline]).toEqual([100.5, 94.5]);
  });

  it('anchors a transformed artboard at its bounding box, text upright', () => {
    const t = makeDoc();
    board(t, 'a', 0, 0, 400, { transform: [0, 1, -1, 0, 400, 100] });
    const [title] = layoutArtboardTitles(t.doc, PAGE, frame(1, 0, 0, 1, 2000, 2000), font);
    // Width 400, height 300 rotated: x spans 100..400, y spans 100..500.
    expect([title?.x, title?.baseline]).toEqual([100, 100 - ARTBOARD_TITLE_GAP]);
  });

  it('carries the hover and selected state', () => {
    const t = makeDoc();
    board(t, 'a', 0, 100);
    board(t, 'b', 500, 100);
    const states = new Map([['b', 'selected' as const]]);
    expect(layoutArtboardTitles(t.doc, PAGE, frame(), font, states).map((x) => x.state)).toEqual([
      'default',
      'selected',
    ]);
  });
});

describe('drawOverlay', () => {
  function scene() {
    const t = makeDoc();
    // Wide enough to keep a title at 2.5% zoom.
    board(t, 'a', 100, 100, 2000, { name: 'First' });
    board(t, 'b', 2200, 100, 2000, { name: 'Second' });
    t.add('rectangle', 'r', { width: 50, height: 50, transform: translateM(10, 10) }, 'a');
    return t;
  }

  it('draws after every document draw, in one balanced block in CSS-px space', () => {
    const t = scene();
    for (const zoom of [0.025, 1, 64]) {
      const f = frame(zoom, 0, 200, 2, 1e6, 1e6);
      const rec = new RecordingBackend();
      drawScene(rec, t.doc, PAGE, f);
      const sceneCalls = rec.calls.length;
      const { titles } = drawOverlay(rec, { doc: t.doc, pageId: PAGE, frame: f, font });
      expect(titles).toHaveLength(2);
      const overlay = rec.calls.slice(sceneCalls);
      expect(overlay[0]).toEqual({ op: 'save' });
      // Only the DPR scale: the text size never depends on zoom.
      expect(overlay[1]).toEqual({ op: 'concat', m: [2, 0, 0, 2, 0, 0] });
      expect(overlay.at(-1)).toEqual({ op: 'restore' });
      expect(overlay.slice(2, -1).every((c) => c.op === 'drawText')).toBe(true);
      expect(rec.balanced).toBe(true);
      expect(rec.texts.map((c) => [c.text, c.x, c.baseline])).toEqual(titles.map((x) => [x.text, x.x, x.baseline]));
    }
  });

  it('draws the default color, and the hover and selected colors when given', () => {
    const t = scene();
    const rec = new RecordingBackend();
    const big = frame(1, 0, 0, 1, 5000, 1000);
    drawOverlay(rec, { doc: t.doc, pageId: PAGE, frame: big, font });
    expect(rec.texts.map((c) => c.color)).toEqual([parseColor(ARTBOARD_TITLE_COLOR), parseColor(ARTBOARD_TITLE_COLOR)]);
    const rec2 = new RecordingBackend();
    drawOverlay(rec2, { doc: t.doc, pageId: PAGE, frame: big, font, selection: ['b'], hoverId: 'a' });
    expect(rec2.texts.map((c) => c.color)).toEqual([
      parseColor(ARTBOARD_TITLE_COLOR_HOVER),
      parseColor(ARTBOARD_TITLE_COLOR_SELECTED),
    ]);
  });

  it('draws nothing without a font or a document, leaving the scene untouched', () => {
    const t = scene();
    const plain = new RecordingBackend();
    drawScene(plain, t.doc, PAGE, frame());
    const rec = new RecordingBackend();
    drawScene(rec, t.doc, PAGE, frame());
    expect(drawOverlay(rec, { doc: t.doc, pageId: PAGE, frame: frame(), font: null }).titles).toEqual([]);
    expect(drawOverlay(rec, { doc: null, pageId: PAGE, frame: frame(), font }).titles).toEqual([]);
    expect(rec.calls).toEqual(plain.calls);
  });
});

describe('hitTestOverlay', () => {
  const t = makeDoc();
  board(t, 'a', 100, 100, 400, { name: 'First' });
  board(t, 'b', 110, 100, 400, { name: 'Overlapping' });
  board(t, 'c', 600, 100, 400, { name: 'Third' });
  const titles = layoutArtboardTitles(t.doc, PAGE, frame(), font);
  const layout = { titles, hover: null, selection: null };

  it('hits inside the padded text box down to the artboard edge, and nothing else', () => {
    expect(hitTestOverlay(layout, { x: 610, y: 90 })).toEqual({ kind: 'artboardTitle', id: 'c' });
    // The left pad and the top pad.
    expect(hitTestOverlay(layout, { x: 598.5, y: 90 })).toEqual({ kind: 'artboardTitle', id: 'c' });
    expect(hitTestOverlay(layout, { x: 610, y: 100 - 6 - 12 - 1.5 })).toEqual({ kind: 'artboardTitle', id: 'c' });
    // Just above the artboard's top edge is still the title; the edge itself is the artboard.
    expect(hitTestOverlay(layout, { x: 610, y: 99.5 })).toEqual({ kind: 'artboardTitle', id: 'c' });
    expect(hitTestOverlay(layout, { x: 610, y: 100 })).toBeNull();
    // Right of the text ('Third' is 30 px wide, plus 2 px pad).
    expect(hitTestOverlay(layout, { x: 633, y: 90 })).toBeNull();
    expect(hitTestOverlay(layout, { x: 610, y: 70 })).toBeNull();
    expect(hitTestOverlay({ titles: [], hover: null, selection: null }, { x: 610, y: 90 })).toBeNull();
  });

  it('gives overlapping titles to the later artboard', () => {
    expect(hitTestOverlay(layout, { x: 112, y: 90 })).toEqual({ kind: 'artboardTitle', id: 'b' });
    expect(hitTestOverlay(layout, { x: 104, y: 90 })).toEqual({ kind: 'artboardTitle', id: 'a' });
  });
});

// ---- Selection chrome (ADR 0008, UI/UX spec 3c) ----

function rect(t: TestDoc, id: string, x: number, y: number, w: number, h: number, props: Record<string, unknown> = {}) {
  t.add('rectangle', id, { width: w, height: h, transform: translateM(x, y), ...props } as never);
}

function select(t: TestDoc, ids: string[], f = frame(), measure?: undefined) {
  return layoutSelection(t.doc, buildParentIndex(t.doc), PAGE, ids, f, measure);
}

function hover(t: TestDoc, id: string | null, sel: string[] = [], f = frame()) {
  return layoutHover(t.doc, buildParentIndex(t.doc), PAGE, id, sel, f);
}

const centers = (l: NonNullable<ReturnType<typeof select>>) =>
  Object.fromEntries(l.handles.map((h) => [h.id, [h.center.x, h.center.y]]));

describe('layoutSelection: one node', () => {
  it('draws the transformed box, snapped so a 1 px line fills whole device pixels (DPR 1, 1.5, 2)', () => {
    const t = makeDoc();
    rect(t, 'r', 10, 20, 40, 30);
    const at = (dpr: number, pan = 0.3) => select(t, ['r'], frame(1, pan, pan, dpr))?.outline.rect;
    // DPR 1: a 1 device px line sits on pixel centers, k + 0.5.
    expect(at(1)).toEqual({ x: 10.5, y: 20.5, width: 40, height: 30 });
    // DPR 2: a 2 device px line is centered on device pixel edges, so on whole CSS px or half ones.
    expect(at(2)).toEqual({ x: 10.5, y: 20.5, width: 40, height: 30 });
    expect(at(2, 0)).toEqual({ x: 10, y: 20, width: 40, height: 30 });
    // DPR 1.5: the line is 2 device px (3 / 1.5 rounds the token to 2), so edges are on the device grid.
    const odd = at(1.5, 0.2) as { x: number; y: number; width: number; height: number };
    for (const v of [odd.x, odd.y, odd.x + odd.width, odd.y + odd.height]) {
      expect(Math.abs(v * 1.5 - Math.round(v * 1.5))).toBeLessThan(1e-9);
    }
  });

  it('keeps the unsnapped quad for hit regions and the node order nw ne se sw', () => {
    const t = makeDoc();
    rect(t, 'r', 10, 20, 40, 30);
    const l = select(t, ['r'], frame(1, 0.3, 0.3)) as NonNullable<ReturnType<typeof select>>;
    expect(l.box).toEqual([
      { x: 10.3, y: 20.3 },
      { x: 50.3, y: 20.3 },
      { x: 50.3, y: 50.3 },
      { x: 10.3, y: 50.3 },
    ]);
    expect(l.axisAligned).toBe(true);
    expect(l.ids).toEqual(['r']);
    expect(l.items).toEqual([]);
    expect(l.locked).toBe(false);
  });

  it('has 8 handles at the corners and edge midpoints, corners first', () => {
    const t = makeDoc();
    rect(t, 'r', 10, 20, 40, 30);
    const l = select(t, ['r']) as NonNullable<ReturnType<typeof select>>;
    expect(l.handles.map((h) => h.id)).toEqual(['nw', 'ne', 'se', 'sw', 'n', 'e', 's', 'w']);
    expect(centers(l)).toEqual({
      nw: [10, 20],
      ne: [50, 20],
      se: [50, 50],
      sw: [10, 50],
      n: [30, 20],
      s: [30, 50],
      e: [50, 35],
      w: [10, 35],
    });
  });

  it('snaps upright handle squares to the device grid at each DPR, and their hit squares stay unsnapped', () => {
    const t = makeDoc();
    rect(t, 'r', 10, 20, 40, 30);
    for (const dpr of [1, 1.5, 2]) {
      const l = select(t, ['r'], frame(1, 0.3, 0.3, dpr)) as NonNullable<ReturnType<typeof select>>;
      for (const h of l.handles) {
        expect(h.rect.width).toBe(8);
        for (const v of [h.rect.x, h.rect.y]) {
          expect(Math.abs(v * dpr - Math.round(v * dpr))).toBeLessThan(1e-9);
        }
        expect(h.hit).toEqual({ x: h.center.x - 6, y: h.center.y - 6, width: 12, height: 12 });
      }
    }
  });

  it('turns the quad and the handle squares with a rotated node', () => {
    const t = makeDoc();
    const a = Math.PI / 6;
    rect(t, 'r', 0, 0, 60, 40, { transform: multiply(translateM(100, 100), rotate(a)) });
    const l = select(t, ['r']) as NonNullable<ReturnType<typeof select>>;
    expect(l.axisAligned).toBe(false);
    expect(l.outline.rect).toBeNull();
    expect(l.outline.points).toHaveLength(8);
    const c = centers(l);
    expect(c.nw).toEqual([100, 100]);
    expect(c.ne?.[0]).toBeCloseTo(100 + 60 * Math.cos(a));
    expect(c.ne?.[1]).toBeCloseTo(100 + 60 * Math.sin(a));
    expect(c.n?.[0]).toBeCloseTo(100 + 30 * Math.cos(a));
    expect(l.handles).toHaveLength(8);
    for (const h of l.handles) {
      expect(h.cos).toBeCloseTo(Math.cos(a));
      expect(h.sin).toBeCloseTo(Math.sin(a));
    }
  });

  it('takes the axis-aligned path for multiples of 90 degrees, with handle names in the local frame', () => {
    const t = makeDoc();
    rect(t, 'r', 0, 0, 40, 20, { transform: [0, 1, -1, 0, 100, 0] });
    const l = select(t, ['r']) as NonNullable<ReturnType<typeof select>>;
    expect(l.axisAligned).toBe(true);
    expect(l.outline.rect).not.toBeNull();
    // Local nw lands at (100, 0), local ne at (100, 40).
    expect(centers(l).nw).toEqual([100, 0]);
    expect(centers(l).ne).toEqual([100, 40]);
    expect(l.handles.every((h) => h.cos === 1 && h.sin === 0)).toBe(true);
  });

  it('keeps local handle names on a flipped node', () => {
    const t = makeDoc();
    rect(t, 'r', 0, 0, 40, 20, { transform: [-1, 0, 0, 1, 100, 0] });
    const l = select(t, ['r']) as NonNullable<ReturnType<typeof select>>;
    expect(centers(l).nw).toEqual([100, 0]);
    expect(centers(l).ne).toEqual([60, 0]);
    expect(l.axisAligned).toBe(true);
  });

  it('follows the viewport, and keeps the chrome constant-size', () => {
    const t = makeDoc();
    rect(t, 'r', 10, 20, 40, 30);
    const l = select(t, ['r'], frame(0.25, 100, 100)) as NonNullable<ReturnType<typeof select>>;
    expect(l.box[0]).toEqual({ x: 102.5, y: 105 });
    // 10 x 7.5 px on screen: the box shrinks, the handles don't.
    expect(l.handles.every((h) => h.rect.width === 8)).toBe(true);
  });

  it('outlines a selected artboard outside its edge', () => {
    const t = makeDoc();
    board(t, 'a', 10, 20, 100);
    expect(select(t, ['a'], frame(1, 0, 0, 1))?.outline.rect).toEqual({ x: 9.5, y: 19.5, width: 101, height: 301 });
    expect(select(t, ['a'], frame(1, 0, 0, 2))?.outline.rect).toEqual({ x: 9.5, y: 19.5, width: 101, height: 301 });
    // Another node is centered on its edge.
    rect(t, 'r', 10, 20, 100, 300);
    expect(select(t, ['r'])?.outline.rect).toEqual({ x: 10.5, y: 20.5, width: 100, height: 300 });
  });

  it('grows a sub-pixel box to one pixel so it never vanishes', () => {
    const t = makeDoc();
    rect(t, 'r', 10, 20, 0.2, 0.2);
    const r = select(t, ['r'])?.outline.rect;
    expect(r?.width).toBeGreaterThanOrEqual(1);
    expect(r?.height).toBeGreaterThanOrEqual(1);
  });
});

describe('layoutSelection: handle visibility', () => {
  const ids = (w: number, h: number) => {
    const t = makeDoc();
    rect(t, 'r', 10, 10, w, h);
    return select(t, ['r'])?.handles.map((x) => x.id);
  };
  const CORNERS = ['nw', 'ne', 'se', 'sw'];

  it('hides n and s below HANDLE_MIN_BOX wide, e and w below it tall, at exactly the threshold shows them', () => {
    expect(HANDLE_MIN_BOX).toBe(24);
    expect(ids(23.99, 100)).toEqual([...CORNERS, 'e', 'w']);
    expect(ids(24, 100)).toEqual([...CORNERS, 'n', 'e', 's', 'w']);
    expect(ids(100, 23.99)).toEqual([...CORNERS, 'n', 's']);
    expect(ids(100, 24)).toEqual([...CORNERS, 'n', 'e', 's', 'w']);
  });

  it('shows corners only for a box with both sides under 24 and at least one at 16', () => {
    expect(ids(20, 20)).toEqual(CORNERS);
    expect(ids(16, 10)).toEqual(CORNERS);
  });

  it('shows no handles when both sides are under 16', () => {
    expect(ids(15.99, 15.99)).toEqual([]);
    expect(ids(10, 10)).toEqual([]);
    expect(ids(16, 15)).toEqual(CORNERS);
  });

  it('judges the on-screen size, so zooming out hides handles', () => {
    const t = makeDoc();
    rect(t, 'r', 0, 0, 100, 100);
    expect(select(t, ['r'], frame(0.1))?.handles).toEqual([]);
    expect(select(t, ['r'], frame(0.2))?.handles.map((h) => h.id)).toEqual(CORNERS);
    expect(select(t, ['r'], frame(1))?.handles).toHaveLength(8);
  });

  it('gives a line corners only', () => {
    const t = makeDoc();
    t.add('line', 'l', { x1: 10, y1: 20, x2: 110, y2: 20 });
    const l = select(t, ['l']) as NonNullable<ReturnType<typeof select>>;
    expect(l.handles.map((h) => h.id)).toEqual(CORNERS);
  });

  it('hides handles for a locked member or ancestor but keeps the outline', () => {
    const t = makeDoc();
    rect(t, 'r', 10, 10, 100, 100, { locked: true });
    rect(t, 'free', 200, 10, 100, 100);
    const l = select(t, ['r']) as NonNullable<ReturnType<typeof select>>;
    expect(l.locked).toBe(true);
    expect(l.handles).toEqual([]);
    expect(l.outline.rect).not.toBeNull();
    const mixed = select(t, ['free', 'r']) as NonNullable<ReturnType<typeof select>>;
    expect(mixed.locked).toBe(true);
    expect(mixed.handles).toEqual([]);
    expect(mixed.items).toHaveLength(2);
    const t2 = makeDoc();
    t2.add('group', 'g', { locked: true });
    t2.add('rectangle', 'c', { width: 50, height: 50 }, 'g');
    expect(select(t2, ['c'])?.handles).toEqual([]);
    expect(select(t, ['free'])?.handles).toHaveLength(8);
  });
});

describe('layoutSelection: degenerate rotated boxes', () => {
  it('keeps a unit orientation for a rotated vertical line, so far points are not handle hits', () => {
    const t = makeDoc();
    t.add('line', 'l', {
      x1: 0,
      y1: 0,
      x2: 0,
      y2: 100,
      transform: multiply(translateM(200, 100), rotate(Math.PI / 6)),
    });
    const sel = select(t, ['l']) as NonNullable<ReturnType<typeof select>>;
    expect(sel.axisAligned).toBe(false);
    expect(sel.handles.map((h) => h.id)).toEqual(['nw', 'ne', 'se', 'sw']);
    for (const h of sel.handles) {
      expect(Math.hypot(h.cos, h.sin)).toBeCloseTo(1);
    }
    const layout = { titles: [], hover: null, selection: sel };
    expect(hitTestOverlay(layout, { x: 900, y: 700 })).toBeNull();
    expect(hitTestOverlay(layout, { x: 0, y: 0 })).toBeNull();
    // The bottom end of the line is at (200 - 50, 100 + 86.6); its handle is still hittable.
    expect(hitTestOverlay(layout, { x: 150, y: 100 + 100 * Math.cos(Math.PI / 6) })).toMatchObject({ kind: 'handle' });
    expect(hitTestOverlay(layout, { x: 200, y: 100 })).toMatchObject({ kind: 'handle' });
  });

  it('stays upright for a point-sized rotated box', () => {
    const t = makeDoc();
    t.add('rectangle', 'r', { width: 0, height: 0, transform: multiply(translateM(50, 50), rotate(0.5)) });
    const sel = select(t, ['r']);
    expect(sel?.handles).toEqual([]);
  });
});

describe('layoutSelection: several nodes', () => {
  it('draws per-item outlines and one axis-aligned union box with upright handles', () => {
    const t = makeDoc();
    rect(t, 'a', 10, 10, 40, 40);
    rect(t, 'b', 100, 60, 40, 40, { transform: multiply(translateM(100, 60), rotate(Math.PI / 4)) });
    const l = select(t, ['a', 'b']) as NonNullable<ReturnType<typeof select>>;
    expect(l.ids).toEqual(['a', 'b']);
    expect(l.items.map((i) => i.id)).toEqual(['a', 'b']);
    expect(l.items[0]?.shape.rect).not.toBeNull();
    expect(l.items[1]?.shape.rect).toBeNull();
    expect(l.axisAligned).toBe(true);
    // b spans x from 100 - 28.28 to 100 + 28.28 and y from 60 to 60 + 56.57.
    const half = 40 * Math.SQRT1_2;
    expect(l.box[0]).toEqual({ x: 10, y: 10 });
    expect(l.box[1]?.x).toBeCloseTo(100 + half);
    expect(l.box[2]?.y).toBeCloseTo(60 + 2 * half);
    expect(l.handles).toHaveLength(8);
    expect(l.handles.every((h) => h.cos === 1 && h.sin === 0)).toBe(true);
  });

  it('skips missing, hidden, hidden-ancestor, off-page and repeated ids, and is null when none remain', () => {
    const t = makeDoc();
    rect(t, 'ok', 10, 10, 40, 40);
    rect(t, 'hid', 10, 10, 40, 40, { visible: false });
    t.add('group', 'g', { visible: false });
    t.add('rectangle', 'deep', { width: 10, height: 10 }, 'g');
    t.doc.nodes.orphan = { ...(t.doc.nodes.ok as object), id: 'orphan' } as never;
    const all = ['nope', 'hid', 'deep', 'orphan', 'ok', 'ok'];
    expect(select(t, all)?.ids).toEqual(['ok']);
    expect(select(t, all)?.items).toEqual([]);
    expect(select(t, ['nope', 'hid', 'deep', 'orphan'])).toBeNull();
    expect(select(t, [])).toBeNull();
    // Another page's node is off the page.
    expect(layoutSelection(t.doc, buildParentIndex(t.doc), 'other-page', ['ok'], frame())).toBeNull();
  });

  it('covers an artboard and its child together, each keeping its outline', () => {
    const t = makeDoc();
    board(t, 'a', 0, 0, 200);
    t.add('rectangle', 'c', { width: 50, height: 50, transform: translateM(20, 20) }, 'a');
    const l = select(t, ['a', 'c']) as NonNullable<ReturnType<typeof select>>;
    expect(l.items).toHaveLength(2);
    expect(l.box[2]).toEqual({ x: 200, y: 300 });
  });
});

describe('layoutHover and titleStatesFor', () => {
  it('outlines the hovered node, never a selected, missing, hidden or null one', () => {
    const t = makeDoc();
    rect(t, 'r', 10, 20, 40, 30);
    rect(t, 'hid', 10, 20, 40, 30, { visible: false });
    expect(hover(t, 'r')?.id).toBe('r');
    expect(hover(t, 'r')?.shape.rect).toEqual({ x: 10.5, y: 20.5, width: 40, height: 30 });
    expect(hover(t, 'r', ['r'])).toBeNull();
    expect(hover(t, 'hid')).toBeNull();
    expect(hover(t, 'nope')).toBeNull();
    expect(hover(t, null)).toBeNull();
  });

  it('outlines a rotated node by its quad, an artboard on request, a locked node too', () => {
    const t = makeDoc();
    rect(t, 'r', 0, 0, 40, 20, { transform: multiply(translateM(50, 50), rotate(0.5)), locked: true });
    board(t, 'a', 300, 100, 100);
    expect(hover(t, 'r')?.shape.rect).toBeNull();
    expect(hover(t, 'r')?.shape.points).toHaveLength(8);
    expect(hover(t, 'a')?.id).toBe('a');
  });

  it('gives selected over hover over default for artboard titles only', () => {
    const t = makeDoc();
    board(t, 'a', 0, 0, 100);
    board(t, 'b', 200, 0, 100);
    board(t, 'c', 400, 0, 100);
    rect(t, 'r', 0, 0, 10, 10);
    const states = titleStatesFor(t.doc, ['b', 'r'], 'a');
    expect(states.get('a')).toBe('hover');
    expect(states.get('b')).toBe('selected');
    expect(states.has('c')).toBe(false);
    expect(states.has('r')).toBe(false);
    expect(titleStatesFor(t.doc, ['a'], 'a').get('a')).toBe('selected');
    expect(titleStatesFor(t.doc, [], null).size).toBe(0);
  });
});

describe('hitTestOverlay: handles', () => {
  function layoutFor(w: number, h: number, props: Record<string, unknown> = {}) {
    const t = makeDoc();
    rect(t, 'r', 100, 100, w, h, props);
    const selection = select(t, ['r']);
    return { titles: [], hover: null, selection };
  }

  it('hits each handle at its center and within 6 px of it, half-open', () => {
    const layout = layoutFor(100, 100);
    for (const h of layout.selection?.handles ?? []) {
      const { x, y } = h.center;
      expect(hitTestOverlay(layout, { x, y })).toEqual({ kind: 'handle', handle: h.id });
      expect(hitTestOverlay(layout, { x: x + 5.9, y: y - 5.9 })).toEqual({ kind: 'handle', handle: h.id });
      expect(hitTestOverlay(layout, { x: x - 6, y })).toEqual({ kind: 'handle', handle: h.id });
    }
    expect(hitTestOverlay(layout, { x: 100 + 6.1, y: 100 + 6.1 })).toBeNull();
    expect(hitTestOverlay(layout, { x: 100 - 6.1, y: 100 })).toBeNull();
    expect(hitTestOverlay(layout, { x: 106, y: 100 })).toBeNull();
  });

  it('does not hit the box interior or edge lines', () => {
    const layout = layoutFor(100, 100);
    expect(hitTestOverlay(layout, { x: 150, y: 150 })).toBeNull();
    expect(hitTestOverlay(layout, { x: 125, y: 100 })).toBeNull();
  });

  it('keeps corner and edge hit squares apart at the smallest box that has edge handles', () => {
    // 24 x 24: n is 12 px from nw, exactly the hit size, so the squares touch but never overlap (half-open).
    const layout = layoutFor(24, 24);
    expect(layout.selection?.handles).toHaveLength(8);
    expect(hitTestOverlay(layout, { x: 105.99, y: 100 })).toEqual({ kind: 'handle', handle: 'nw' });
    expect(hitTestOverlay(layout, { x: 106, y: 100 })).toEqual({ kind: 'handle', handle: 'n' });
    expect(hitTestOverlay(layout, { x: 112, y: 100 })).toEqual({ kind: 'handle', handle: 'n' });
  });

  it('does not hit handles that are hidden by size or by a locked member', () => {
    expect(hitTestOverlay(layoutFor(10, 10), { x: 100, y: 100 })).toBeNull();
    expect(hitTestOverlay(layoutFor(100, 100, { locked: true }), { x: 100, y: 100 })).toBeNull();
    expect(hitTestOverlay(layoutFor(20, 100), { x: 110, y: 100 })).toBeNull();
  });

  it('hits turned handle squares in their own frame', () => {
    const a = Math.PI / 4;
    const layout = layoutFor(100, 100, { transform: multiply(translateM(100, 100), rotate(a)) });
    const nw = layout.selection?.handles[0];
    expect(nw?.id).toBe('nw');
    // 5.5 px along the turned x axis is inside; the same offset on the diagonal of the turned square (7.8 px) is out.
    const along = { x: 100 + 5.5 * Math.cos(a), y: 100 + 5.5 * Math.sin(a) };
    expect(hitTestOverlay(layout, along)).toEqual({ kind: 'handle', handle: 'nw' });
    expect(hitTestOverlay(layout, { x: 100 + 5.5, y: 100 + 5.5 })).toBeNull();
  });

  it('prefers a handle over an overlapping artboard title', () => {
    const t = makeDoc();
    board(t, 'a', 100, 100, 200, { name: 'Overlap' });
    const sel = select(t, ['a']);
    const layout = { titles: layoutArtboardTitles(t.doc, PAGE, frame(), font), hover: null, selection: sel };
    // The nw handle is centered on the artboard's top-left corner, 4 px under the title's hit region.
    expect(hitTestOverlay(layout, { x: 101, y: 98 })).toEqual({ kind: 'handle', handle: 'nw' });
    expect(hitTestOverlay(layout, { x: 140, y: 90 })).toEqual({ kind: 'artboardTitle', id: 'a' });
    expect(hitTestOverlay(layout, { x: 140, y: 150 })).toBeNull();
  });
});

describe('drawOverlay: selection and hover', () => {
  const colors = { sel: parseColor(SELECTION_COLOR), hov: parseColor(HOVER_COLOR) };

  function scene2() {
    const t = makeDoc();
    board(t, 'ab', 20, 40, 300, { name: 'Home' });
    rect(t, 'a', 40, 60, 50, 50);
    rect(t, 'b', 120, 60, 50, 50);
    return t;
  }

  it('draws titles, hover, per-item outlines, the box, then handles, in one balanced block', () => {
    const t = scene2();
    const rec = new RecordingBackend();
    const f = frame(1, 0, 0, 1, 600, 400);
    const layout = drawOverlay(rec, { doc: t.doc, pageId: PAGE, frame: f, font, selection: ['a', 'b'], hoverId: 'ab' });
    expect(layout.titles).toHaveLength(1);
    expect(layout.hover?.id).toBe('ab');
    expect(layout.selection?.items).toHaveLength(2);
    expect(rec.calls.map((c) => c.op)).toEqual([
      'save',
      'concat',
      'drawText',
      ...Array(1 + 2 + 1).fill('drawOverlayRect'),
      ...Array(8).fill('drawOverlayRect'),
      'restore',
    ]);
    expect(rec.balanced).toBe(true);
    expect(rec.calls.some((c) => c.op === 'drawShape')).toBe(false);
    const rects = rec.calls.filter((c) => c.op === 'drawOverlayRect') as Extract<
      (typeof rec.calls)[number],
      { op: 'drawOverlayRect' }
    >[];
    // hover, item a, item b, box: stroke only, in blue; then handles: white fill with a blue stroke.
    expect(rects.slice(0, 4).every((r) => r.fill === null && r.stroke?.width === 1)).toBe(true);
    expect(rects[0]?.stroke?.color).toEqual(colors.hov);
    expect(rects[3]?.stroke?.color).toEqual(colors.sel);
    expect(rects.slice(4).every((r) => r.fill?.toString() === parseColor(HANDLE_FILL).toString())).toBe(true);
    expect(rects.slice(4).every((r) => r.stroke?.color.toString() === parseColor(HANDLE_STROKE).toString())).toBe(true);
    // The selected-state title color is not used for 'Home' (a child is selected, not the artboard).
    expect(rec.texts[0]?.color).toEqual(parseColor(ARTBOARD_TITLE_COLOR_HOVER));
  });

  it('draws selection and hover without a chrome font', () => {
    const t = scene2();
    const rec = new RecordingBackend();
    const layout = drawOverlay(rec, { doc: t.doc, pageId: PAGE, frame: frame(), font: null, selection: ['a'] });
    expect(layout.titles).toEqual([]);
    expect(rec.texts).toEqual([]);
    expect(rec.calls.filter((c) => c.op === 'drawOverlayRect')).toHaveLength(1 + 8);
  });

  it('draws a rotated box and its turned handles as polygons, in CSS px with only the DPR scale', () => {
    const t = makeDoc();
    rect(t, 'r', 0, 0, 80, 60, { transform: multiply(translateM(100, 100), rotate(0.5)) });
    const rec = new RecordingBackend();
    drawOverlay(rec, { doc: t.doc, pageId: PAGE, frame: frame(1, 0, 0, 2, 600, 400), font, selection: ['r'] });
    expect(rec.calls[1]).toEqual({ op: 'concat', m: [2, 0, 0, 2, 0, 0] });
    const polys = rec.calls.filter((c) => c.op === 'drawOverlayPolygon');
    expect(polys).toHaveLength(1 + 8);
    expect(rec.calls.some((c) => c.op === 'drawOverlayRect')).toBe(false);
    // 1 CSS px at DPR 2 is a 2 device px stroke: drawn as 1 CSS px.
    expect((polys[0] as { stroke: { width: number } }).stroke.width).toBe(1);
  });

  it('draws a stroke width of whole device pixels', () => {
    const t = scene2();
    for (const [dpr, width] of [
      [1, 1],
      [1.5, 2 / 1.5],
      [2, 1],
    ] as const) {
      const rec = new RecordingBackend();
      drawOverlay(rec, { doc: t.doc, pageId: PAGE, frame: frame(1, 0, 0, dpr, 600, 400), font, selection: ['a'] });
      const first = rec.calls.find((c) => c.op === 'drawOverlayRect') as { stroke: { width: number } };
      expect(first.stroke.width).toBeCloseTo(width);
    }
  });

  it('keeps the layout but draws nothing for a box far off the canvas', () => {
    const t = scene2();
    const rec = new RecordingBackend();
    const layout = drawOverlay(rec, {
      doc: t.doc,
      pageId: PAGE,
      frame: frame(1, -5000, 0, 1, 600, 400),
      font: null,
      selection: ['a'],
    });
    expect(layout.selection?.ids).toEqual(['a']);
    expect(rec.calls).toEqual([]);
  });

  it('draws partly off-screen chrome where it falls', () => {
    const t = scene2();
    const rec = new RecordingBackend();
    drawOverlay(rec, { doc: t.doc, pageId: PAGE, frame: frame(1, -60, 0, 1, 600, 400), font: null, selection: ['a'] });
    expect(rec.calls.filter((c) => c.op === 'drawOverlayRect')).toHaveLength(9);
  });

  it('draws nothing extra for an empty selection and no hover', () => {
    const t = scene2();
    const a = new RecordingBackend();
    const b = new RecordingBackend();
    drawOverlay(a, { doc: t.doc, pageId: PAGE, frame: frame(1, 0, 0, 1, 600, 400), font });
    drawOverlay(b, {
      doc: t.doc,
      pageId: PAGE,
      frame: frame(1, 0, 0, 1, 600, 400),
      font,
      selection: [],
      hoverId: null,
    });
    expect(b.calls).toEqual(a.calls);
  });

  it('colors a selected artboard title and not its children selection', () => {
    const t = scene2();
    const rec = new RecordingBackend();
    drawOverlay(rec, { doc: t.doc, pageId: PAGE, frame: frame(1, 0, 0, 1, 600, 400), font, selection: ['ab'] });
    expect(rec.texts[0]?.color).toEqual(parseColor(ARTBOARD_TITLE_COLOR_SELECTED));
  });
});
