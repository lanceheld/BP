import { expect, test } from '@playwright/test';
import { deserialize, serialize } from '../packages/model/src/index';
import { canvasToDoc, canvasOrigin, docToCanvas, docToPage, drag } from './support/canvas';
import { artboard, fixtureDoc, fixtureJson, rect } from './support/doc';
import { hooks } from './support/hooks';
import { near, open, pageErrors, probe, setViewport } from './support/page';

// Self-tests for e2e/support: the document builder, the document-to-screen mapping and the drag helper.

const RED = [255, 0, 0];
const PASTEBOARD = [0xe5, 0xe5, 0xe5];

const spec = {
  roots: ['board'],
  nodes: [
    artboard('board', 100, 100, 400, 300, ['a', 'b']),
    rect('a', 50, 40, 100, 80),
    rect('b', 200, 150, 60, 60, { locked: true, fills: [] }),
  ],
};

test.describe('fixture documents', () => {
  test('a built document passes deserialize and round-trips', () => {
    const json = fixtureJson(spec);
    const result = deserialize(json);
    expect(result.ok, JSON.stringify(result)).toBe(true);
    if (result.ok) {
      expect(serialize(result.doc)).toBe(json);
      expect(Object.keys(result.doc.nodes).sort()).toEqual(['a', 'b', 'board']);
      expect(result.doc.pages.map((p) => [p.id, p.children])).toEqual([['page1', ['board']]]);
    }
  });

  test('builder defaults are explicit and overridable', () => {
    const doc = fixtureDoc({ ...spec, pages: [{ id: 'p', name: 'Home', children: ['board'], guides: [] }] });
    expect(doc.nodes.a).toMatchObject({ name: 'a', transform: [1, 0, 0, 1, 50, 40], strokes: [], width: 100 });
    expect(doc.nodes.b).toMatchObject({ locked: true, fills: [] });
    expect(doc.pages[0]).toMatchObject({ id: 'p', name: 'Home' });
    expect(deserialize(serialize(doc)).ok).toBe(true);
  });

  test('a document with a missing child is rejected, so the check above is meaningful', () => {
    const bad = fixtureJson({ roots: ['board'], nodes: [artboard('board', 0, 0, 10, 10, ['ghost'])] });
    expect(deserialize(bad).ok).toBe(false);
  });
});

test.describe('canvas mapping (pure)', () => {
  test('maps both ways with zoom and pan', () => {
    const vp = { zoom: 2.5, panX: -40, panY: 35 };
    expect(docToCanvas(vp, { x: 100, y: 20 })).toEqual({ x: 210, y: 85 });
    expect(canvasToDoc(vp, { x: 210, y: 85 })).toEqual({ x: 100, y: 20 });
  });
});

for (const dpr of [1, 2]) {
  test.describe(`canvas helpers at ${dpr}x`, () => {
    test.use({ deviceScaleFactor: dpr });
    // Not the default viewport: a zoom that isn't 1 and a pan that isn't 0 in both axes.
    const viewport = { zoom: 2.5, panX: -40, panY: 35 };

    test('docToPage lands on the pixels the renderer drew for that document point', async ({ page }) => {
      await open(page, { doc: fixtureJson(spec), viewport });
      expect(await hooks(page, (h) => h.viewport())).toEqual(viewport);
      const origin = await canvasOrigin(page);
      // `a` covers document (150, 140)..(250, 220) (board at 100, 100 plus a at 50, 40). Probe in and just outside.
      const inside = await docToPage(page, { x: 200, y: 180 });
      const outside = [
        await docToPage(page, { x: 149, y: 180 }),
        await docToPage(page, { x: 251, y: 180 }),
        await docToPage(page, { x: 200, y: 139 }),
        await docToPage(page, { x: 200, y: 221 }),
      ];
      const toDevice = (p: { x: number; y: number }) => ({
        x: Math.floor((p.x - origin.x) * dpr),
        y: Math.floor((p.y - origin.y) * dpr),
      });
      // Outside points are on the artboard (white), not the pasteboard; only the red fill is the discriminator.
      const [fill, ...rest] = await probe(page, [inside, ...outside].map(toDevice));
      expect(near(fill, RED), `inside ${fill?.join(',')}`).toBe(true);
      expect(rest.map((c) => near(c, RED))).toEqual([false, false, false, false]);
      // Left of the artboard at document x 99 is the pasteboard.
      const [pasteboard] = await probe(page, [toDevice(await docToPage(page, { x: 99, y: 180 }))]);
      expect(near(pasteboard, PASTEBOARD)).toBe(true);
      expect(pageErrors.get(page)).toEqual([]);
    });

    test('docToPage follows the live viewport', async ({ page }) => {
      await open(page, { doc: fixtureJson(spec), viewport });
      const origin = await canvasOrigin(page);
      expect(await docToPage(page, { x: 10, y: 20 })).toEqual({ x: origin.x - 15, y: origin.y + 85 });
      await setViewport(page, { zoom: 0.5, panX: 7, panY: 9 });
      expect(await docToPage(page, { x: 10, y: 20 })).toEqual({ x: origin.x + 12, y: origin.y + 19 });
    });

    test('drag delivers a press, moves and a release at the expected canvas positions, with modifiers', async ({
      page,
    }) => {
      await open(page, { doc: fixtureJson(spec), viewport });
      await page.evaluate(() => {
        const log: unknown[][] = [];
        (window as unknown as { __dragLog: unknown[][] }).__dragLog = log;
        const canvas = document.querySelector('[data-testid="canvas"]') as HTMLElement;
        const box = canvas.getBoundingClientRect();
        for (const type of ['pointerdown', 'pointermove', 'pointerup'] as const) {
          window.addEventListener(
            type,
            (e) => {
              const ev = e as PointerEvent;
              log.push([type, ev.clientX - box.x, ev.clientY - box.y, ev.shiftKey, ev.altKey, ev.buttons]);
            },
            true,
          );
        }
      });
      const from = { x: 150, y: 140 };
      const to = { x: 250, y: 220 };
      await drag(page, from, to, { modifiers: ['Shift', 'Alt'], steps: 4 });
      const log = (await page.evaluate(() => (window as unknown as { __dragLog: unknown[][] }).__dragLog)) as [
        string,
        number,
        number,
        boolean,
        boolean,
        number,
      ][];
      const a = docToCanvas(viewport, from);
      const b = docToCanvas(viewport, to);
      const downs = log.filter((e) => e[0] === 'pointerdown');
      const ups = log.filter((e) => e[0] === 'pointerup');
      expect(downs).toHaveLength(1);
      expect(ups).toHaveLength(1);
      expect([downs[0]?.[1], downs[0]?.[2]]).toEqual([a.x, a.y]);
      expect([ups[0]?.[1], ups[0]?.[2]]).toEqual([b.x, b.y]);
      // The press, the pointer going to the start, then four steps to the end: shift and alt are held for all of it.
      const pressed = log.slice(log.findIndex((e) => e[0] === 'pointerdown'));
      expect(pressed.map((e) => e[0])).toEqual([
        'pointerdown',
        'pointermove',
        'pointermove',
        'pointermove',
        'pointermove',
        'pointerup',
      ]);
      expect(pressed.every((e) => e[3] === true && e[4] === true)).toBe(true);
      expect(pressed.slice(1, -1).every((e) => e[5] === 1)).toBe(true);
      expect(pressed.at(-2)?.slice(1, 3)).toEqual([b.x, b.y]);
      // Modifiers are released afterwards: a plain move reports none.
      await page.mouse.move(5, 5);
      const last = await page.evaluate(() => (window as unknown as { __dragLog: unknown[][] }).__dragLog.at(-1));
      expect(last?.slice(3, 5)).toEqual([false, false]);
    });

    test('drag without modifiers reports none', async ({ page }) => {
      await open(page, { doc: fixtureJson(spec), viewport });
      await page.evaluate(() => {
        const log: boolean[] = [];
        (window as unknown as { __mods: boolean[] }).__mods = log;
        window.addEventListener('pointerdown', (e) => log.push(e.shiftKey || e.altKey || e.ctrlKey || e.metaKey), true);
      });
      await drag(page, { x: 150, y: 140 }, { x: 160, y: 150 });
      expect(await page.evaluate(() => (window as unknown as { __mods: boolean[] }).__mods)).toEqual([false]);
    });
  });
}
