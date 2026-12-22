import { expect, test, type Page } from '@playwright/test';
import { artboard } from './support/doc';
import { hooks, type KeyOutcome, type TestBinding } from './support/hooks';
import { pressKeys, pressNumpad, type Keys, type NumpadKeys } from './support/keys';
import { idle, open, pageErrors } from './support/page';
import { appReady } from './support/ready';

// The keymap in the web build (issue #12, slice 12a; ADR 0020 "Tests" and "As built"). Every binding the page's OS has,
// read from `__bpTest.keymap.bindings()`, is pressed with the real keyboard and checked in `__bpTest.keymap.log()`,
// which records what the one shortcut listener resolved: `ran`, `disabled`, `planned` or `passthrough` (ADR 0020 §6,
// §7). `?os=` picks the table, so both the macOS and the Windows file are pressed on every browser.
//
// Headless browsers deliver keys that a real tab keeps for itself (Mod+N, Mod+W, Ctrl+Tab; ADR 0015 §3), so this proves
// dispatch, not that a user in a browser tab can reach every key.
//
// The file pickers are replaced by ones that record the call and answer "cancelled" (an `AbortError`, the app's only
// cancel), so Open, Save and Save As run for real without a native dialog that could hang the test, and the document
// stays clean for the next key.

type Os = 'mac' | 'windows';
const OSES: readonly Os[] = ['mac', 'windows'];

interface PickerCall {
  kind: 'open' | 'save';
  /** `navigator.userActivation.isActive` when the app called the picker; null where the browser has no such API. */
  activated: boolean | null;
}
/** The last keydown that wasn't a modifier alone, as a bubble listener on `window` saw it after the app's listener. */
interface LastKeydown {
  key: string;
  code: string;
  prevented: boolean;
}
type KeymapWindow = { __bpPickerCalls?: PickerCall[]; __bpLastKeydown?: LastKeydown | null };

/**
 * What a key does on a fresh, clean document with nothing selected and no history. Every command not listed here is
 * planned. When a command is built (its `planned` issue lands), its row goes here: the test fails until then, so a key
 * that starts doing something is noticed.
 */
const FRESH_OUTCOME: Readonly<Record<string, KeyOutcome>> = {
  'file.new': 'ran', // clean, so no prompt
  'file.open': 'ran', // the picker is called and cancelled
  'file.save': 'ran', // untitled, so Save asks for a file: cancelled
  'file.saveAs': 'ran',
  'file.close': 'ran', // clean, so it just leaves a blank document on the web (ADR 0016 §3)
  'edit.undo': 'disabled', // nothing to undo
  'edit.redo': 'disabled',
  'edit.delete': 'disabled', // nothing selected
  'edit.cut': 'passthrough', // never prevented, so the DOM clipboard events still fire (ADR 0020 §6)
  'edit.copy': 'passthrough',
  'edit.paste': 'passthrough',
  // Slice 12b: Mod+Y opens Layers and Mod+Shift+Y switches to Assets. Neither moves focus, so the table goes on.
  'view.panel.layers': 'ran',
  'view.panel.assets': 'ran',
  // Slice 14a (#14): the zoom commands. Fit and Selection are off on an empty page with nothing selected; the others
  // run (from 100%, the table's zooms stay well inside the range).
  'view.zoomIn': 'ran',
  'view.zoomOut': 'ran',
  'view.zoomFit': 'disabled', // nothing on the page
  'view.zoomSelection': 'disabled', // nothing selected
  'view.zoom100': 'ran',
  'view.zoom200': 'ran',
};
const expectedOutcome = (id: string): KeyOutcome => FRESH_OUTCOME[id] ?? 'planned';

/** The file commands whose key calls a picker, and which one: proof that the command took effect. */
const PICKER: Readonly<Record<string, PickerCall['kind']>> = {
  'file.open': 'open',
  'file.save': 'save',
  'file.saveAs': 'save',
};

/** ADR 0020 §2: the tool keys, the same in both files. Planned for #15. */
const TOOL_KEYS: Readonly<Record<string, Keys>> = {
  'tool.select': 'V',
  'tool.rectangle': 'R',
  'tool.ellipse': 'E',
  'tool.polygon': 'Y',
  'tool.line': 'L',
  'tool.pen': 'P',
  'tool.text': 'T',
  'tool.artboard': 'A',
  'tool.zoom': 'Z',
};

/**
 * Keys pressed in a page of their own instead of in the table. Nothing is skipped: every binding of both files is
 * pressed on every browser. These are isolated because a browser that acted on them instead of delivering them would
 * take every later binding of the table down with the page.
 *
 * - Mod+W (Close): every browser keeps it in a real tab to close the tab. Playwright's Chromium, Firefox and WebKit
 *   all deliver it to the page (ADR 0015 §3 for Chromium; all three passed in CI when this spec landed), but a browser
 *   update that acted on it would close the page, so it stays isolated.
 *
 * Other keys a real tab keeps (Mod+N, Ctrl+Tab, Mod+1 to Mod+8) can at worst open a window or switch to a tab that
 * doesn't exist, which leaves the page alone, so they stay in the table, where a failure names the key.
 */
const PRESSED_ALONE: ReadonlyMap<Keys, string> = new Map<Keys, string>([
  ['Mod+W', 'a real tab closes on Mod+W; Playwright delivers it, but a browser that acted on it would close the page'],
]);

async function ready(page: Page): Promise<void> {
  await page.waitForFunction(() => {
    try {
      // Both getters throw until `App` has registered them in its e2e effect.
      return window.__bpTest?.document.state() !== undefined && window.__bpTest.keymap.bindings().length > 0;
    } catch {
      return false;
    }
  });
  await appReady(page);
}

/** Installs the picker and keydown recorders, opens the web build on `os` and returns its bindings. */
async function setup(page: Page, os: Os): Promise<TestBinding[]> {
  await page.addInitScript(() => {
    const w = window as unknown as KeymapWindow;
    w.__bpPickerCalls = [];
    w.__bpLastKeydown = null;
    const cancelled = (kind: PickerCall['kind']) => async () => {
      // `?.`: WebKit and Firefox only gained `userActivation` recently; the value is only asserted in Chromium.
      (w.__bpPickerCalls ??= []).push({ kind, activated: navigator.userActivation?.isActive ?? null });
      throw new DOMException('The user aborted a request.', 'AbortError');
    };
    Object.assign(window, { showOpenFilePicker: cancelled('open'), showSaveFilePicker: cancelled('save') });
    // Bubble phase on `window`: runs after the app's capture listener, so `defaultPrevented` is its decision.
    window.addEventListener('keydown', (event) => {
      if (!['Shift', 'Control', 'Alt', 'Meta', 'OS', 'AltGraph'].includes(event.key)) {
        w.__bpLastKeydown = { key: event.key, code: event.code, prevented: event.defaultPrevented };
      }
    });
  });
  await open(page, { os });
  await ready(page);
  await expect(page.getByTestId('workspace')).toHaveAttribute('data-os', os);
  await blur(page);
  return hooks(page, (h) => h.keymap.bindings());
}

/** Focus back to the body: no text entry, no button that Enter or Space would press. */
const blur = (page: Page) => page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());

const log = (page: Page) => hooks(page, (h) => h.keymap.log());
const lastKeydown = (page: Page) => page.evaluate(() => (window as unknown as KeymapWindow).__bpLastKeydown ?? null);
const pickerCalls = (page: Page) => page.evaluate(() => (window as unknown as KeymapWindow).__bpPickerCalls ?? []);
const busy = (page: Page) => hooks(page, (h) => h.document.state().busy);
const nodeIds = (page: Page) =>
  hooks(page, (h) => Object.keys((JSON.parse(h.document.json()) as { nodes: Record<string, unknown> }).nodes));
const selection = (page: Page) => hooks(page, (h) => h.document.selection());

/** Empties the dispatch log and the recorders, so what follows is from one key. */
async function reset(page: Page): Promise<void> {
  await page.evaluate(() => {
    window.__bpTest?.keymap.clear();
    const w = window as unknown as KeymapWindow;
    w.__bpLastKeydown = null;
    w.__bpPickerCalls = [];
  });
}

const soft = expect.configure({ soft: true });

/**
 * Presses one binding and checks, softly so that one failure doesn't hide the rest of the table: the log holds exactly
 * that binding with `outcome`; the browser's default is prevented unless it is a clipboard key (ADR 0020 §6); a file
 * command that picks a file called its picker, with the key's user activation in Chromium.
 */
async function pressAndCheck(
  page: Page,
  os: Os,
  { id, keys }: TestBinding,
  outcome: KeyOutcome,
  browserName: string,
): Promise<void> {
  await reset(page);
  await pressKeys(page, keys, os);
  await soft
    .poll(() => log(page), { message: `${keys} dispatches ${id} (${outcome})`, timeout: 2000 })
    .toEqual([{ id, keys, outcome }]);
  const last = await lastKeydown(page);
  soft(last, `${keys} reached the page`).not.toBeNull();
  soft(last?.prevented, `${keys}: the browser's default is ${outcome === 'passthrough' ? 'kept' : 'prevented'}`).toBe(
    outcome !== 'passthrough',
  );
  const picker = PICKER[id];
  if (picker !== undefined) {
    await soft
      .poll(async () => (await pickerCalls(page)).map((call) => call.kind), { message: `${keys} calls the picker` })
      .toEqual([picker]);
    if (browserName === 'chromium') {
      // ADR 0020 §6: runCommand is synchronous, so the picker keeps the key's user activation.
      soft((await pickerCalls(page))[0]?.activated, `${keys}: the picker has the key's user activation`).toBe(true);
    }
  }
  // A file command runs asynchronously; let it finish so that the next file key isn't refused as busy.
  await expect.poll(() => busy(page), { message: `${keys}: the session is idle again` }).toBeNull();
}

for (const os of OSES) {
  test.describe(`keymap on ${os}`, () => {
    test('every binding dispatches its command, with the expected outcome', async ({ page, browserName }) => {
      test.setTimeout(120_000); // about 80 bindings, each pressed and read back
      const list = await setup(page, os);

      // The table this test walks is the one ADR 0020 describes: the commands that do something are bound, and so are
      // the tool keys the next test relies on.
      const ids = list.map((binding) => binding.id);
      for (const id of Object.keys(FRESH_OUTCOME)) {
        expect(ids, `${id} is bound on ${os}`).toContain(id);
      }
      for (const [id, keys] of Object.entries(TOOL_KEYS)) {
        expect(list, `${id} is ${keys} on ${os}`).toContainEqual(expect.objectContaining({ id, keys, primary: true }));
      }
      expect(list.filter((binding) => binding.id === 'edit.delete').map((binding) => binding.keys)).toEqual(
        os === 'mac' ? ['Backspace', 'Delete'] : ['Delete', 'Backspace'],
      );

      for (const binding of list) {
        if (PRESSED_ALONE.has(binding.keys)) {
          continue; // pressed in its own test below
        }
        await test.step(`${binding.keys}: ${binding.id}`, () =>
          pressAndCheck(page, os, binding, expectedOutcome(binding.id), browserName));
      }
      expect(pageErrors.get(page) ?? []).toEqual([]);
    });

    for (const [keys, reason] of PRESSED_ALONE) {
      test(`${keys} dispatches its command, in a page of its own`, async ({ page, browserName }) => {
        test.info().annotations.push({ type: 'pressed alone', description: reason });
        const list = await setup(page, os);
        const binding = list.find((candidate) => candidate.keys === keys);
        expect(binding, `${keys} is bound on ${os}`).toBeDefined();
        await pressAndCheck(page, os, binding!, expectedOutcome(binding!.id), browserName);
        // The page is still there and the document is the blank one.
        await expect(page.getByTestId('doc-title')).toHaveText('Untitled');
        expect(pageErrors.get(page) ?? []).toEqual([]);
      });
    }

    test('Undo, Redo and both Delete keys change the document', async ({ page, browserName }) => {
      const list = await setup(page, os);
      const only = (id: string) => {
        const found = list.filter((binding) => binding.id === id);
        expect(found, `${id} has one key on ${os}`).toHaveLength(1);
        return found[0]!;
      };
      const undo = only('edit.undo');
      const redo = only('edit.redo');
      const [deletePrimary, deleteExtra] = list.filter((binding) => binding.id === 'edit.delete');
      expect(deletePrimary?.primary).toBe(true);
      expect(deleteExtra?.primary).toBe(false);

      // An edit through the real editor; `node.insert` selects what it inserts.
      await page.evaluate(
        (node) => {
          const doc = window.__bpTest!.document;
          const pageId = (JSON.parse(doc.json()) as { pages: { id: string }[] }).pages[0]!.id;
          doc.dispatch('node.insert', { parentId: pageId, node });
        },
        artboard('board', 100, 100, 400, 300, [], { name: 'Board' }),
      );
      expect(await nodeIds(page)).toContain('board');

      await pressAndCheck(page, os, undo, 'ran', browserName);
      expect(await nodeIds(page)).not.toContain('board');

      await pressAndCheck(page, os, redo, 'ran', browserName);
      expect(await nodeIds(page)).toContain('board');

      for (const key of [deletePrimary!, deleteExtra!]) {
        await hooks(page, (h) => h.document.setSelection(['board']));
        await pressAndCheck(page, os, key, 'ran', browserName);
        expect(await nodeIds(page), `${key.keys} deleted the artboard`).not.toContain('board');
        expect(await selection(page)).toEqual([]);
        // Undo brings it back for the next Delete key.
        await pressAndCheck(page, os, undo, 'ran', browserName);
        expect(await nodeIds(page)).toContain('board');
      }
      expect(pageErrors.get(page) ?? []).toEqual([]);
    });

    // #12: "Single-key tool shortcuts are ignored while editing text or focused in an input". The web build has no
    // text field of its own yet (inspector fields come with #20 and later, text editing with #23), so the fields are
    // made here with `page.evaluate`. The listener decides by `isTextEntry(event.target)`, the same test a real field
    // will meet, so one of each kind it accepts is tried.
    for (const kind of ['input', 'textarea', 'contenteditable'] as const) {
      test(`single-key shortcuts type into a focused ${kind} and dispatch nothing`, async ({ page, browserName }) => {
        const list = await setup(page, os);
        // Single keys: no Ctrl, Mod or Alt. Tools and Delete/Backspace on both; Shift+C, Shift+M and F1 on Windows.
        const single = list.filter((binding) => !/(^|\+)(Ctrl|Mod|Alt)\+/.test(binding.keys));
        const letters = single.filter((binding) => /^(Shift\+)?[A-Z]$/.test(binding.keys));
        for (const keys of Object.values(TOOL_KEYS)) {
          expect(letters.map((binding) => binding.keys)).toContain(keys);
        }
        const typed = letters
          .map(({ keys }) => (keys.startsWith('Shift+') ? keys.slice(-1) : keys.toLowerCase()))
          .join('');

        await page.evaluate((fieldKind) => {
          const field = document.createElement(fieldKind === 'contenteditable' ? 'div' : fieldKind);
          if (fieldKind === 'contenteditable') {
            field.contentEditable = 'true';
          }
          field.dataset.testid = 'keymap-field';
          Object.assign(field.style, {
            position: 'fixed',
            top: '0',
            left: '0',
            width: '300px',
            height: '40px',
            zIndex: '1000',
          });
          document.body.append(field);
        }, kind);
        const field = page.getByTestId('keymap-field');
        const value = () =>
          field.evaluate((el) =>
            el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement ? el.value : el.textContent,
          );
        await field.focus();
        await reset(page);

        for (const binding of letters) {
          await pressKeys(page, binding.keys, os);
        }
        await expect.poll(value).toBe(typed);
        // The browser's own editing keys still work: Backspace deletes the last character, Delete the first.
        await pressKeys(page, 'Backspace', os);
        await page.keyboard.press('Home');
        await pressKeys(page, 'Delete', os);
        await expect.poll(value).toBe(typed.slice(1, -1));
        for (const binding of single.filter((b) => !letters.includes(b) && !['Backspace', 'Delete'].includes(b.keys))) {
          await pressKeys(page, binding.keys, os); // F1 on Windows: not prevented, types nothing
        }
        await expect.poll(value).toBe(typed.slice(1, -1));
        expect(await log(page), 'nothing was dispatched from the field').toEqual([]);

        if (kind === 'input') {
          // A file command is the exception: it runs from a text field too (ADR 0020 §6, first row).
          const save = list.find((binding) => binding.id === 'file.save')!;
          await pressAndCheck(page, os, save, 'ran', browserName);
          await expect(field).toBeFocused();
        }

        // The same keys outside the field do dispatch, and type nothing.
        await blur(page);
        for (const binding of letters) {
          await pressAndCheck(page, os, binding, expectedOutcome(binding.id), browserName);
        }
        await expect.poll(value).toBe(typed.slice(1, -1));
        expect(pageErrors.get(page) ?? []).toEqual([]);
      });
    }
  });
}

// #12 slice 12c (ADR 0020 "Slice 12c" and "As built"; docs/ui/app-menu.md sections 5 and 9, canvas-navigation.md
// section 2): the keys that are pressed while a menu or dialog is open, and the numeric keypad.

type Marked = { __bpEvents?: KeyboardEvent[]; __bpSamePage?: true };

/** A zoom that none of the zoom keys would leave unchanged. */
const START = { zoom: 1.5, panX: 0, panY: 0 };

/**
 * `setup`, plus one artboard (so there is something to fit, select and lose), a zoom no key would keep, and a record of
 * every keydown from here on. The record holds the events themselves, so `defaultPrevented` is read after the whole
 * dispatch, also for a key that a menu stopped from bubbling.
 */
async function setup12c(page: Page, os: Os): Promise<void> {
  await setup(page, os);
  await page.evaluate(
    (node) => {
      const doc = window.__bpTest!.document;
      const pageId = (JSON.parse(doc.json()) as { pages: { id: string }[] }).pages[0]!.id;
      doc.dispatch('node.insert', { parentId: pageId, node });
      doc.setSelection([]);
    },
    artboard('board', 100, 100, 400, 300, [], { name: 'Board' }),
  );
  await expect.poll(() => hooks(page, (h) => h.document.view().width)).toBeGreaterThan(0);
  await page.evaluate((view) => window.__bpTest!.setViewport(view), START);
  await idle(page);
  await page.evaluate(() => {
    const w = window as unknown as Marked;
    w.__bpEvents = [];
    w.__bpSamePage = true; // gone after a reload
    window.addEventListener(
      'keydown',
      (event) => {
        if (!['Shift', 'Control', 'Alt', 'Meta', 'OS'].includes(event.key)) {
          w.__bpEvents!.push(event);
        }
      },
      { capture: true },
    );
  });
}

const prevented = (page: Page) =>
  page.evaluate(() => (window as unknown as Marked).__bpEvents!.map((event) => event.defaultPrevented));

/** Empties the dispatch log and the keydown record. */
const clearKeys = (page: Page) =>
  page.evaluate(() => {
    window.__bpTest?.keymap.clear();
    (window as unknown as Marked).__bpEvents = [];
  });

const zoomState = (page: Page) =>
  page.evaluate(() => ({
    canvas: window.__bpTest!.viewport(),
    readout: (document.querySelector('[data-testid="zoom-readout-input"]') as HTMLInputElement).value,
    // The browser's own page zoom: unchanged by keys the page prevented.
    ratio: window.devicePixelRatio,
    scale: window.visualViewport?.scale ?? null,
    samePage: (window as unknown as Marked).__bpSamePage === true,
  }));

interface Surface {
  readonly name: string;
  open(page: Page, os: Os): Promise<void>;
  /** The element that is there while it is open. */
  readonly testId: string;
  readonly dialog?: true;
}

const SURFACES: readonly Surface[] = [
  {
    name: 'the hamburger',
    testId: 'app-menu-panel-root',
    open: async (page) => page.getByTestId('app-menu-button').click(),
  },
  {
    name: 'the canvas context menu',
    testId: 'context-menu-panel-root',
    open: async (page) => {
      await idle(page);
      await page.getByTestId('canvas').click({ button: 'right', position: { x: 5, y: 5 } });
    },
  },
  {
    name: 'the zoom dropdown',
    testId: 'zoom-menu-panel',
    open: async (page) => page.getByTestId('zoom-menu-button').click(),
  },
  {
    name: 'the unsaved-changes dialog',
    testId: 'unsaved-dialog',
    dialog: true,
    // New on an edited document asks first.
    open: async (page, os) => pressKeys(page, 'Mod+N', os),
  },
];

async function openSurface(page: Page, surface: Surface, os: Os): Promise<void> {
  await surface.open(page, os);
  await expect(page.getByTestId(surface.testId)).toBeVisible();
  if (surface.dialog) {
    await expect(page.getByTestId('unsaved-save')).toBeFocused();
    await expect.poll(() => busy(page)).not.toBeNull(); // New is waiting for the answer
  }
  await clearKeys(page);
}

/** Bound keys that must be swallowed under a menu or dialog, with the command each names. */
const blockedKeys = (os: Os): readonly (readonly [Keys, string])[] => [
  ['Mod+R', 'object.repeatGrid.make'], // the browser's reload
  ['Mod+0', 'view.zoomFit'],
  ['Mod+Equal', 'view.zoomIn'],
  ['Mod+Minus', 'view.zoomOut'],
  ['Mod+1', 'view.zoom100'],
  ['Mod+D', 'edit.duplicate'],
  ['Mod+Y', 'view.panel.layers'],
  ['Mod+Z', 'edit.undo'],
  ['Delete', 'edit.delete'],
  ['Backspace', 'edit.delete'],
  ...(os === 'windows' ? ([['F1', 'help.docs']] as const) : []),
];

/** Keypad keys under a menu or dialog. `Control+NumpadAdd` is Ctrl+Equal on a Mac, which is unbound, so `Mod+` there. */
const blockedNumpad = (os: Os): readonly (readonly [NumpadKeys, Keys, string])[] => [
  ['Mod+Numpad0', 'Mod+0', 'view.zoomFit'],
  ['Mod+Numpad1', 'Mod+1', 'view.zoom100'],
  [os === 'mac' ? 'Mod+NumpadAdd' : 'Control+NumpadAdd', 'Mod+Equal', 'view.zoomIn'],
];

for (const os of OSES) {
  test.describe(`slice 12c on ${os}`, () => {
    test.afterEach(({ page }) => {
      expect(pageErrors.get(page) ?? []).toEqual([]);
    });

    for (const surface of SURFACES) {
      test(`with ${surface.name} open, bound keys are blocked and the page isn't reloaded or zoomed`, async ({
        page,
      }) => {
        await setup12c(page, os);
        const before = await zoomState(page);
        const json = await hooks(page, (h) => h.document.json());
        await openSurface(page, surface, os);
        const focused = await page.evaluate(() => document.activeElement?.getAttribute('data-testid'));

        const check = async (keys: Keys, id: string, press: () => Promise<void>) => {
          await clearKeys(page);
          await press();
          await expect.poll(() => log(page), { message: keys }).toEqual([{ id, keys, outcome: 'blocked' }]);
          expect(await prevented(page), `${keys}: the browser's default is prevented`).toEqual([true]);
          expect(await zoomState(page), `${keys}: nothing zoomed or reloaded`).toEqual(before);
          await expect(page.getByTestId(surface.testId)).toBeVisible();
        };
        for (const [keys, id] of blockedKeys(os)) {
          await check(keys, id, () => pressKeys(page, keys, os));
        }
        for (const [pressed, keys, id] of blockedNumpad(os)) {
          await check(keys, id, () => pressNumpad(page, pressed, os));
        }
        expect(await hooks(page, (h) => h.document.json()), 'the document is untouched').toBe(json);
        expect(await page.evaluate(() => document.activeElement?.getAttribute('data-testid'))).toBe(focused);

        // A held key is logged once, and every repeat is prevented too.
        await clearKeys(page);
        await page.keyboard.down(os === 'mac' ? 'Meta' : 'Control');
        await page.keyboard.down('KeyR');
        await page.keyboard.down('KeyR');
        await page.keyboard.up('KeyR');
        await page.keyboard.up(os === 'mac' ? 'Meta' : 'Control');
        await expect.poll(() => prevented(page)).toEqual([true, true]);
        expect(await log(page)).toEqual([{ id: 'object.repeatGrid.make', keys: 'Mod+R', outcome: 'blocked' }]);

        // Cut, Copy and Paste are passed through: neither prevented nor logged under a menu or dialog (ADR 0020).
        await clearKeys(page);
        for (const keys of ['Mod+X', 'Mod+C', 'Mod+V'] as const) {
          await pressKeys(page, keys, os);
        }
        expect(await prevented(page), 'the clipboard keys are left to the browser').toEqual([false, false, false]);
        expect(await log(page)).toEqual([]);

        // A file key is prevented; under a menu it isn't run or logged (under a dialog `runCommand` refuses it).
        await clearKeys(page);
        await pressKeys(page, 'Mod+S', os);
        await expect.poll(() => prevented(page)).toEqual([true]);
        expect(await log(page)).toEqual(
          surface.dialog ? [{ id: 'file.save', keys: 'Mod+S', outcome: 'disabled' }] : [],
        );
        expect(await pickerCalls(page)).toEqual([]);

        // A tool letter is a menu key: nothing is logged, and a dialog leaves it to the browser.
        await clearKeys(page);
        for (const keys of Object.values(TOOL_KEYS)) {
          await pressKeys(page, keys, os);
        }
        expect(await log(page)).toEqual([]);
        if (surface.dialog) {
          expect(await prevented(page)).toEqual(Object.keys(TOOL_KEYS).map(() => false));
        }
        await expect(page.getByTestId(surface.testId)).toBeVisible();

        // A text field inside the menu or dialog keeps its own keys.
        await page.getByTestId(surface.testId).evaluate((host) => {
          const field = document.createElement('input');
          field.dataset.testid = 'keymap-field';
          host.append(field);
          field.focus();
        });
        await expect(page.getByTestId('keymap-field')).toBeFocused();
        await clearKeys(page);
        for (const keys of ['Mod+R', 'Mod+0', 'Mod+Equal', 'Delete', 'Backspace'] as const) {
          await pressKeys(page, keys, os);
        }
        await pressNumpad(page, 'Mod+Numpad1', os);
        expect(await log(page), 'nothing is logged from a text field').toEqual([]);
        expect(await prevented(page)).toEqual([false, false, false, false, false, false]);
      });
    }

    for (const surface of SURFACES.filter((s) => !s.dialog)) {
      test(`Escape still closes ${surface.name} after a blocked key`, async ({ page }) => {
        await setup12c(page, os);
        await openSurface(page, surface, os);
        await pressKeys(page, 'Mod+R', os);
        await page.keyboard.press('Escape');
        await expect(page.getByTestId(surface.testId)).toHaveCount(0);
      });
    }

    test('the menus still navigate and run rows from the keyboard', async ({ page }) => {
      await setup12c(page, os);
      // The hamburger: typeahead `V` (a tool key) moves to View.
      await page.getByTestId('app-menu-button').click();
      await expect(page.getByTestId('app-menu-panel-root')).toBeVisible();
      await page.keyboard.press('v');
      await expect(page.getByTestId('app-menu-item-view')).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('app-menu-panel-root')).toHaveCount(0);

      // The zoom dropdown: ArrowDown and Enter run Zoom Out.
      await page.getByTestId('zoom-menu-button').focus();
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('zoom-menu-item-view.zoomIn')).toBeFocused();
      await pressKeys(page, 'Mod+0', os);
      await page.keyboard.press('ArrowDown');
      await expect(page.getByTestId('zoom-menu-item-view.zoomOut')).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('zoom-menu-panel')).toHaveCount(0);
      await expect.poll(() => hooks(page, (h) => h.viewport().zoom)).toBeLessThan(START.zoom);

      // The context menu of the artboard: Enter runs the focused Delete row.
      await page.evaluate(() => window.__bpTest!.setViewport({ zoom: 1, panX: 0, panY: 0 }));
      await page.evaluate(() => window.__bpTest!.document.setSelection(['board']));
      await idle(page);
      await page.getByTestId('canvas-area').focus();
      await page.keyboard.press('Shift+F10');
      await expect(page.getByTestId('context-menu-panel-root')).toBeVisible();
      await pressKeys(page, 'Delete', os);
      expect(await nodeIds(page), 'the Delete key is blocked').toContain('board');
      await page.getByTestId('context-menu-item-edit.delete').focus();
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('context-menu-panel-root')).toHaveCount(0);
      await expect.poll(() => nodeIds(page)).not.toContain('board');
    });

    test('the unsaved-changes dialog still answers to Tab, Enter, Space and Escape', async ({ page }) => {
      await setup12c(page, os);
      const dialog = page.getByTestId('unsaved-dialog');
      const surface = SURFACES.find((s) => s.dialog)!;

      await openSurface(page, surface, os);
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
      expect(await nodeIds(page)).toContain('board');

      // Space on Cancel. The Tab order is the visual one: Cancel is before Save on a Mac, last on Windows.
      await openSurface(page, surface, os);
      await page.keyboard.press(os === 'mac' ? 'Shift+Tab' : 'Tab');
      if (os === 'windows') {
        await page.keyboard.press('Tab');
      }
      await expect(page.getByTestId('unsaved-cancel')).toBeFocused();
      await page.keyboard.press('Space');
      await expect(dialog).toHaveCount(0);
      expect(await nodeIds(page)).toContain('board');

      // Mod+Enter is a bound chord (Preview), so it no longer presses the focused button; Enter does.
      await openSurface(page, surface, os);
      await page.getByTestId('unsaved-discard').focus();
      await pressKeys(page, 'Mod+Enter', os);
      await expect.poll(() => log(page)).toEqual([{ id: 'window.preview', keys: 'Mod+Enter', outcome: 'blocked' }]);
      await expect(dialog).toBeVisible();
      expect(await nodeIds(page)).toContain('board');
      await page.keyboard.press('Enter');
      await expect(dialog).toHaveCount(0);
      await expect.poll(() => nodeIds(page)).not.toContain('board');
    });

    test('Mod and a keypad digit, plus or minus zoom like the main row', async ({ page }) => {
      await setup12c(page, os);
      await page.evaluate(() => window.__bpTest!.document.setSelection(['board']));
      const view = () => hooks(page, (h) => h.viewport());
      const from = async (press: () => Promise<void>, id: string, keys: Keys) => {
        await page.evaluate((v) => window.__bpTest!.setViewport(v), START);
        await idle(page);
        await clearKeys(page);
        await press();
        await expect.poll(() => log(page)).toEqual([{ id, keys, outcome: 'ran' }]);
        await expect.poll(async () => (await view()).zoom).not.toBe(START.zoom);
        expect(await prevented(page)).toEqual([true]);
        const { canvas, readout } = await zoomState(page);
        return { canvas, readout };
      };
      for (const [digit, id] of [
        ['0', 'view.zoomFit'],
        ['1', 'view.zoom100'],
        ['2', 'view.zoom200'],
        ['3', 'view.zoomSelection'],
      ] as const) {
        const keys = `Mod+${digit}` as Keys;
        const keypad = await from(() => pressNumpad(page, `Mod+Numpad${Number(digit)}`, os), id, keys);
        const mainRow = await from(() => pressKeys(page, keys, os), id, keys);
        expect(keypad, `Mod+Numpad${digit} is Mod+${digit}`).toEqual(mainRow);
      }
      const add: NumpadKeys = os === 'mac' ? 'Mod+NumpadAdd' : 'Control+NumpadAdd';
      const subtract: NumpadKeys = os === 'mac' ? 'Mod+NumpadSubtract' : 'Control+NumpadSubtract';
      const zoomedIn = await from(() => pressNumpad(page, add, os), 'view.zoomIn', 'Mod+Equal');
      expect(zoomedIn.canvas.zoom).toBe(2);
      expect(zoomedIn.readout).toBe('200%');
      const zoomedOut = await from(() => pressNumpad(page, subtract, os), 'view.zoomOut', 'Mod+Minus');
      expect(zoomedOut.canvas.zoom).toBe(1);
      expect(zoomedOut.readout).toBe('100%');
    });

    test('Alt and a keypad digit, and a keypad digit with NumLock off, do nothing', async ({ page }) => {
      await setup12c(page, os);
      const before = await zoomState(page);
      await pressNumpad(page, 'Alt+Numpad1', os);
      // The real keyboard types a keypad digit as with NumLock off: Numpad0 is Insert, Numpad1 is End.
      await page.keyboard.press(os === 'mac' ? 'Meta+Numpad0' : 'Control+Numpad0');
      await page.keyboard.press(os === 'mac' ? 'Meta+Numpad1' : 'Control+Numpad1');
      await expect.poll(() => prevented(page)).toEqual([false, false, false]);
      expect(await log(page)).toEqual([]);
      expect(await zoomState(page)).toEqual(before);
    });
  });
}

// #12 "Modifier drags: Shift constrains, Alt/Option duplicates or draws from center, Space pans". Space pan landed with
// #14 slice 14b and is tested in navigation.spec.ts. No tool draws or moves with the mouse yet (ADR 0020 "Deferred to
// later slices"): the tool framework comes with #15, drawing from the center and constraining with #16 and #17,
// Shift-constrained move and Alt-drag duplicate with #18, and Alt-hover measuring with #19. The helper is ready:
// `drag(page, from, to, { modifiers })` in support/canvas.ts. Each of those issues replaces its part of this placeholder.
test.fixme('modifier drags: Shift constrains, Alt/Option duplicates or draws from center', () => {});
