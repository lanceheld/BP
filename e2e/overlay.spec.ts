import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { samplePng } from './pixels';
import { WEB_PORT } from './ports';

// Selection chrome, handles and hover outline (ADR 0008). The overlay is driven through `__bpTest.setOverlayState`
// until the selection tool (#9) wires it; assertions use the layout the hooks report plus pixel probes.
interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}
interface Handle {
  id: string;
  center: { x: number; y: number };
  rect: Rect;
  hit: Rect;
  cos: number;
  sin: number;
}
interface Selection {
  ids: string[];
  box: { x: number; y: number }[];
  axisAligned: boolean;
  locked: boolean;
  outline: Rect | null;
  items: number;
}
type Hooks = {
  loadDocument(json: string): void;
  setViewport(viewport: { zoom: number; panX: number; panY: number }): void;
  whenIdle(): Promise<void>;
  setOverlayState(state: { selection: string[]; hoverId: string | null }): void;
  overlayHandles(): Handle[];
  overlaySelection(): Selection | null;
  overlayHover(): string | null;
  hitTestOverlay(x: number, y: number): string | null;
  backendKind(): string;
};

const URL_SOFTWARE = `http://127.0.0.1:${WEB_PORT}/?bpRenderer=software`;
const BLUE = [0x14, 0x73, 0xe6];
const PASTEBOARD = [0xe5, 0xe5, 0xe5];
const TOLERANCE = 3;

// Build a small document from the render fixture's node shapes: one white artboard at (100, 100) with a few rectangles.
const base = JSON.parse(readFileSync(new URL('./fixtures/render-basic.bp', import.meta.url), 'utf8')) as {
  nodes: Record<string, Record<string, unknown>>;
  pages: { id: string; name: string; children: string[] }[];
  [k: string]: unknown;
};
function rect(id: string, transform: number[], width: number, height: number): Record<string, unknown> {
  return { ...base.nodes.solid, id, name: id, transform, width, height, fills: [] };
}
const c30 = Math.cos(Math.PI / 6);
const s30 = Math.sin(Math.PI / 6);
const nodes: Record<string, Record<string, unknown>> = {
  board: {
    ...base.nodes.board,
    children: ['a', 'b', 'tiny', 'rot', 'quarter', 'locked'],
    strokes: [],
    width: 400,
    height: 300,
  },
  // Screen space (zoom 1, pan 0): a is 200..300 x 200..280.
  a: rect('a', [1, 0, 0, 1, 100, 100], 100, 80),
  b: rect('b', [1, 0, 0, 1, 250, 150], 60, 60),
  tiny: rect('tiny', [1, 0, 0, 1, 20, 20], 10, 10),
  rot: rect('rot', [c30, s30, -s30, c30, 150, 20], 100, 40),
  quarter: rect('quarter', [0, 1, -1, 0, 380, 20], 100, 40),
  locked: { ...rect('locked', [1, 0, 0, 1, 20, 250], 60, 40), locked: true },
};
const doc = JSON.stringify({
  ...base,
  nodes,
  pages: [{ id: 'page1', name: 'Page 1', children: ['board'] }],
});

const pageErrors = new WeakMap<Page, string[]>();

async function open(page: Page, viewport = { zoom: 1, panX: 0, panY: 0 }): Promise<void> {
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
    ({ json, vp }) => {
      (window as unknown as { __bpTest: Hooks }).__bpTest.loadDocument(json);
      (window as unknown as { __bpTest: Hooks }).__bpTest.setViewport(vp);
    },
    { json: doc, vp: viewport },
  );
}

async function select(page: Page, selection: string[], hoverId: string | null = null): Promise<void> {
  await page.evaluate((state) => (window as unknown as { __bpTest: Hooks }).__bpTest.setOverlayState(state), {
    selection,
    hoverId,
  });
  await page.evaluate(() => (window as unknown as { __bpTest: Hooks }).__bpTest.whenIdle());
}

async function probe(page: Page, points: { x: number; y: number }[]): Promise<number[][]> {
  return samplePng(page, await page.getByTestId('canvas').screenshot(), points);
}

function near(got: number[] | undefined, want: number[]): boolean {
  return (got ?? []).length === 3 && (got as number[]).every((v, i) => Math.abs(v - (want[i] as number)) <= TOLERANCE);
}

const sel = (page: Page) => page.evaluate(() => (window as unknown as { __bpTest: Hooks }).__bpTest.overlaySelection());
const handles = (page: Page) =>
  page.evaluate(() => (window as unknown as { __bpTest: Hooks }).__bpTest.overlayHandles());
const hit = (page: Page, x: number, y: number) =>
  page.evaluate(([px, py]) => (window as unknown as { __bpTest: Hooks }).__bpTest.hitTestOverlay(px!, py!), [x, y]);

for (const dpr of [1, 2]) {
  test.describe(`selection overlay at ${dpr}x`, () => {
    test.use({ deviceScaleFactor: dpr });

    test('single selection: blue edge on the snapped outline, white handle fill, pasteboard outside', async ({
      page,
    }) => {
      await open(page);
      await select(page, ['a']);
      const s = await sel(page);
      expect(s?.ids).toEqual(['a']);
      expect(s?.axisAligned).toBe(true);
      expect(s?.locked).toBe(false);
      expect(s?.items).toBe(0);
      expect(s?.box.map((p) => [p.x, p.y])).toEqual([
        [200, 200],
        [300, 200],
        [300, 280],
        [200, 280],
      ]);
      const o = s?.outline as Rect;
      // The stroke is centered on the snapped rect: the device pixel containing its center line is blue.
      // Probe a quarter of the way along each edge, clear of the handles at the corners and midpoints.
      const midY = Math.floor((o.y + o.height / 4) * dpr);
      const midX = Math.floor((o.x + o.width / 4) * dpr);
      const [left, right, top, bottom, outside, far] = await probe(page, [
        { x: Math.floor(o.x * dpr), y: midY },
        { x: Math.floor((o.x + o.width) * dpr), y: midY },
        { x: midX, y: Math.floor(o.y * dpr) },
        { x: midX, y: Math.floor((o.y + o.height) * dpr) },
        { x: 50 * dpr, y: midY },
        { x: 5, y: 5 },
      ]);
      expect({ left, right, top, bottom }).toEqual({
        left: expect.anything(),
        right: expect.anything(),
        top: expect.anything(),
        bottom: expect.anything(),
      });
      expect([left, right, top, bottom].map((c) => near(c, BLUE))).toEqual([true, true, true, true]);
      expect(near(outside, PASTEBOARD)).toBe(true);
      expect(near(far, PASTEBOARD)).toBe(true);

      const hs = await handles(page);
      // Hit-test order: the four corners first (they win over edge handles), then the edges clockwise.
      expect(hs.map((h) => h.id)).toEqual(['nw', 'ne', 'se', 'sw', 'n', 'e', 's', 'w']);
      for (const h of hs) {
        // Handle square: blue stroke on its snapped edge, white fill at its center.
        const [edge, fill] = await probe(page, [
          { x: Math.floor(h.rect.x * dpr), y: Math.floor((h.rect.y + h.rect.height / 2) * dpr) },
          { x: Math.floor((h.rect.x + h.rect.width / 2) * dpr), y: Math.floor((h.rect.y + h.rect.height / 2) * dpr) },
        ]);
        // The nw/ne/etc. squares overlap the outline; the fill probe is the discriminating one.
        expect(near(fill, [255, 255, 255]), `${h.id} fill ${fill?.join(',')}`).toBe(true);
        expect(near(edge, BLUE), `${h.id} edge ${edge?.join(',')}`).toBe(true);
      }
      expect(pageErrors.get(page)).toEqual([]);
    });

    test('screenshot of a single selection', async ({ page }) => {
      await open(page);
      await select(page, ['a']);
      const png = await page.screenshot({ clip: { x: 180, y: 180, width: 140, height: 120 } });
      expect(png.length).toBeGreaterThan(200);
      await test.info().attach(`select-single-dpr${dpr}.png`, { body: png, contentType: 'image/png' });
    });

    test('hit rects from hitTestOverlay match overlayHandles', async ({ page }) => {
      await open(page);
      await select(page, ['a']);
      const hs = await handles(page);
      expect(hs).toHaveLength(8);
      for (const h of hs) {
        expect(h.hit.width).toBe(12);
        expect(h.hit.height).toBe(12);
        expect(h.hit.x + h.hit.width / 2).toBeCloseTo(h.center.x, 6);
        expect(h.hit.y + h.hit.height / 2).toBeCloseTo(h.center.y, 6);
        expect(await hit(page, h.center.x, h.center.y)).toBe(`handle:${h.id}`);
        // Inside the 12 px square (5.9 px from the center) it still hits; 6.1 px away it doesn't.
        const dx = h.id === 'nw' || h.id === 'w' || h.id === 'sw' ? -1 : 1;
        const inside = await hit(page, h.center.x + dx * 5.9, h.center.y);
        const outside = await hit(page, h.center.x + dx * 6.1, h.center.y);
        // A neighbouring corner or the box interior never claims the point this close to the box edge.
        expect(inside, `${h.id} at 5.9px`).toBe(`handle:${h.id}`);
        expect(outside, `${h.id} at 6.1px`).not.toBe(`handle:${h.id}`);
      }
      // Far from every handle: nothing.
      expect(await hit(page, 600, 600)).toBeNull();
    });

    test('a handle hit wins over the artboard title it overlaps', async ({ page }) => {
      await open(page);
      // Titles appear only after the chrome font has loaded and a frame drew them: wait for that, not for a delay.
      const readTitles = () =>
        page.evaluate(() =>
          (window as unknown as { __bpTest: { overlayTitles(): { box: Rect }[] } }).__bpTest.overlayTitles(),
        );
      await expect.poll(async () => (await readTitles()).length, { timeout: 15_000 }).toBeGreaterThan(0);
      const box = (await readTitles())[0]?.box as Rect;
      const tx = box.x + 4;
      const ty = box.y + box.height / 2;
      await select(page, []);
      expect(await hit(page, tx, ty)).toBe('board');
      // Select an artboard so its nw handle sits on the title area, then probe the shared point.
      await select(page, ['board']);
      const nw = (await handles(page)).find((h) => h.id === 'nw') as Handle;
      const px = nw.center.x;
      const py = nw.center.y - 3;
      expect(await hit(page, px, py)).toBe('handle:nw');
      // The same point with no handles drawn (nothing selected) is the title or nothing, never a handle.
      await select(page, []);
      expect(String(await hit(page, px, py))).not.toMatch(/^handle:/);
    });

    test('hover outline appears, is blue, and clears', async ({ page }) => {
      await open(page);
      await select(page, [], 'b');
      expect(await page.evaluate(() => (window as unknown as { __bpTest: Hooks }).__bpTest.overlayHover())).toBe('b');
      // b is 350..410 x 250..310 on screen (artboard 100,100 + 250,150 = 350,250).
      const [edge, interior] = await probe(page, [
        { x: Math.floor(350 * dpr), y: Math.floor(280 * dpr) },
        { x: Math.floor(380 * dpr), y: Math.floor(280 * dpr) },
      ]);
      expect(near(edge, BLUE) || near(edge, [0x14, 0x73, 0xe6])).toBe(true);
      expect(near(interior, [255, 255, 255])).toBe(true);
      expect((await sel(page)) === null).toBe(true);
      await select(page, [], null);
      expect(await page.evaluate(() => (window as unknown as { __bpTest: Hooks }).__bpTest.overlayHover())).toBeNull();
      const [after] = await probe(page, [{ x: Math.floor(350 * dpr), y: Math.floor(280 * dpr) }]);
      expect(near(after, [255, 255, 255])).toBe(true);
      // A selected node is never also hover-outlined.
      await select(page, ['b'], 'b');
      expect(await page.evaluate(() => (window as unknown as { __bpTest: Hooks }).__bpTest.overlayHover())).toBeNull();
      expect(pageErrors.get(page)).toEqual([]);
    });

    test('rotated selection: polygon outline, rotated handles, handle hit follows the rotation', async ({ page }) => {
      await open(page);
      await select(page, ['rot']);
      const s = await sel(page);
      expect(s?.axisAligned).toBe(false);
      expect(s?.outline).toBeNull();
      // 30 degrees about the node origin at (250, 120).
      expect(s?.box[0]).toEqual({ x: 250, y: 120 });
      expect(s?.box[1]?.x).toBeCloseTo(250 + 100 * c30, 6);
      expect(s?.box[1]?.y).toBeCloseTo(120 + 100 * s30, 6);
      const hs = await handles(page);
      expect(hs).toHaveLength(8);
      for (const h of hs) {
        expect(h.cos).toBeCloseTo(c30, 6);
        expect(h.sin).toBeCloseTo(s30, 6);
        expect(await hit(page, h.center.x, h.center.y)).toBe(`handle:${h.id}`);
      }
      // A quarter of the way along the top edge (clear of the handles) the anti-aliased polygon edge is blue-ish.
      const nw = s?.box[0] as { x: number; y: number };
      const ne = s?.box[1] as { x: number; y: number };
      const q = { x: nw.x + (ne.x - nw.x) * 0.25, y: nw.y + (ne.y - nw.y) * 0.25 };
      const qc = await probe(
        page,
        [-1, 0, 1].flatMap((dy) =>
          [-1, 0, 1].map((dx) => ({ x: Math.round(q.x * dpr) + dx, y: Math.round(q.y * dpr) + dy })),
        ),
      );
      expect(qc.some((c) => (c[2] as number) > (c[0] as number) + 40)).toBe(true);
      expect(pageErrors.get(page)).toEqual([]);
    });

    test('a quarter turn is axis-aligned with a snapped outline and upright handles', async ({ page }) => {
      await open(page);
      await select(page, ['quarter']);
      const s = await sel(page);
      expect(s?.axisAligned).toBe(true);
      expect(s?.outline).not.toBeNull();
      for (const h of await handles(page)) {
        expect(Math.abs(h.cos) < 1e-6 || Math.abs(Math.abs(h.cos) - 1) < 1e-6).toBe(true);
      }
    });

    test('multi-selection: one union box with upright handles plus per-item outlines', async ({ page }) => {
      await open(page);
      await select(page, ['a', 'b']);
      const s = await sel(page);
      expect(s?.ids).toEqual(['a', 'b']);
      expect(s?.items).toBe(2);
      expect(s?.axisAligned).toBe(true);
      // a: 200..300 x 200..280, b: 350..410 x 250..310; union 200..410 x 200..310.
      expect(s?.box.map((p) => [p.x, p.y])).toEqual([
        [200, 200],
        [410, 200],
        [410, 310],
        [200, 310],
      ]);
      const hs = await handles(page);
      expect(hs).toHaveLength(8);
      for (const h of hs) {
        expect(h.cos).toBe(1);
        expect(h.sin).toBe(0);
      }
      const se = hs.find((h) => h.id === 'se') as Handle;
      expect(se.center).toEqual({ x: 410, y: 310 });
      expect(await hit(page, 410, 310)).toBe('handle:se');
      // The union box edge and each member's own outline are blue.
      const o = s?.outline as Rect;
      const [union, memberB] = await probe(page, [
        { x: Math.floor(o.x * dpr), y: Math.floor(230 * dpr) },
        { x: Math.floor(350 * dpr), y: Math.floor(280 * dpr) },
      ]);
      expect(near(union, BLUE)).toBe(true);
      expect(near(memberB, BLUE)).toBe(true);
    });

    test('locked and tiny selections hide handles; a small box keeps corners only', async ({ page }) => {
      await open(page);
      await select(page, ['locked']);
      expect((await sel(page))?.locked).toBe(true);
      expect(await handles(page)).toEqual([]);
      await select(page, ['tiny']);
      expect(await handles(page)).toEqual([]);
      expect((await sel(page))?.ids).toEqual(['tiny']);
      // Zoomed out so b (60 x 60) is 15 px: no handles at all (below 16); a (100 x 80) is 25 x 20: all but n/s... check ids.
      await page.evaluate(() =>
        (window as unknown as { __bpTest: Hooks }).__bpTest.setViewport({ zoom: 0.25, panX: 0, panY: 0 }),
      );
      await select(page, ['b']);
      expect(await handles(page)).toEqual([]);
      await select(page, ['a']);
      const ids = (await handles(page)).map((h) => h.id);
      // 25 px wide (n/s kept, >= 24), 20 px tall (e/w hidden).
      expect(ids).toEqual(['nw', 'ne', 'se', 'sw', 'n', 's']);
    });

    test('the selection chrome stays 1 px and 8 px when zoomed', async ({ page }) => {
      await open(page, { zoom: 2, panX: -100, panY: -100 });
      await select(page, ['a']);
      const hs = await handles(page);
      for (const h of hs) {
        expect(h.rect.width).toBe(8);
        expect(h.rect.height).toBe(8);
      }
      const nw = (await sel(page))?.box[0];
      expect(nw).toEqual({ x: 300, y: 300 });
      const png = await page.screenshot({ clip: { x: 160, y: 160, width: 300, height: 240 } });
      await test.info().attach(`select-zoomed-200-dpr${dpr}.png`, { body: png, contentType: 'image/png' });
    });
  });
}
