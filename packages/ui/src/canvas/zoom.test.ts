import { createDocument, createNode, type BpDocument, type Node } from '@bp/model';
import { documentToScreen, FIT_PADDING_PX, MAX_ZOOM, MIN_ZOOM } from '@bp/render';
import { describe, expect, it } from 'vitest';
import type { ViewState } from './viewStore';
import {
  canZoomIn,
  canZoomOut,
  formatZoom,
  hasVisibleContent,
  parseZoom,
  zoomFit,
  zoomSelection,
  zoomStep,
  zoomTo,
} from './zoom';

const SIZE = { width: 1000, height: 600 };
const at = (zoom: number, panX = 0, panY = 0, size: ViewState['size'] = SIZE): ViewState => ({
  viewport: { zoom, panX, panY },
  size,
});

/** A document whose first page holds `nodes` as roots. */
function docWith(...nodes: Node[]): BpDocument {
  const doc = createDocument();
  const page = doc.pages[0]!;
  return {
    ...doc,
    pages: [{ ...page, children: nodes.map((n) => n.id) }, ...doc.pages.slice(1)],
    nodes: { ...doc.nodes, ...Object.fromEntries(nodes.map((n) => [n.id, n])) },
  };
}

const board = (id: string, x: number, y: number, width: number, height: number, visible = true) =>
  createNode('artboard', { id, width, height, visible, transform: [1, 0, 0, 1, x, y] });

describe('zoomStep and zoomTo', () => {
  it('step through the ladder about the canvas center', () => {
    const view = at(1, 100, 50);
    const zoomed = zoomStep(view, 1);
    expect(zoomed.zoom).toBe(1.5);
    // The document point at the center (400, 250) stays at the center (500, 300).
    expect(documentToScreen(zoomed, { x: 400, y: 250 })).toEqual({ x: 500, y: 300 });
    expect(zoomStep(view, -1).zoom).toBeCloseTo(2 / 3, 12);
  });

  it('set 100% and 200% about the canvas center', () => {
    const view = at(0.5, 0, 0);
    const v = zoomTo(view, 2);
    expect(v.zoom).toBe(2);
    expect(documentToScreen(v, { x: 1000, y: 600 })).toEqual({ x: 500, y: 300 });
    expect(zoomTo(at(3, 7, 9), 1).zoom).toBe(1);
  });

  it('anchor at the canvas’s top-left corner before the canvas has a size', () => {
    expect(zoomStep(at(1, 0, 0, null), 1)).toEqual({ zoom: 1.5, panX: 0, panY: 0 });
  });

  it('can zoom in below the highest zoom and out above the lowest', () => {
    expect([canZoomIn(at(1)), canZoomOut(at(1))]).toEqual([true, true]);
    expect([canZoomIn(at(MAX_ZOOM)), canZoomOut(at(MAX_ZOOM))]).toEqual([false, true]);
    expect([canZoomIn(at(MIN_ZOOM)), canZoomOut(at(MIN_ZOOM))]).toEqual([true, false]);
  });
});

describe('zoomFit', () => {
  it('fits every visible top-level object of the first page', () => {
    const doc = docWith(board('a', 0, 0, 375, 812), board('b', 500, 100, 375, 400));
    const v = zoomFit(at(1), doc)!;
    expect(v.zoom).toBeCloseTo((600 - 2 * FIT_PADDING_PX) / 812, 12);
    const tl = documentToScreen(v, { x: 0, y: 0 });
    const br = documentToScreen(v, { x: 875, y: 812 });
    expect((tl.x + br.x) / 2).toBeCloseTo(500, 9);
    expect(tl.y).toBeCloseTo(FIT_PADDING_PX, 9);
    expect(br.y).toBeCloseTo(600 - FIT_PADDING_PX, 9);
  });

  it('fits loose top-level objects too, not only artboards', () => {
    const loose = createNode('rectangle', { id: 'r', strokes: [], transform: [1, 0, 0, 1, 900, 0] });
    const doc = docWith(board('a', 0, 0, 100, 100), loose);
    const v = zoomFit(at(1), doc)!;
    expect(v.zoom).toBeCloseTo((1000 - 2 * FIT_PADDING_PX) / 1000, 12);
    expect(documentToScreen(v, { x: 500, y: 50 }).x).toBeCloseTo(500, 9);
  });

  it('leaves out hidden objects', () => {
    const doc = docWith(board('a', 0, 0, 100, 100), board('b', 5000, 5000, 100, 100, false));
    const v = zoomFit(at(1), doc)!;
    expect(documentToScreen(v, { x: 50, y: 50 })).toEqual({ x: 500, y: 300 });
  });

  it('does nothing with nothing visible or no canvas size', () => {
    expect(zoomFit(at(1), createDocument())).toBeNull();
    expect(zoomFit(at(1), docWith(board('a', 0, 0, 10, 10, false)))).toBeNull();
    expect(zoomFit(at(1, 0, 0, null), docWith(board('a', 0, 0, 10, 10)))).toBeNull();
  });

  it('counts visible content for enabling', () => {
    expect(hasVisibleContent(createDocument())).toBe(false);
    expect(hasVisibleContent(docWith(board('a', 0, 0, 10, 10, false)))).toBe(false);
    expect(hasVisibleContent(docWith(board('a', 0, 0, 10, 10)))).toBe(true);
  });
});

describe('zoomSelection', () => {
  it('fits the selected objects, also hidden ones', () => {
    const doc = docWith(board('a', 0, 0, 100, 100), board('b', 300, 0, 100, 50, false), board('c', 0, 900, 10, 10));
    const v = zoomSelection(at(1), doc, ['a', 'b'])!;
    expect(v.zoom).toBeCloseTo((1000 - 2 * FIT_PADDING_PX) / 400, 12);
    expect(documentToScreen(v, { x: 200, y: 50 })).toEqual({ x: 500, y: 300 });
  });

  it('does nothing with no selection, unknown ids or no canvas size', () => {
    const doc = docWith(board('a', 0, 0, 100, 100));
    expect(zoomSelection(at(1), doc, [])).toBeNull();
    expect(zoomSelection(at(1), doc, ['missing'])).toBeNull();
    expect(zoomSelection(at(1, 0, 0, null), doc, ['a'])).toBeNull();
  });
});

describe('formatZoom', () => {
  it.each([
    [1, '100%'],
    [1.5, '150%'],
    [2 / 3, '67%'],
    [1 / 3, '33%'],
    [0.1, '10%'],
    [1 / 12, '8.3%'],
    [0.0625, '6.3%'],
    [0.05, '5%'],
    [0.025, '2.5%'],
    [64, '6400%'],
  ])('%s shows as %s', (zoom, text) => {
    expect(formatZoom(zoom)).toBe(text);
  });
});

describe('parseZoom (canvas-navigation.md section 6b)', () => {
  it.each([
    ['150', 1.5],
    ['150%', 1.5],
    ['150 %', 1.5],
    ['  150 %  ', 1.5],
    ['33.5', 0.335],
    ['33,5', 0.335],
    ['33,25%', 0.3325],
    ['.5', 0.005],
    [',5', 0.005],
    ['33.', 0.33],
    ['007', 0.07],
    ['1600', 16],
  ])('accepts %j', (text, zoom) => {
    expect(parseZoom(text)).toBeCloseTo(zoom, 12);
  });

  it.each([
    '',
    '   ',
    '%',
    'abc',
    '-5',
    '+5',
    '0',
    '0%',
    '0.0',
    '0,00',
    '1e3',
    '%50',
    '50%%',
    '1,600',
    '33,',
    '.',
    '1.2.3',
    '1 000',
    '1.600,5',
    'Infinity',
    '0x10',
  ])('rejects %j', (text) => {
    expect(parseZoom(text)).toBeNull();
  });

  it('leaves clamping to applying: 1 gives 2.5% and 9999 gives 6400%', () => {
    expect(zoomTo(at(1), parseZoom('1')!).zoom).toBe(MIN_ZOOM);
    expect(zoomTo(at(1), parseZoom('9999')!).zoom).toBe(MAX_ZOOM);
  });
});
