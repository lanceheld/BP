import fc from 'fast-check';
import { afterEach, describe, expect, it } from 'vitest';
import { makeDoc, PAGE, RecordingBackend, translateM, type TestDoc } from '../test-helpers';
import type { FrameInfo } from './backend';
import { drawScene } from './draw-scene';
import {
  drawOverlay,
  hitTestOverlay,
  layoutArtboardTitles,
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
