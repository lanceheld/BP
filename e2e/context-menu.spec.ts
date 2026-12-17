import { expect, test, type Page } from '@playwright/test';
import { canvasOrigin, docToCanvas, docToPage } from './support/canvas';
import { artboard, rect } from './support/doc';
import { hooks, type Point, type Rect, type Viewport } from './support/hooks';
import { idle, open, pageErrors, setViewport } from './support/page';

// The canvas context menu in the web build (issue #11, slice 11d; ADR 0019 "Tests", docs/ui/context-menus.md section 10).
// The document is built through the real editor (`__bpTest.document.dispatch`), so the ids the canvas hit-tests are the
// editor's; `loadDocument` would draw a document the editor doesn't know. Selection is read from the editor
// (`document.selection()`) and from what the canvas drew (`overlaySelection()`). `?os=` picks the keys and look.
//
// Document coordinates (children are placed relative to their artboard):
//   board  artboard 100..500 x 100..400
//   a      rect     150..250 x 140..220 (centre 200, 180)
//   b      rect     350..410 x 250..310 (centre 380, 280)
// The artboard background at (300, 350) and the empty canvas at (700, 500) hit neither rect.

const NODES = {
  board: artboard('board', 100, 100, 400, 300, [], { name: 'Board' }),
  a: rect('a', 50, 40, 100, 80),
  b: rect('b', 250, 150, 60, 60),
};
const A_CENTRE = { x: 200, y: 180 };
const A_BOX: Point[] = [
  { x: 150, y: 140 },
  { x: 250, y: 140 },
  { x: 250, y: 220 },
  { x: 150, y: 220 },
];
const B_CENTRE = { x: 380, y: 280 };
const BOARD_BACKGROUND = { x: 300, y: 350 };
const EMPTY = { x: 700, y: 500 };
const IDENTITY: Viewport = { zoom: 1, panX: 0, panY: 0 };

type Os = 'windows' | 'mac';

/** Opens the web build with the hooks ready, builds the document through the editor and clears the selection. */
async function setup(page: Page, os: Os = 'windows', viewport: Viewport = IDENTITY): Promise<void> {
  await open(page, { os, viewport, settle: false });
  await page.waitForFunction(() => {
    try {
      return window.__bpTest?.document.state() !== undefined;
    } catch {
      return false; // `document` throws until the app has registered its runtime
    }
  });
  await page.evaluate((nodes) => {
    const doc = window.__bpTest!.document;
    const pageId = (JSON.parse(doc.json()) as { pages: { id: string }[] }).pages[0]!.id;
    doc.dispatch('node.insert', { parentId: pageId, node: nodes.board });
    doc.dispatch('node.insert', { parentId: 'board', node: nodes.a });
    doc.dispatch('node.insert', { parentId: 'board', node: nodes.b });
    doc.setSelection([]); // `node.insert` selects what it inserts
  }, NODES);
  await idle(page);
  await expect(page.getByTestId('workspace')).toHaveAttribute('data-os', os);
}

const selection = (page: Page) => hooks(page, (h) => h.document.selection());
const drawn = (page: Page) => hooks(page, (h) => h.overlaySelection());
const drawnIds = async (page: Page) => (await drawn(page))?.ids.slice().sort() ?? null;
const nodeIds = async (page: Page) =>
  Object.keys((JSON.parse(await hooks(page, (h) => h.document.json())) as { nodes: object }).nodes).sort();

/** Selects through the editor (as a gesture would), then waits for the frame that draws it. */
async function setSelection(page: Page, ids: string[]): Promise<void> {
  await page.evaluate((list) => window.__bpTest!.document.setSelection(list), ids);
  await idle(page);
}

const main = (page: Page) => page.getByTestId('canvas-area');
const menu = (page: Page) => page.getByTestId('context-menu-panel-root');
const item = (page: Page, id: string) => page.getByTestId(`context-menu-item-${id}`);
const hamburger = (page: Page) => page.getByTestId('app-menu-panel-root');

/** A real right-click at a document point, once the canvas has drawn. Returns the page point. */
async function rightClick(page: Page, p: Point): Promise<Point> {
  await idle(page);
  const at = await docToPage(page, p);
  await page.mouse.click(at.x, at.y, { button: 'right' });
  return at;
}

/** A real right-click at a page point. */
async function rightClickAt(page: Page, at: Point): Promise<void> {
  await idle(page);
  await page.mouse.click(at.x, at.y, { button: 'right' });
}

/**
 * Two animation frames: enough for a menu that a handled event opened to render. Used before asserting that something
 * did NOT appear, so the check isn't trivially true.
 */
const frames = (page: Page) =>
  page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));

async function expectSelectionTree(page: Page): Promise<void> {
  const root = menu(page);
  await expect(root).toBeVisible();
  await expect(root).toHaveAttribute('role', 'menu');
  await expect(root).toHaveAttribute('aria-label', 'Canvas');
  await expect(item(page, 'edit.delete')).toBeVisible();
  await expect(item(page, 'edit.delete')).not.toHaveAttribute('aria-disabled', 'true');
  await expect(item(page, 'object.group')).toBeVisible();
  await expect(item(page, 'file.export.selected')).toContainText('Export Selected…');
  await expect(item(page, 'edit.selectAll')).toHaveCount(0);
}

async function expectEmptyTree(page: Page): Promise<void> {
  const root = menu(page);
  await expect(root).toBeVisible();
  await expect(root).toHaveAttribute('role', 'menu');
  await expect(root).toHaveAttribute('aria-label', 'Canvas');
  await expect(item(page, 'edit.paste')).toBeVisible();
  await expect(item(page, 'edit.selectAll')).toBeVisible();
  await expect(item(page, 'edit.paste')).toHaveAttribute('aria-disabled', 'true');
  await expect(item(page, 'edit.selectAll')).toHaveAttribute('aria-disabled', 'true');
  await expect(item(page, 'edit.delete')).toHaveCount(0);
  await expect(item(page, 'object.group')).toHaveCount(0);
}

async function panelBox(page: Page): Promise<Rect> {
  const box = await menu(page).boundingBox();
  if (box === null) {
    throw new Error('the context menu is not visible');
  }
  return box;
}

/** All four edges of the panel inside the window. */
async function expectInsideWindow(page: Page): Promise<Rect> {
  const box = await panelBox(page);
  const size = page.viewportSize()!;
  expect(box.x, 'left').toBeGreaterThanOrEqual(0);
  expect(box.y, 'top').toBeGreaterThanOrEqual(0);
  expect(box.x + box.width, 'right').toBeLessThanOrEqual(size.width);
  expect(box.y + box.height, 'bottom').toBeLessThanOrEqual(size.height);
  return box;
}

async function closeWithEscape(page: Page): Promise<void> {
  await page.keyboard.press('Escape');
  await expect(menu(page)).toHaveCount(0);
  await expect(main(page)).toBeFocused();
}

test.afterEach(async ({ page }) => {
  expect(pageErrors.get(page) ?? []).toEqual([]);
});

test('a right-click on an object selects it, draws the selection and opens the selection tree at the pointer', async ({
  page,
}) => {
  await setup(page);
  expect(await selection(page)).toEqual([]);
  const at = await rightClick(page, A_CENTRE);

  await expectSelectionTree(page);
  expect(await selection(page)).toEqual(['a']);
  await expect.poll(() => drawnIds(page)).toEqual(['a']);
  const box = (await drawn(page))!.box;
  A_BOX.forEach((corner, i) => {
    expect(box[i]!.x).toBeCloseTo(corner.x, 3);
    expect(box[i]!.y).toBeCloseTo(corner.y, 3);
  });
  // Windows keys, and the panel's top-left corner at the pointer (there is room below and to the right).
  await expect(item(page, 'edit.cut')).toContainText('Ctrl+X');
  const panel = await panelBox(page);
  expect(Math.abs(panel.x - at.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(panel.y - at.y)).toBeLessThanOrEqual(1);

  const png = await page.getByTestId('canvas').screenshot();
  await test.info().attach('context-menu-selection.png', { body: png, contentType: 'image/png' });
});

test('Delete removes the object, closes the menu and focuses the canvas area; Undo restores object and selection', async ({
  page,
}) => {
  await setup(page);
  await rightClick(page, A_CENTRE);
  await expectSelectionTree(page);

  await item(page, 'edit.delete').click();
  await expect(menu(page)).toHaveCount(0);
  await expect(main(page)).toBeFocused();
  expect(await nodeIds(page)).toEqual(['b', 'board']);
  expect(await selection(page)).toEqual([]);
  await expect.poll(() => drawnIds(page)).toBeNull();

  await page.keyboard.press('Control+z');
  await expect.poll(() => nodeIds(page)).toEqual(['a', 'b', 'board']);
  expect(await selection(page)).toEqual(['a']);
  await expect.poll(() => drawnIds(page)).toEqual(['a']);
});

test('a right-click on the artboard background selects the artboard; Delete removes it', async ({ page }) => {
  await setup(page);
  await rightClick(page, BOARD_BACKGROUND);
  await expectSelectionTree(page);
  expect(await selection(page)).toEqual(['board']);
  await expect.poll(() => drawnIds(page)).toEqual(['board']);

  await item(page, 'edit.delete').click();
  await expect(menu(page)).toHaveCount(0);
  await expect(main(page)).toBeFocused();
  expect(await nodeIds(page)).toEqual([]);
  expect(await selection(page)).toEqual([]);
});

test('a right-click on one of two selected objects keeps both; on an unselected one, a modifier adds nothing', async ({
  page,
}) => {
  await setup(page);
  await setSelection(page, ['a', 'b']);
  await expect.poll(() => drawnIds(page)).toEqual(['a', 'b']);

  await rightClick(page, A_CENTRE);
  await expectSelectionTree(page);
  expect((await selection(page)).sort()).toEqual(['a', 'b']);
  await expect.poll(() => drawnIds(page)).toEqual(['a', 'b']);
  await closeWithEscape(page);

  // With a selected, a right-click on b with Ctrl held selects just b (docs/ui/context-menus.md section 4).
  await setSelection(page, ['a']);
  await page.keyboard.down('Control');
  try {
    await rightClick(page, B_CENTRE);
  } finally {
    await page.keyboard.up('Control');
  }
  await expectSelectionTree(page);
  expect(await selection(page)).toEqual(['b']);
  await expect.poll(() => drawnIds(page)).toEqual(['b']);
});

test('a right-click on empty canvas clears the selection and shows the empty-canvas tree', async ({ page }) => {
  await setup(page);
  await setSelection(page, ['a']);
  await expect.poll(() => drawnIds(page)).toEqual(['a']);

  await rightClick(page, EMPTY);
  await expectEmptyTree(page);
  expect(await selection(page)).toEqual([]);
  await expect.poll(() => drawnIds(page)).toBeNull();
});

test('the same hits after a pan and zoom', async ({ page }) => {
  await setup(page);
  const viewport: Viewport = { zoom: 2, panX: -120, panY: -60 };
  await setViewport(page, viewport);
  expect(await hooks(page, (h) => h.viewport())).toEqual(viewport);

  // Canvas point (200, 180) was a's centre before the pan; now it is document (160, 120), the artboard background.
  const origin = await canvasOrigin(page);
  await rightClickAt(page, { x: origin.x + 200, y: origin.y + 180 });
  await expectSelectionTree(page);
  expect(await selection(page)).toEqual(['board']);
  await closeWithEscape(page);

  await rightClick(page, A_CENTRE);
  await expectSelectionTree(page);
  expect(await selection(page)).toEqual(['a']);
  await expect.poll(() => drawnIds(page)).toEqual(['a']);
  const box = (await drawn(page))!.box;
  A_BOX.forEach((corner, i) => {
    const want = docToCanvas(viewport, corner);
    expect(box[i]!.x).toBeCloseTo(want.x, 3);
    expect(box[i]!.y).toBeCloseTo(want.y, 3);
  });
  await closeWithEscape(page);

  await rightClick(page, B_CENTRE);
  expect(await selection(page)).toEqual(['b']);
  await closeWithEscape(page);

  // Document (520, 150) is right of the artboard: empty canvas.
  await rightClick(page, { x: 520, y: 150 });
  await expectEmptyTree(page);
  expect(await selection(page)).toEqual([]);
});

test('near the bottom-right corner of the canvas the panel stays fully inside the window', async ({ page }) => {
  await setup(page);
  const canvas = (await page.getByTestId('canvas').boundingBox())!;
  const corner = { x: canvas.x + canvas.width - 6, y: canvas.y + canvas.height - 6 };

  await rightClickAt(page, corner);
  await expectEmptyTree(page);
  let box = await expectInsideWindow(page);
  expect(box.y + box.height).toBeLessThanOrEqual(corner.y + 1); // no room below: it opens upwards

  await closeWithEscape(page);
  // Pan the artboard under the corner, for the taller selection tree: the corner is document (444, 244).
  await setViewport(page, { zoom: 1, panX: canvas.width - 450, panY: canvas.height - 250 });
  await rightClickAt(page, corner);
  await expectSelectionTree(page);
  expect(await selection(page)).toEqual(['board']);
  box = await expectInsideWindow(page);
  expect(box.y + box.height).toBeLessThanOrEqual(corner.y + 1);
});

test('Escape closes it, focus returns to the canvas area and the selection stays', async ({ page }) => {
  await setup(page);
  await rightClick(page, A_CENTRE);
  await expectSelectionTree(page);
  await closeWithEscape(page);
  expect(await selection(page)).toEqual(['a']);
  await expect.poll(() => drawnIds(page)).toEqual(['a']);
});

test('the submenus open from their rows', async ({ page }) => {
  await setup(page);
  await rightClick(page, A_CENTRE);
  await expectSelectionTree(page);
  for (const id of ['object.path', 'object.arrange']) {
    await item(page, id).hover();
    const sub = page.getByTestId(`context-menu-panel-${id}`);
    await expect(sub).toBeVisible();
    await expect(sub).toHaveAttribute('role', 'menu');
  }
  await page.keyboard.press('Escape'); // the open submenu
  await page.keyboard.press('Escape');
  await expect(menu(page)).toHaveCount(0);

  await rightClick(page, EMPTY);
  await expectEmptyTree(page);
  for (const id of ['view.guides', 'view.zoom']) {
    await item(page, id).hover();
    const sub = page.getByTestId(`context-menu-panel-${id}`);
    await expect(sub).toBeVisible();
    await expect(sub).toHaveAttribute('role', 'menu');
  }
});

test('Shift+F10 opens it on the first row without changing the selection', async ({ page }) => {
  await setup(page);
  await setSelection(page, ['a']);
  await main(page).focus();
  await page.keyboard.press('Shift+F10');
  await expectSelectionTree(page);
  await expect(item(page, 'edit.cut')).toBeFocused();
  expect(await selection(page)).toEqual(['a']);
  // At the selection's centre, which has room below and to the right.
  const centre = await docToPage(page, A_CENTRE);
  let box = await panelBox(page);
  expect(Math.abs(box.x - centre.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(box.y - centre.y)).toBeLessThanOrEqual(1);
  await closeWithEscape(page);

  // Nothing selected: the empty tree, at the canvas area's centre.
  await setSelection(page, []);
  await main(page).focus();
  await page.keyboard.press('Shift+F10');
  await expectEmptyTree(page);
  await expect(item(page, 'edit.paste')).toBeFocused();
  expect(await selection(page)).toEqual([]);
  const area = (await main(page).boundingBox())!;
  box = await panelBox(page);
  expect(Math.abs(box.x - (area.x + area.width / 2))).toBeLessThanOrEqual(1);
  expect(Math.abs(box.y - (area.y + area.height / 2))).toBeLessThanOrEqual(1);
});

test('the ContextMenu key opens it with focus on body; neither key opens it with focus outside the canvas area', async ({
  page,
}) => {
  await setup(page);
  await setSelection(page, ['a']);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
  await page.keyboard.press('ContextMenu');
  await expectSelectionTree(page);
  await expect(item(page, 'edit.cut')).toBeFocused();
  expect(await selection(page)).toEqual(['a']);
  await closeWithEscape(page);

  await page.getByTestId('mode-tab-design').focus();
  for (const key of ['Shift+F10', 'ContextMenu']) {
    await page.keyboard.press(key);
    await frames(page);
    await expect(menu(page), key).toHaveCount(0);
  }
  expect(await selection(page)).toEqual(['a']);
});

test('with the hamburger open, the first right-click only closes it and the second opens the context menu', async ({
  page,
}) => {
  await setup(page);
  await setSelection(page, ['a']);
  await page.getByTestId('app-menu-button').click();
  await expect(hamburger(page)).toBeVisible();

  await rightClick(page, EMPTY);
  await expect(hamburger(page)).toHaveCount(0);
  await frames(page);
  await expect(menu(page)).toHaveCount(0);
  expect(await selection(page)).toEqual(['a']);

  await rightClick(page, EMPTY);
  await expectEmptyTree(page);
  expect(await selection(page)).toEqual([]);
});

test('with the context menu open, the first right-click only closes it', async ({ page }) => {
  await setup(page);
  await rightClick(page, A_CENTRE);
  await expectSelectionTree(page);

  await rightClick(page, EMPTY);
  await frames(page);
  await expect(menu(page)).toHaveCount(0);
  expect(await selection(page)).toEqual(['a']);

  await rightClick(page, EMPTY);
  await expectEmptyTree(page);
  expect(await selection(page)).toEqual([]);
});

test('a plain F10 with the context menu open closes it and opens the hamburger on its first row', async ({ page }) => {
  await setup(page);
  await rightClick(page, A_CENTRE);
  await expectSelectionTree(page);
  await page.keyboard.press('F10');
  await expect(menu(page)).toHaveCount(0);
  await expect(hamburger(page)).toBeVisible();
  await expect(page.getByTestId('app-menu-item-file')).toBeFocused();
});

test('the browser menu is not prevented outside the canvas area or on a text entry inside it', async ({ page }) => {
  await setup(page);
  await setSelection(page, ['a']);
  // Recorded after the app's own window listener (added earlier, so it runs first).
  await page.evaluate(() => {
    const w = window as unknown as { prevented: boolean[] };
    w.prevented = [];
    window.addEventListener('contextmenu', (event) => w.prevented.push(event.defaultPrevented));
  });
  const prevented = () => page.evaluate(() => (window as unknown as { prevented: boolean[] }).prevented);

  // Control: on the canvas it is prevented (and opens the menu).
  await rightClick(page, A_CENTRE);
  await expectSelectionTree(page);
  expect(await prevented()).toEqual([true]);
  await closeWithEscape(page);

  // Outside `main`: the app bar and the inspector.
  for (const id of ['app-bar', 'inspector']) {
    await page.getByTestId(id).click({ button: 'right' });
    await frames(page);
    await expect(menu(page), id).toHaveCount(0);
  }
  expect(await prevented()).toEqual([true, false, false]);

  // A text input inside `main` (the app has none yet, so the test adds one over the canvas).
  const area = (await main(page).boundingBox())!;
  await page.evaluate(
    ({ x, y }) => {
      const input = document.createElement('input');
      input.type = 'text';
      input.dataset.testid = 'e2e-text-input';
      Object.assign(input.style, { position: 'fixed', left: `${x}px`, top: `${y}px`, width: '160px', zIndex: '1000' });
      document.querySelector('main')!.append(input);
    },
    { x: area.x + area.width - 220, y: area.y + 20 },
  );
  const input = page.getByTestId('e2e-text-input');
  await input.click({ button: 'right' });
  await frames(page);
  await expect(menu(page)).toHaveCount(0);
  expect(await prevented()).toEqual([true, false, false, false]);
  expect(await selection(page)).toEqual(['a']);

  // Neither key opens it with focus in the text input.
  await input.focus();
  await page.keyboard.press('Shift+F10');
  await page.keyboard.press('ContextMenu');
  await frames(page);
  await expect(menu(page)).toHaveCount(0);
  await expect(input).toBeFocused();
});

test.describe('on a Mac browser', () => {
  test('Ctrl+click selects first and opens it; Shift+F10 opens it on the first row', async ({ page }) => {
    await setup(page, 'mac');
    // A Mac browser turns Ctrl+click into a primary press with ctrlKey, then a `contextmenu` event. The CI browsers run
    // on Linux, which doesn't, so the test sends that pair of events at the real point; real Ctrl+click on a Mac is
    // checked by hand (ADR 0019 "Tests").
    await idle(page);
    const at = await docToPage(page, A_CENTRE);
    const opened = await page.evaluate(({ x, y }) => {
      const target = document.elementFromPoint(x, y)!;
      const init = { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, ctrlKey: true };
      target.dispatchEvent(new PointerEvent('pointerdown', { ...init, button: 0, buttons: 1, pointerType: 'mouse' }));
      return !target.dispatchEvent(new MouseEvent('contextmenu', { ...init, button: 0, buttons: 1 }));
    }, at);
    expect(opened, 'the contextmenu event was prevented').toBe(true);
    await expectSelectionTree(page);
    expect(await selection(page)).toEqual(['a']);
    await expect.poll(() => drawnIds(page)).toEqual(['a']);
    await expect(item(page, 'edit.cut')).toContainText('⌘X');
    const panel = await panelBox(page);
    expect(Math.abs(panel.x - at.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(panel.y - at.y)).toBeLessThanOrEqual(1);
    await closeWithEscape(page);

    await page.keyboard.press('Shift+F10');
    await expectSelectionTree(page);
    await expect(item(page, 'edit.cut')).toBeFocused();
    expect(await selection(page)).toEqual(['a']);
    await closeWithEscape(page);

    // A real right-click on a Mac browser works as on Windows.
    await rightClick(page, EMPTY);
    await expectEmptyTree(page);
    expect(await selection(page)).toEqual([]);
  });
});
