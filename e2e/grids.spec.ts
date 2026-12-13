import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { samplePng } from './pixels';
import { WEB_PORT } from './ports';

// Layout grids, square grids and ruler guides in the overlay (ADR 0009, slice 3d). Assertions use the layout the
// hooks report plus pixel probes at positions derived from the document. Hook state is read after `whenIdle()` and
// polled, never read straight after a change (the WebKit race from #121).
interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}
interface Grid {
  id: string;
  kind: 'layout' | 'square';
  count: number;
  step: number;
  axisAligned: boolean;
  color: number[];
  rects: Rect[];
}
interface Guide {
  scope: string;
  index: number;
  orientation: 'vertical' | 'horizontal';
  at: number | null;
  rect: Rect | null;
  points: number[];
}
interface Selection {
  outline: Rect | null;
}
type Hooks = {
  loadDocument(json: string): void;
  setViewport(viewport: { zoom: number; panX: number; panY: number }): void;
  whenIdle(): Promise<void>;
  setOverlayState(state: { selection: string[]; hoverId: string | null }): void;
  setViewOptions(options: { showGuides?: boolean; showLayoutGrids?: boolean; showSquareGrids?: boolean }): void;
  overlayGuides(): Guide[];
  overlayGrids(): Grid[];
  overlaySelection(): Selection | null;
  hitTestOverlay(x: number, y: number): string | null;
  backendKind(): string;
};

const URL_SOFTWARE = `http://127.0.0.1:${WEB_PORT}/?bpRenderer=software`;
const TEAL = [0x00, 0xb8, 0xc8];
const BLUE = [0x14, 0x73, 0xe6]; // selection chrome
const WHITE = [255, 255, 255];
const PASTEBOARD = [0xe5, 0xe5, 0xe5];
const GRID_BLUE = [0, 0, 255]; // the square grid's model color, opaque
const COLUMN = [255, 127, 127]; // #ff000080 over white
const TOLERANCE = 3;

const base = JSON.parse(readFileSync(new URL('./fixtures/render-basic.bp', import.meta.url), 'utf8')) as {
  nodes: Record<string, Record<string, unknown>>;
  [k: string]: unknown;
};

// The artboard sits at page (100, 100), 400 x 300, so local (x, y) is screen (100 + x, 100 + y) at zoom 1, pan 0.
//   layout grid: 4 columns, gutter 20, margins 40 / 20: column width 65 -> local x 40..105, 125..190, 210..275, 295..360
//   square grid: 60 px, opaque blue: vertical lines at local x 60..360, horizontal at y 60..240
//   artboard guides: vertical at local x 200 (a gutter), horizontal at local y 250
//   page guides: vertical at page x 600 and horizontal at page y 450, both on the pasteboard
//   `sel`: an unfilled rect at local (180, 230) 100 x 50, crossed by the vertical artboard guide
interface Options {
  layoutVisible?: boolean;
  squareVisible?: boolean;
  squareSize?: number;
  layout?: boolean;
  guides?: boolean;
}
function makeDoc(o: Options = {}): string {
  const { layoutVisible = true, squareVisible = true, squareSize = 60, layout = true, guides = true } = o;
  const grid: Record<string, unknown> = {
    square: { visible: squareVisible, size: squareSize, color: '#0000ffff' },
  };
  if (layout) {
    grid.layout = {
      visible: layoutVisible,
      columns: 4,
      gutter: 20,
      margins: { top: 20, right: 40, bottom: 20, left: 40 },
      color: '#ff000080',
    };
  }
  const nodes = {
    board: {
      ...base.nodes.board,
      children: ['sel'],
      strokes: [],
      width: 400,
      height: 300,
      grid,
      guides: guides
        ? [
            { orientation: 'vertical', position: 200 },
            { orientation: 'horizontal', position: 250 },
          ]
        : [],
    },
    sel: {
      ...base.nodes.solid,
      id: 'sel',
      name: 'sel',
      transform: [1, 0, 0, 1, 180, 230],
      width: 100,
      height: 50,
      fills: [],
    },
  };
  return JSON.stringify({
    ...base,
    nodes,
    pages: [
      {
        id: 'page1',
        name: 'Page 1',
        children: ['board'],
        guides: guides
          ? [
              { orientation: 'vertical', position: 600 },
              { orientation: 'horizontal', position: 450 },
            ]
          : [],
      },
    ],
  });
}

const pageErrors = new WeakMap<Page, string[]>();
const hooks = <R>(page: Page, fn: (h: Hooks) => R | Promise<R>) =>
  page.evaluate(`(${fn.toString()})(window.__bpTest)`) as Promise<R>;

async function open(page: Page, json = makeDoc(), viewport = { zoom: 1, panX: 0, panY: 0 }): Promise<void> {
  const errors: string[] = [];
  pageErrors.set(page, errors);
  page.on('console', (msg) => msg.type() === 'error' && errors.push(msg.text()));
  page.on('pageerror', (err) => errors.push(err.message));
  await page.goto(URL_SOFTWARE);
  await page.waitForFunction(
    () => Boolean((window as unknown as { __bpTest?: Hooks }).__bpTest?.backendKind()),
    undefined,
    { timeout: 30_000 },
  );
  await page.evaluate(
    ({ doc, vp }) => {
      const h = (window as unknown as { __bpTest: Hooks }).__bpTest;
      h.loadDocument(doc);
      h.setViewport(vp);
    },
    { doc: json, vp: viewport },
  );
  await idle(page);
}

const idle = (page: Page) => page.evaluate(() => (window as unknown as { __bpTest: Hooks }).__bpTest.whenIdle());

async function viewOptions(page: Page, options: Parameters<Hooks['setViewOptions']>[0]): Promise<void> {
  await page.evaluate((o) => (window as unknown as { __bpTest: Hooks }).__bpTest.setViewOptions(o), options);
  await idle(page);
}

async function select(page: Page, selection: string[]): Promise<void> {
  await page.evaluate((state) => (window as unknown as { __bpTest: Hooks }).__bpTest.setOverlayState(state), {
    selection,
    hoverId: null,
  });
  await idle(page);
}

const guides = (page: Page) => page.evaluate(() => (window as unknown as { __bpTest: Hooks }).__bpTest.overlayGuides());
const grids = (page: Page) => page.evaluate(() => (window as unknown as { __bpTest: Hooks }).__bpTest.overlayGrids());

async function probe(page: Page, points: { x: number; y: number }[]): Promise<number[][]> {
  return samplePng(page, await page.getByTestId('canvas').screenshot(), points);
}

function near(got: number[] | undefined, want: number[]): boolean {
  return (got ?? []).length === 3 && (got as number[]).every((v, i) => Math.abs(v - (want[i] as number)) <= TOLERANCE);
}

/** Probes one device pixel at CSS px (x, y), floored to the device grid. */
async function color(page: Page, dpr: number, x: number, y: number): Promise<number[]> {
  const [c] = await probe(page, [{ x: Math.floor(x * dpr), y: Math.floor(y * dpr) }]);
  return c as number[];
}

const findGuide = (list: Guide[], scope: string, orientation: string): Guide => {
  const g = list.find((x) => x.scope === scope && x.orientation === orientation);
  if (g === undefined) {
    throw new Error(`no ${scope} ${orientation} guide in ${JSON.stringify(list)}`);
  }
  return g;
};

for (const dpr of [1, 2]) {
  test.describe(`grids and guides at ${dpr}x`, () => {
    test.use({ deviceScaleFactor: dpr });

    test('layout grid, square grid, artboard guides and page guides all render', async ({ page }) => {
      await open(page);
      await expect.poll(async () => (await grids(page)).length).toBe(2);
      const gs = await grids(page);
      // Layout grids first, then square grids.
      expect(gs.map((g) => [g.id, g.kind, g.axisAligned, g.step])).toEqual([
        ['board', 'layout', true, 1],
        ['board', 'square', true, 1],
      ]);
      const [layout, square] = gs as [Grid, Grid];
      expect(layout.count).toBe(4);
      expect(layout.color).toEqual([255, 0, 0, 128]);
      expect(square.color).toEqual([0, 0, 255, 255]);
      // Verticals at 60..360 (6) plus horizontals at 60, 120, 180, 240 (4); the edge at 300 is not drawn.
      expect(square.count).toBe(10);

      // Layout columns: the column fill is the model color over white; the gutter and the left margin stay white.
      // y = 130 (local 30) is clear of every horizontal square line, x = 180 / 210 / 140 clear of the vertical ones.
      expect(near(await color(page, dpr, 180, 130), COLUMN)).toBe(true); // inside column 0 (local 80)
      expect(near(await color(page, dpr, 230, 130), COLUMN)).toBe(true); // inside column 1 (local 130)
      expect(near(await color(page, dpr, 210, 130), WHITE)).toBe(true); // gutter (local 110)
      expect(near(await color(page, dpr, 120, 130), WHITE)).toBe(true); // left margin (local 20)
      expect(near(await color(page, dpr, 180, 110), WHITE)).toBe(true); // top margin (local y 10)
      expect(near(await color(page, dpr, 180, 395), WHITE)).toBe(true); // bottom margin (local y 295)
      // Column rects as reported are whole device pixels.
      for (const r of layout.rects) {
        expect(Number.isInteger(r.x * dpr) && Number.isInteger(r.width * dpr)).toBe(true);
      }

      // A square-grid line in the gutter at local x 120: the model color, one CSS px wide.
      const line = square.rects.find((r) => r.height > r.width && Math.abs(r.x - 220) <= 1);
      expect(line, JSON.stringify(square.rects)).toBeDefined();
      const lr = line as Rect;
      expect(lr.width).toBe(1);
      const lineY = 130 * dpr;
      const [on, before, after] = await probe(page, [
        { x: Math.floor(lr.x * dpr), y: lineY },
        { x: Math.floor(lr.x * dpr) - 1, y: lineY },
        { x: Math.floor((lr.x + lr.width) * dpr), y: lineY },
      ]);
      expect(near(on, GRID_BLUE), `line ${on?.join(',')}`).toBe(true);
      expect(near(before, WHITE), `before ${before?.join(',')}`).toBe(true);
      expect(near(after, WHITE), `after ${after?.join(',')}`).toBe(true);

      // Artboard guides span only the artboard.
      const list = await guides(page);
      expect(list.map((g) => [g.scope, g.index, g.orientation])).toEqual([
        ['board', 0, 'vertical'],
        ['board', 1, 'horizontal'],
        ['page', 0, 'vertical'],
        ['page', 1, 'horizontal'],
      ]);
      const av = findGuide(list, 'board', 'vertical');
      expect(av.at).toBe(300);
      const avr = av.rect as Rect;
      expect(avr.width).toBe(1);
      expect(avr.y).toBeCloseTo(100, 0);
      expect(avr.height).toBeCloseTo(300, 0);
      // Local y 100 is clear of every horizontal square line (60, 120) and the horizontal guide (250).
      const [gOn, gBefore, gAfter, above, below] = await probe(page, [
        { x: Math.floor(avr.x * dpr), y: 200 * dpr },
        { x: Math.floor(avr.x * dpr) - 1, y: 200 * dpr },
        { x: Math.floor((avr.x + avr.width) * dpr), y: 200 * dpr },
        // Above and below the artboard the artboard guide is not drawn.
        { x: Math.floor(avr.x * dpr), y: 50 * dpr },
        { x: Math.floor(avr.x * dpr), y: 430 * dpr },
      ]);
      expect(near(gOn, TEAL), `guide ${gOn?.join(',')}`).toBe(true);
      expect(near(gBefore, WHITE), `before ${gBefore?.join(',')}`).toBe(true);
      expect(near(gAfter, WHITE), `after ${gAfter?.join(',')}`).toBe(true);
      expect(near(above, PASTEBOARD)).toBe(true);
      expect(near(below, PASTEBOARD)).toBe(true);

      const ah = findGuide(list, 'board', 'horizontal');
      expect(ah.at).toBe(350);
      const ahr = ah.rect as Rect;
      expect(ahr.height).toBe(1);
      expect(ahr.x).toBeCloseTo(100, 0);
      expect(ahr.width).toBeCloseTo(400, 0);
      // Horizontal guide at local y 250: probe the gutter at local x 110 (screen 210), clear of columns and the
      // vertical square lines. Left of the artboard it is not drawn.
      const [hOn, hOutside] = await probe(page, [
        { x: 210 * dpr, y: Math.floor(ahr.y * dpr) },
        { x: 50 * dpr, y: Math.floor(ahr.y * dpr) },
      ]);
      expect(near(hOn, TEAL), `h guide ${hOn?.join(',')}`).toBe(true);
      expect(near(hOutside, PASTEBOARD)).toBe(true);

      // Page guides span the whole canvas, over the pasteboard.
      const box = (await page.getByTestId('canvas').boundingBox()) as Rect;
      const pv = findGuide(list, 'page', 'vertical');
      expect(pv.at).toBe(600);
      const pvr = pv.rect as Rect;
      expect(pvr.y).toBeLessThanOrEqual(0);
      expect(pvr.y + pvr.height).toBeGreaterThanOrEqual(Math.floor(box.height));
      const [pOn, pBefore, pAfter] = await probe(page, [
        { x: Math.floor(pvr.x * dpr), y: 50 * dpr },
        { x: Math.floor(pvr.x * dpr) - 1, y: 50 * dpr },
        { x: Math.floor((pvr.x + pvr.width) * dpr), y: 50 * dpr },
      ]);
      expect(near(pOn, TEAL), `page guide ${pOn?.join(',')}`).toBe(true);
      expect(near(pBefore, PASTEBOARD)).toBe(true);
      expect(near(pAfter, PASTEBOARD)).toBe(true);
      const ph = findGuide(list, 'page', 'horizontal');
      expect(ph.at).toBe(450);
      const phr = ph.rect as Rect;
      expect(phr.x).toBeLessThanOrEqual(0);
      expect(phr.x + phr.width).toBeGreaterThanOrEqual(Math.floor(box.width));
      expect(near(await color(page, dpr, 50, phr.y), TEAL)).toBe(true);
      expect(near(await color(page, dpr, 900, phr.y), TEAL)).toBe(true);

      // Guides and grids are never hit.
      expect(await hooks(page, (h) => h.hitTestOverlay(300, 200))).toBeNull();
      expect(await hooks(page, (h) => h.hitTestOverlay(600, 50))).toBeNull();
      expect(pageErrors.get(page)).toEqual([]);
    });

    test('screenshot of grids and guides', async ({ page }) => {
      await open(page);
      await expect.poll(async () => (await grids(page)).length).toBe(2);
      const png = await page.screenshot({ clip: { x: 60, y: 60, width: 600, height: 440 } });
      expect(png.length).toBeGreaterThan(200);
      await test.info().attach(`grids-guides-dpr${dpr}.png`, { body: png, contentType: 'image/png' });
    });

    test('showGuides:false removes artboard and page guides and restores the pixels beneath', async ({ page }) => {
      await open(page);
      await expect.poll(async () => (await guides(page)).length).toBe(4);
      const list = await guides(page);
      const av = findGuide(list, 'board', 'vertical').rect as Rect;
      const pv = findGuide(list, 'page', 'vertical').rect as Rect;
      expect(near(await color(page, dpr, av.x, 200), TEAL)).toBe(true);
      expect(near(await color(page, dpr, pv.x, 50), TEAL)).toBe(true);

      await viewOptions(page, { showGuides: false });
      await expect.poll(async () => (await guides(page)).length).toBe(0);
      expect(near(await color(page, dpr, av.x, 200), WHITE)).toBe(true);
      expect(near(await color(page, dpr, pv.x, 50), PASTEBOARD)).toBe(true);
      // Grids are untouched.
      expect((await grids(page)).length).toBe(2);

      await viewOptions(page, { showGuides: true });
      await expect.poll(async () => (await guides(page)).length).toBe(4);
      expect(near(await color(page, dpr, av.x, 200), TEAL)).toBe(true);
      expect(pageErrors.get(page)).toEqual([]);
    });

    test('showLayoutGrids:false removes only the layout grid', async ({ page }) => {
      await open(page);
      await expect.poll(async () => (await grids(page)).length).toBe(2);
      expect(near(await color(page, dpr, 180, 130), COLUMN)).toBe(true);

      await viewOptions(page, { showLayoutGrids: false });
      await expect.poll(async () => (await grids(page)).map((g) => g.kind)).toEqual(['square']);
      expect(near(await color(page, dpr, 180, 130), WHITE)).toBe(true);
      // The square grid line and the guides are still there.
      const sq = (await grids(page))[0]?.rects.find((r) => r.height > r.width && Math.abs(r.x - 220) <= 1) as Rect;
      expect(near(await color(page, dpr, sq.x, 130), GRID_BLUE)).toBe(true);
      expect((await guides(page)).length).toBe(4);

      await viewOptions(page, { showLayoutGrids: true });
      await expect.poll(async () => (await grids(page)).map((g) => g.kind)).toEqual(['layout', 'square']);
      expect(near(await color(page, dpr, 180, 130), COLUMN)).toBe(true);
    });

    test('showSquareGrids:false removes only the square grid', async ({ page }) => {
      await open(page);
      await expect.poll(async () => (await grids(page)).length).toBe(2);
      const sq = (await grids(page))[1]?.rects.find((r) => r.height > r.width && Math.abs(r.x - 220) <= 1) as Rect;
      expect(near(await color(page, dpr, sq.x, 130), GRID_BLUE)).toBe(true);

      await viewOptions(page, { showSquareGrids: false });
      await expect.poll(async () => (await grids(page)).map((g) => g.kind)).toEqual(['layout']);
      expect(near(await color(page, dpr, sq.x, 130), WHITE)).toBe(true);
      expect(near(await color(page, dpr, 180, 130), COLUMN)).toBe(true);
      expect((await guides(page)).length).toBe(4);

      await viewOptions(page, { showSquareGrids: true });
      await expect.poll(async () => (await grids(page)).map((g) => g.kind)).toEqual(['layout', 'square']);
      expect(near(await color(page, dpr, sq.x, 130), GRID_BLUE)).toBe(true);
    });

    test('a grid with visible:false in the model draws nothing', async ({ page }) => {
      await open(page, makeDoc({ layoutVisible: false, squareVisible: false }));
      // Guides still draw, so wait for them: the frame has happened and the grids are absent for real.
      await expect.poll(async () => (await guides(page)).length).toBe(4);
      expect(await grids(page)).toEqual([]);
      expect(near(await color(page, dpr, 180, 130), WHITE)).toBe(true);
      expect(near(await color(page, dpr, 220, 130), WHITE)).toBe(true);

      // Only the layout grid hidden: the square grid still draws.
      await open(page, makeDoc({ layoutVisible: false }));
      await expect.poll(async () => (await grids(page)).map((g) => g.kind)).toEqual(['square']);
      expect(near(await color(page, dpr, 180, 130), WHITE)).toBe(true);
    });

    test('guides sit under the selection chrome: the selection edge wins where they cross', async ({ page }) => {
      await open(page);
      await expect.poll(async () => (await guides(page)).length).toBe(4);
      const av = findGuide(await guides(page), 'board', 'vertical').rect as Rect;
      // `sel` is 280..380 x 330..380 on screen; the vertical guide (x 300) crosses its top edge.
      // Unselected: the guide is teal across that point.
      const topY = 330;
      expect(near(await color(page, dpr, av.x, topY), TEAL)).toBe(true);

      await select(page, ['sel']);
      await expect.poll(async () => (await hooks(page, (h) => h.overlaySelection()))?.outline ?? null).not.toBeNull();
      const o = (await hooks(page, (h) => h.overlaySelection()))?.outline as Rect;
      const [edge, guideAbove, guideInside] = await probe(page, [
        { x: Math.floor(av.x * dpr), y: Math.floor(o.y * dpr) },
        // The guide still shows above the box and inside it.
        { x: Math.floor(av.x * dpr), y: Math.floor((o.y - 20) * dpr) },
        { x: Math.floor(av.x * dpr), y: Math.floor((o.y + 20) * dpr) },
      ]);
      expect(near(edge, BLUE), `edge ${edge?.join(',')}`).toBe(true);
      expect(near(guideAbove, TEAL), `above ${guideAbove?.join(',')}`).toBe(true);
      expect(near(guideInside, TEAL), `inside ${guideInside?.join(',')}`).toBe(true);

      // The horizontal guide (screen y 350) crosses the box's right edge: the edge pixel is selection blue there too.
      const ah = findGuide(await guides(page), 'board', 'horizontal').rect as Rect;
      const rightX = o.x + o.width;
      const [cross] = await probe(page, [{ x: Math.floor(rightX * dpr), y: Math.floor(ah.y * dpr) }]);
      expect(near(cross, BLUE), `right edge crossing ${cross?.join(',')}`).toBe(true);
      expect(pageErrors.get(page)).toEqual([]);
    });

    test('zooming out thins the square grid, which stays anchored at the origin', async ({ page }) => {
      await open(page, makeDoc({ layout: false, guides: false, squareSize: 10 }));
      await expect.poll(async () => (await grids(page))[0]?.step).toBe(1);
      const full = (await grids(page))[0] as Grid;
      expect(full.kind).toBe('square');
      // Verticals at local 10..390 (39) plus horizontals at 10..290 (29).
      expect(full.count).toBe(68);

      let previous = full;
      for (const [zoom, step] of [
        [0.5, 2],
        [0.25, 4],
      ] as const) {
        await page.evaluate((vp) => (window as unknown as { __bpTest: Hooks }).__bpTest.setViewport(vp), {
          zoom,
          panX: 0,
          panY: 0,
        });
        await idle(page);
        await expect.poll(async () => (await grids(page))[0]?.step).toBe(step);
        const g = (await grids(page))[0] as Grid;
        expect(g.step).toBeGreaterThan(previous.step);
        expect(g.count).toBeLessThan(previous.count);
        previous = g;
      }

      // At zoom 0.5 (step 2) the artboard origin is at screen 50: the line at local 10 (screen 55) is gone, and the
      // line at local 20 (screen 60) is drawn.
      await page.evaluate((vp) => (window as unknown as { __bpTest: Hooks }).__bpTest.setViewport(vp), {
        zoom: 0.5,
        panX: 0,
        panY: 0,
      });
      await idle(page);
      await expect.poll(async () => (await grids(page))[0]?.step).toBe(2);
      const g = (await grids(page))[0] as Grid;
      const vertical = g.rects.filter((r) => r.height > r.width);
      expect(vertical.length).toBeGreaterThan(0);
      const first = vertical.reduce((a, b) => (b.x < a.x ? b : a));
      expect(first.x).toBeGreaterThanOrEqual(59);
      expect(first.x).toBeLessThanOrEqual(61);
      const y = 125 * dpr;
      const pts = [];
      for (let dx = Math.floor(54 * dpr); dx <= Math.floor(56 * dpr) + dpr - 1; dx++) {
        pts.push({ x: dx, y });
      }
      for (const c of await probe(page, pts)) {
        expect(near(c, WHITE) || near(c, PASTEBOARD), `skipped line leaked ${c.join(',')}`).toBe(true);
      }
      const [drawn] = await probe(page, [{ x: Math.floor(first.x * dpr), y }]);
      expect(drawn, 'the thinned grid keeps its first line').toBeDefined();
      expect((drawn as number[])[2]).toBeGreaterThan((drawn as number[])[0] as number);

      // Zoomed far out the grid is hidden altogether.
      await page.evaluate((vp) => (window as unknown as { __bpTest: Hooks }).__bpTest.setViewport(vp), {
        zoom: 0.01,
        panX: 0,
        panY: 0,
      });
      await idle(page);
      await expect.poll(async () => (await grids(page)).length).toBe(0);
      expect(pageErrors.get(page)).toEqual([]);
    });
  });
}
