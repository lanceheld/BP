import { expect, test, type Page } from '@playwright/test';
import type { Interaction } from '../packages/model/src/index';
import { artboard, fixtureJson, rect } from './support/doc';
import { hooks, type Point } from './support/hooks';
import { color as colorAt, near, open as openPage, pageErrors, select, setViewport, viewOptions } from './support/page';

// Prototype wires in the overlay (ADR 0010, slice 3e). Assertions use the wires the hook reports plus pixel probes at
// positions derived from the document. Hook state is read after `whenIdle()` and polled, never read straight after a
// change (the WebKit race from #121).
type Mode = 'off' | 'selection' | 'all';

const WIRE_COLOR = [0x14, 0x73, 0xe6];
const PASTEBOARD = [0xe5, 0xe5, 0xe5];

// Artboard `a` at page (100, 100) and `b` at (700, 100), both 400 x 300, side by side with a pasteboard gap between.
//   `button` in `a` at local (300, 100) 80 x 40: right-edge midpoint (480, 220); transition -> `b`.
//   `link2` in `a` at local (300, 200) 80 x 40: right-edge midpoint (480, 320); scrollTo -> `target`.
//   `target` in `b` at local (50, 150) 100 x 100: left-edge midpoint (750, 300).
// The `button` wire ends at (700, 140): the left edge of `b`, 40 px below its top. Its curve leaves (480, 220) and
// reaches the arrow base (692, 140) with horizontal tangents, so its midpoint (586, 180) is on the pasteboard.
const TIP = { x: 700, y: 140 };
const MID = { x: 586, y: 180 };
const INSIDE_ARROW = { x: 697, y: 140 };

function interaction(id: string, action: Interaction['action']): Interaction {
  return { id, trigger: { type: 'tap' }, action };
}

function makeDoc(): string {
  return fixtureJson({
    roots: ['a', 'b'],
    pages: [{ id: 'page1', name: 'Page 1', children: ['a', 'b'], guides: [] }],
    nodes: [
      artboard('a', 100, 100, 400, 300, ['button', 'link2'], { name: 'a' }),
      artboard('b', 700, 100, 400, 300, ['target'], { name: 'b' }),
      rect('button', 300, 100, 80, 40, {
        interactions: [
          interaction('i1', {
            type: 'transition',
            destinationId: 'b',
            animation: 'dissolve',
            easing: 'linear',
            duration: 0.3,
          }),
        ],
      }),
      rect('link2', 300, 200, 80, 40, {
        interactions: [interaction('i2', { type: 'scrollTo', destinationId: 'target' })],
      }),
      rect('target', 50, 150, 100, 100),
    ],
  });
}

const open = (page: Page, renderer: 'default' | 'software') => openPage(page, { renderer, doc: makeDoc() });

const wiresMode = (page: Page, prototypeWires: Mode) => viewOptions(page, { prototypeWires });

const wires = (page: Page) => hooks(page, (h) => h.overlayWires());

/** Probes one device pixel at CSS px (x, y), floored to the device grid. */
const color = (page: Page, dpr: number, p: Point) => colorAt(page, dpr, p.x, p.y);

for (const dpr of [1, 2]) {
  for (const [label, renderer] of [
    ['default backend', 'default'],
    ['forced software renderer', 'software'],
  ] as const) {
    test.describe(`prototype wires at ${dpr}x (${label})`, () => {
      test.use({ deviceScaleFactor: dpr });

      test('off by default: no wires, pixels along the wire path unchanged by selecting', async ({
        page,
        browserName,
      }) => {
        const kind = await open(page, renderer);
        if (renderer === 'software') {
          expect(kind).toBe('software');
        } else if (browserName === 'chromium') {
          expect(kind).toBe('webgl');
        }
        await select(page, ['button']);
        await expect.poll(async () => (await hooks(page, (h) => h.hitTestOverlay(480, 220))) !== null).toBe(true);
        expect(await wires(page)).toEqual([]);
        const before = await page.getByTestId('canvas').screenshot();
        expect(near(await color(page, dpr, MID), PASTEBOARD)).toBe(true);
        expect(near(await color(page, dpr, INSIDE_ARROW), PASTEBOARD)).toBe(true);

        // Turning wires on and off again restores the exact pixels.
        await wiresMode(page, 'selection');
        await expect.poll(async () => (await wires(page)).length).toBe(1);
        expect(near(await color(page, dpr, INSIDE_ARROW), WIRE_COLOR)).toBe(true);
        await wiresMode(page, 'off');
        await expect.poll(async () => (await wires(page)).length).toBe(0);
        const after = await page.getByTestId('canvas').screenshot();
        expect(after.equals(before)).toBe(true);
        expect(pageErrors.get(page)).toEqual([]);
      });

      test("'selection': the selected button's wire ends on the destination's left edge, with WIRE_COLOR in the arrowhead", async ({
        page,
      }) => {
        await open(page, renderer);
        await wiresMode(page, 'selection');
        // Nothing selected: no wires.
        expect(await wires(page)).toEqual([]);
        expect(near(await color(page, dpr, INSIDE_ARROW), PASTEBOARD)).toBe(true);

        await select(page, ['button']);
        await expect.poll(async () => (await wires(page)).length).toBe(1);
        const [w] = await wires(page);
        expect(w).toMatchObject({ source: 'button', destination: 'b', action: 'transition', selected: true });
        expect(w?.start).toEqual({ x: 480, y: 220 });
        expect(w?.end).toEqual(TIP);
        // Arrowhead (tip 700, 140; base 692): the pixel 3 px behind the tip is the wire color.
        expect(near(await color(page, dpr, INSIDE_ARROW), WIRE_COLOR)).toBe(true);
        // The curve passes through its midpoint; the pasteboard around it is untouched away from the curve.
        expect(near(await color(page, dpr, MID), WIRE_COLOR)).toBe(true);
        expect(near(await color(page, dpr, { x: 586, y: 260 }), PASTEBOARD)).toBe(true);
        // The other link is not shown, nor its arrowhead: tip at (750, 300) inside `b`.
        expect(near(await color(page, dpr, { x: 747, y: 300 }), [255, 255, 255])).toBe(true);

        // A selected artboard shows the wires of everything inside it.
        await select(page, ['a']);
        await expect.poll(async () => (await wires(page)).length).toBe(2);
        // Selecting something that links nowhere clears them.
        await select(page, ['target']);
        await expect.poll(async () => (await wires(page)).length).toBe(0);
        expect(near(await color(page, dpr, INSIDE_ARROW), PASTEBOARD)).toBe(true);
        expect(pageErrors.get(page)).toEqual([]);
      });

      test("'all': lists both wires, the selected one in selected style", async ({ page }) => {
        await open(page, renderer);
        await wiresMode(page, 'all');
        await expect.poll(async () => (await wires(page)).length).toBe(2);
        const list = await wires(page);
        expect(list.map((w) => [w.source, w.destination, w.action, w.selected])).toEqual([
          ['button', 'b', 'transition', false],
          ['link2', 'target', 'scrollTo', false],
        ]);
        expect(list[0]?.end).toEqual(TIP);
        // scrollTo lands on the target's left-edge midpoint.
        expect(list[1]?.start).toEqual({ x: 480, y: 320 });
        expect(list[1]?.end).toEqual({ x: 750, y: 300 });
        // Unselected wires still draw (dimmer): the arrowhead is bluish, clearly not the pasteboard.
        const dim = await color(page, dpr, INSIDE_ARROW);
        expect(near(dim, PASTEBOARD)).toBe(false);
        expect((dim[2] as number) - (dim[0] as number)).toBeGreaterThan(60);

        await select(page, ['button']);
        await expect
          .poll(async () => (await wires(page)).map((w) => [w.source, w.selected]))
          .toEqual([
            ['button', true],
            ['link2', false],
          ]);
        // Selected style is the full-alpha color.
        expect(near(await color(page, dpr, INSIDE_ARROW), WIRE_COLOR)).toBe(true);

        await wiresMode(page, 'off');
        await expect.poll(async () => (await wires(page)).length).toBe(0);
        expect(near(await color(page, dpr, INSIDE_ARROW), PASTEBOARD)).toBe(true);
        expect(pageErrors.get(page)).toEqual([]);
      });

      test('wires follow the viewport and are never hit by the overlay hit test', async ({ page }) => {
        await open(page, renderer);
        await wiresMode(page, 'all');
        await select(page, ['button']);
        await expect.poll(async () => (await wires(page)).length).toBe(2);
        // On the curve, at the arrowhead and on the pasteboard beside them: wires are not overlay hit targets.
        expect(await hooks(page, (h) => h.hitTestOverlay(586, 180))).toBeNull();
        expect(await hooks(page, (h) => h.hitTestOverlay(697, 140))).toBeNull();
        expect(await hooks(page, (h) => h.hitTestOverlay(600, 300))).toBeNull();

        // Pan by (50, 20): the wire moves with the document.
        await setViewport(page, { zoom: 1, panX: 50, panY: 20 });
        await expect.poll(async () => (await wires(page))[0]?.end).toEqual({ x: TIP.x + 50, y: TIP.y + 20 });
        expect(near(await color(page, dpr, { x: INSIDE_ARROW.x + 50, y: INSIDE_ARROW.y + 20 }), WIRE_COLOR)).toBe(true);
        expect(await hooks(page, (h) => h.hitTestOverlay(636, 200))).toBeNull();
        expect(pageErrors.get(page)).toEqual([]);
      });

      test('screenshot of wires', async ({ page }) => {
        await open(page, renderer);
        await wiresMode(page, 'all');
        await select(page, ['button']);
        await expect.poll(async () => (await wires(page)).length).toBe(2);
        const png = await page.screenshot({ clip: { x: 60, y: 60, width: 800, height: 380 } });
        expect(png.length).toBeGreaterThan(200);
        await test.info().attach(`wires-dpr${dpr}.png`, { body: png, contentType: 'image/png' });
      });
    });
  }
}
