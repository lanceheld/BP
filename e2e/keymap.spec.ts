import { expect, test, type Page } from '@playwright/test';
import { artboard } from './support/doc';
import { hooks, type KeyOutcome, type TestBinding } from './support/hooks';
import { pressKeys, type Keys } from './support/keys';
import { open, pageErrors } from './support/page';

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

// #12 "Modifier drags: Shift constrains, Alt/Option duplicates or draws from center, Space pans". Space pan landed with
// #14 slice 14b and is tested in navigation.spec.ts. No tool draws or moves with the mouse yet (ADR 0020 "Deferred to
// later slices"): the tool framework comes with #15, drawing from the center and constraining with #16 and #17,
// Shift-constrained move and Alt-drag duplicate with #18, and Alt-hover measuring with #19. The helper is ready:
// `drag(page, from, to, { modifiers })` in support/canvas.ts. Each of those issues replaces its part of this placeholder.
test.fixme('modifier drags: Shift constrains, Alt/Option duplicates or draws from center', () => {});
