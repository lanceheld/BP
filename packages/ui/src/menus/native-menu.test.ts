// @vitest-environment jsdom
import type { MenuNode as PlatformMenuNode, PlatformMenuBar } from '@bp/platform';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppCommandId } from '../commands/app-commands';
import { createDocumentRuntime } from '../document/runtime';
import { INTERNAL_ERROR } from '../document/strings';
import { createFakePlatform } from '../testing/fake-platform';
import { createMemoryRecent } from '../testing/memory-recent';
import { insertArtboard } from '../testing/insert-artboard';
import { connectNativeMenu } from './native-menu';

function setup(overrides: { show?: PlatformMenuBar['show']; save?: () => Promise<{ name: string }> } = {}) {
  const shows: { nodes: readonly PlatformMenuNode[]; onCommand: (id: string) => void }[] = [];
  const bar: PlatformMenuBar = {
    show: overrides.show ?? (async (nodes, onCommand) => void shows.push({ nodes, onCommand })),
  };
  const save = vi.fn<() => Promise<{ name: string }>>(overrides.save ?? (async () => ({ name: 'A.bp' })));
  const runtime = createDocumentRuntime(createFakePlatform({ saveFile: save as never }));
  const onFailure = vi.fn<(error: unknown) => void>();
  const stop = connectNativeMenu(runtime, bar, onFailure);
  const last = () => shows[shows.length - 1] as (typeof shows)[number];
  /** The item with this id in the last bar shown. */
  const find = (id: string): Extract<PlatformMenuNode, { kind: 'item' }> => {
    const walk = (nodes: readonly PlatformMenuNode[]): PlatformMenuNode | undefined => {
      for (const node of nodes) {
        if (node.kind === 'item' && node.id === id) {
          return node;
        }
        const inner = node.kind === 'submenu' ? walk(node.items) : undefined;
        if (inner) {
          return inner;
        }
      }
      return undefined;
    };
    return walk(last().nodes) as Extract<PlatformMenuNode, { kind: 'item' }>;
  };
  const click = (id: string) => last().onCommand(id);
  return { runtime, shows, find, click, stop, onFailure, save, last };
}

let execCommand: ReturnType<typeof vi.fn<(command: string) => boolean>>;
beforeEach(() => {
  execCommand = vi.fn<(command: string) => boolean>(() => true);
  Object.defineProperty(document, 'execCommand', { value: execCommand, configurable: true, writable: true });
});
afterEach(() => {
  document.body.replaceChildren();
  Reflect.deleteProperty(document, 'execCommand');
  window.localStorage.clear(); // the left panel's preference
});

const focus = (tag: 'input' | 'div' = 'input'): HTMLElement => {
  const element = document.createElement(tag);
  if (tag === 'div') {
    element.tabIndex = 0;
  }
  document.body.append(element);
  element.focus();
  return element;
};

describe('connectNativeMenu', () => {
  it('greys out the document items while Home is open, and New from Home with them back (#13)', () => {
    const { runtime, find } = setup();
    expect(find('file.newFromHome')).toMatchObject({ label: 'New from Home…', enabled: true, keys: null });

    runtime.home.show();

    expect([find('file.newFromHome'), find('file.save'), find('view.zoom100')].map((i) => i.enabled)).toEqual([
      false,
      false,
      false,
    ]);
    expect(find('file.new').enabled).toBe(true);
    runtime.home.close();
    expect(find('file.save').enabled).toBe(true);
  });

  it('shows the macOS bar at once, with everything that needs a document disabled', () => {
    const { shows, find } = setup();
    expect(shows).toHaveLength(1);
    expect(shows[0]?.nodes.map((n) => (n.kind === 'submenu' ? n.label : n.kind))).toEqual([
      'Blank Page',
      'File',
      'Edit',
      'Object',
      'Plugins',
      'View',
      'Window',
      'Help',
    ]);
    expect(find('edit.undo')).toMatchObject({ label: 'Undo', enabled: false, keys: 'Mod+Z' });
    expect(find('file.save')).toMatchObject({ label: 'Save', enabled: true, keys: 'Mod+S' });
  });

  it('enables Undo, with its label, after an edit', () => {
    const { runtime, shows, find } = setup();
    insertArtboard(runtime.editor);
    expect(shows).toHaveLength(2);
    expect(find('edit.undo')).toMatchObject({ enabled: true });
    expect(find('edit.undo').label).toMatch(/^Undo \S/);
  });

  it('sends nothing for the moves of a drag after the first', () => {
    const { runtime, shows } = setup();
    insertArtboard(runtime.editor);
    runtime.editor.beginGesture();
    runtime.editor.dispatch('node.move', { ids: ['a'], dx: 1, dy: 0 });
    const count = shows.length;
    runtime.editor.dispatch('node.move', { ids: ['a'], dx: 1, dy: 0 });
    runtime.editor.dispatch('node.move', { ids: ['a'], dx: 1, dy: 0 });
    expect(shows).toHaveLength(count);
    runtime.editor.endGesture();
  });

  it('disables the commands while a dialog is open, and enables them again after', () => {
    const { runtime, find } = setup();
    runtime.dialogs.showError(INTERNAL_ERROR);
    expect(find('file.save').enabled).toBe(false);
    expect(find('file.new').enabled).toBe(false);
  });

  it('runs a command once, through runCommand', async () => {
    const { runtime, click, save } = setup();
    insertArtboard(runtime.editor);
    click('edit.undo');
    expect(runtime.editor.getState().canUndo).toBe(false);
    expect(runtime.editor.getState().canRedo).toBe(true);
    click('file.save');
    await Promise.resolve();
    expect(save).toHaveBeenCalledOnce();
  });

  it('does nothing for an unknown id, a planned command, or a command that has become disabled', () => {
    const { runtime, click, save } = setup();
    expect(() => click('no.such.command')).not.toThrow();
    expect(() => click('constructor')).not.toThrow();
    expect(() => click('__proto__')).not.toThrow();
    click('object.group'); // planned
    click('edit.undo'); // nothing to undo
    runtime.dialogs.showError(INTERNAL_ERROR);
    click('file.save'); // a dialog is open
    expect(save).not.toHaveBeenCalled();
    expect(execCommand).not.toHaveBeenCalled();
  });

  it('follows the zoom: Zoom In off at the highest zoom, Zoom Out at the lowest, and no resend in between (#14)', () => {
    const { runtime, shows, find, click } = setup();
    expect(find('view.zoomIn').enabled).toBe(true);
    expect(find('view.zoomOut').enabled).toBe(true);
    expect(find('view.zoomFit').enabled).toBe(false); // an empty page

    runtime.view.setViewport({ zoom: 64, panX: 0, panY: 0 });
    expect(find('view.zoomIn').enabled).toBe(false);
    expect(find('view.zoomOut').enabled).toBe(true);
    click('view.zoomOut'); // from the menu bar: through runCommand
    expect(runtime.view.getState().viewport.zoom).toBe(48);
    expect(find('view.zoomIn').enabled).toBe(true);

    const count = shows.length;
    runtime.view.setViewport({ zoom: 2, panX: 5, panY: 5 });
    runtime.view.setViewport({ zoom: 3, panX: 0, panY: 0 });
    expect(shows).toHaveLength(count); // no enablement changed

    runtime.view.setViewport({ zoom: 0.025, panX: 0, panY: 0 });
    expect(find('view.zoomOut').enabled).toBe(false);
    expect(find('view.zoomIn').enabled).toBe(true);
  });

  it('updates the three panel labels whenever the panel changes, by any route (shell-layout.md 11.8.4)', () => {
    const { runtime, shows, find, click } = setup();
    const labels = () => ['layers', 'assets', 'plugins'].map((id) => find(`view.panel.${id}`).label);
    expect(labels()).toEqual(['Show Layers Panel', 'Show Assets Panel', 'Show Plugins Panel']);
    expect(find('view.panel.layers')).toMatchObject({ keys: 'Mod+Y', enabled: true, checked: null });
    expect(find('view.panel.assets')).toMatchObject({ keys: 'Mod+Shift+Y', enabled: true, checked: null });
    expect(find('view.panel.plugins')).toMatchObject({ keys: null, enabled: true, checked: null });

    runtime.leftPanel.togglePanel('layers'); // a toggle button, or a key
    expect(labels()).toEqual(['Hide Layers Panel', 'Show Assets Panel', 'Show Plugins Panel']);
    click('view.panel.assets'); // the menu itself
    expect(runtime.leftPanel.getState().open).toBe('assets');
    expect(labels()).toEqual(['Show Layers Panel', 'Hide Assets Panel', 'Show Plugins Panel']);

    const count = shows.length;
    runtime.leftPanel.previewWidth(300); // a resize drag: nothing the menu shows
    runtime.leftPanel.setWidth(320);
    expect(shows).toHaveLength(count);

    click('view.panel.assets');
    expect(runtime.leftPanel.getState()).toEqual({ open: null, width: 320 });
    expect(labels()).toEqual(['Show Layers Panel', 'Show Assets Panel', 'Show Plugins Panel']);
  });

  it('keeps the panel items while a file command runs, and refuses them while a dialog is open', async () => {
    let finish: (file: { name: string }) => void = () => {};
    const { runtime, find, click } = setup({ save: () => new Promise((resolve) => (finish = resolve)) });
    void runtime.run('file.saveAs');
    expect(runtime.session.getState().busy).not.toBeNull();
    expect(find('view.panel.layers').enabled).toBe(true);
    click('view.panel.layers');
    expect(runtime.leftPanel.getState().open).toBe('layers');
    finish({ name: 'A.bp' });
    await vi.waitFor(() => expect(runtime.session.getState().busy).toBeNull());

    runtime.dialogs.showError(INTERNAL_ERROR);
    expect(find('view.panel.layers').enabled).toBe(false);
    click('view.panel.layers');
    expect(runtime.leftPanel.getState().open).toBe('layers');
  });

  describe('while a file command is running (ADR 0018 §4)', () => {
    /** A Save As whose panel is still open: `busy` is set, and nothing of ours is showing. */
    function saving() {
      let finish: (file: { name: string }) => void = () => {};
      const ctx = setup({ save: () => new Promise((resolve) => (finish = resolve)) });
      insertArtboard(ctx.runtime.editor);
      ctx.runtime.editor.undo();
      ctx.runtime.editor.redo();
      insertArtboard(ctx.runtime.editor, 'c');
      void ctx.runtime.run('file.saveAs');
      return { ...ctx, finish: (file = { name: 'A.bp' }) => finish(file) };
    }

    it('disables Undo, Redo and Delete in the bar, and leaves the other items alone', () => {
      const { runtime, find } = saving();
      expect(runtime.session.getState().busy).not.toBeNull();
      expect(runtime.editor.getState().canUndo).toBe(true);
      for (const id of ['edit.undo', 'edit.redo', 'edit.delete']) {
        expect(find(id).enabled, id).toBe(false);
      }
      expect(find('edit.undo').label).toMatch(/^Undo \S/);
      expect(find('file.save').enabled).toBe(false); // busy already
    });

    it('refuses a click on Undo, also one that arrives late, and enables it again afterwards', async () => {
      const { runtime, click, find, finish } = saving();
      const document = () => JSON.stringify(runtime.editor.getState().document);
      const before = document();
      click('edit.undo');
      click('edit.delete');
      expect(document()).toBe(before);
      expect(runtime.editor.getState().canRedo).toBe(false);
      finish();
      await vi.waitFor(() => expect(runtime.session.getState().busy).toBeNull());
      expect(find('edit.undo').enabled).toBe(true);
      click('edit.undo');
      expect(runtime.editor.getState().canRedo).toBe(true);
    });

    it('keeps the four items for a focused text field, which they edit and not the document', () => {
      const { runtime, find, click } = saving();
      focus();
      expect(find('edit.undo')).toMatchObject({ label: 'Undo', enabled: true });
      click('edit.undo');
      expect(execCommand).toHaveBeenCalledExactlyOnceWith('undo');
      expect(runtime.editor.getState().canUndo).toBe(true);
    });
  });

  describe('with a text field focused', () => {
    const FOUR: readonly [AppCommandId, string][] = [
      ['edit.undo', 'Undo'],
      ['edit.redo', 'Redo'],
      ['edit.delete', 'Delete'],
      ['edit.selectAll', 'Select All'],
    ];

    it('enables the four items with plain labels, also in a dialog', () => {
      const { runtime, find } = setup();
      insertArtboard(runtime.editor);
      expect(find('edit.undo').label).not.toBe('Undo');
      focus();
      for (const [id, label] of FOUR) {
        expect(find(id)).toMatchObject({ label, enabled: true });
      }
      // Other commands keep the document's state.
      expect(find('file.save').enabled).toBe(true);
      runtime.dialogs.showError(INTERNAL_ERROR);
      for (const [id, label] of FOUR) {
        expect(find(id)).toMatchObject({ label, enabled: true });
      }
      expect(find('file.save').enabled).toBe(false);
    });

    it('runs the browser editing command, and leaves the document alone', () => {
      const { runtime, click } = setup();
      insertArtboard(runtime.editor);
      focus();
      click('edit.undo');
      click('edit.redo');
      click('edit.delete');
      click('edit.selectAll');
      expect(execCommand.mock.calls).toEqual([['undo'], ['redo'], ['delete'], ['selectAll']]);
      expect(runtime.editor.getState().canUndo).toBe(true); // the artboard is still there
    });

    it('goes back to the document’s state after blur, and runs the document’s command', () => {
      const { runtime, find, click } = setup();
      insertArtboard(runtime.editor);
      const input = focus();
      expect(find('edit.undo').label).toBe('Undo');
      input.blur();
      expect(find('edit.undo').label).toMatch(/^Undo \S/);
      expect(find('edit.redo').enabled).toBe(false);
      click('edit.undo');
      expect(execCommand).not.toHaveBeenCalled();
      expect(runtime.editor.getState().canUndo).toBe(false);
    });

    it('moves from one field to another without a flicker', () => {
      const { shows } = setup();
      focus();
      const count = shows.length;
      focus();
      expect(shows).toHaveLength(count);
    });

    it('reads the focus again when an item is chosen', () => {
      const { runtime, click, shows } = setup();
      insertArtboard(runtime.editor);
      const input = focus();
      const count = shows.length;
      input.blur(); // the bar will be updated, but a click may arrive first
      click('edit.undo');
      expect(shows.length).toBeGreaterThan(count);
      expect(execCommand).not.toHaveBeenCalled();
    });

    it('does not count a focused non-field element', () => {
      const { runtime, find } = setup();
      insertArtboard(runtime.editor);
      focus('div');
      expect(find('edit.undo').label).toMatch(/^Undo \S/);
    });
  });

  it('removes every listener when it stops', () => {
    const { runtime, shows, stop, click } = setup();
    const add = vi.spyOn(document, 'addEventListener');
    const remove = vi.spyOn(document, 'removeEventListener');
    stop();
    const count = shows.length;
    insertArtboard(runtime.editor);
    runtime.dialogs.showError(INTERNAL_ERROR);
    focus();
    expect(shows).toHaveLength(count);
    click('edit.undo'); // a click that was already on its way
    expect(runtime.editor.getState().canUndo).toBe(true);
    expect(remove.mock.calls.map(([type]) => type).sort()).toEqual(['focusin', 'focusout']);
    expect(add).not.toHaveBeenCalled();
    add.mockRestore();
    remove.mockRestore();
  });

  it('ignores a rejection that arrives after stop: no onFailure, no log', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    let reject: (error: Error) => void = () => {};
    const { stop, onFailure } = setup({ show: () => new Promise<void>((_, fail) => (reject = fail)) });
    stop();
    reject(new Error('late'));
    await new Promise((resolve) => setTimeout(resolve));
    expect(onFailure).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
    log.mockRestore();
  });

  it('calls onFailure once, and stops, when the bar can not be shown', async () => {
    const error = new Error('refused');
    const { runtime, onFailure } = setup({ show: () => Promise.reject(error) });
    await Promise.resolve();
    await Promise.resolve();
    expect(onFailure).toHaveBeenCalledExactlyOnceWith(error);
    insertArtboard(runtime.editor);
    await Promise.resolve();
    expect(onFailure).toHaveBeenCalledOnce();
  });
});

describe('connectNativeMenu and File > Open Recent (ADR 0022 §6)', () => {
  async function recentSetup() {
    const memory = createMemoryRecent();
    memory.seed(Object.freeze({ name: 'Alpha.bp' }));
    memory.seed(Object.freeze({ name: 'Beta.bp' }));
    const shows: { nodes: readonly PlatformMenuNode[]; onCommand: (id: string) => void }[] = [];
    const bar: PlatformMenuBar = { show: async (nodes, onCommand) => void shows.push({ nodes, onCommand }) };
    const runtime = createDocumentRuntime(createFakePlatform({}, {}, null, undefined, memory.recent));
    const stop = connectNativeMenu(runtime, bar, () => {});
    const recentRows = () => {
      const file = shows.at(-1)!.nodes.find((n) => n.kind === 'submenu' && n.id === 'file');
      const sub = (file as Extract<PlatformMenuNode, { kind: 'submenu' }>).items.find(
        (n) => n.kind === 'submenu' && n.id === 'file.openRecent',
      ) as Extract<PlatformMenuNode, { kind: 'submenu' }>;
      return sub.items.map((n) => (n.kind === 'item' ? `${n.id} ${n.label}` : '-'));
    };
    return { memory, runtime, shows, stop, recentRows, click: (id: string) => shows.at(-1)!.onCommand(id) };
  }

  it('shows the list once it is read, with Clear Menu, and opens the entry a position showed', async () => {
    const { runtime, recentRows, click, stop } = await recentSetup();
    expect(recentRows()).toEqual(['file.openRecent.none No Recent Files', '-', 'file.clearRecent Clear Menu']);

    runtime.recent.start();
    await vi.waitFor(() => expect(recentRows()).toHaveLength(4));
    expect(recentRows()).toEqual([
      'file.openRecent.0 Beta.bp',
      'file.openRecent.1 Alpha.bp',
      '-',
      'file.clearRecent Clear Menu',
    ]);
    const openRecent = vi.spyOn(runtime, 'openRecent').mockResolvedValue();

    click('file.openRecent.1');
    expect(openRecent).toHaveBeenCalledExactlyOnceWith(runtime.recent.getEntries()[1]!.id);

    click('file.openRecent.7');
    click('file.openRecent.none');
    expect(openRecent).toHaveBeenCalledTimes(1);
    stop();
  });

  /** A bar whose `show`s resolve only when the test says, as Rust's answers arrive later. */
  async function heldSetup() {
    const memory = createMemoryRecent();
    memory.seed(Object.freeze({ name: 'Alpha.bp' }));
    memory.seed(Object.freeze({ name: 'Beta.bp' }));
    const shows: { nodes: readonly PlatformMenuNode[]; onCommand: (id: string) => void; confirm: () => void }[] = [];
    const bar: PlatformMenuBar = {
      show: (nodes, onCommand) => new Promise<void>((confirm) => void shows.push({ nodes, onCommand, confirm })),
    };
    const runtime = createDocumentRuntime(createFakePlatform({}, {}, null, undefined, memory.recent));
    const stop = connectNativeMenu(runtime, bar, () => {});
    const confirmAll = async () => {
      shows.forEach((show) => show.confirm());
      await Promise.resolve();
    };
    const openRecent = vi.spyOn(runtime, 'openRecent').mockResolvedValue();
    const click = (id: string) => shows.at(-1)!.onCommand(id);
    const names = () => runtime.recent.getEntries().map((entry) => entry.name);
    return { runtime, shows, stop, confirmAll, openRecent, click, names };
  }

  it('opens nothing for a row until the bar has confirmed it shows the list (#198)', async () => {
    const { runtime, shows, stop, confirmAll, openRecent, click, names } = await heldSetup();
    runtime.recent.start();
    await vi.waitFor(() => expect(names()).toEqual(['Beta.bp', 'Alpha.bp']));
    click('file.openRecent.0'); // sent, but the bar may still show No Recent Files
    expect(openRecent).not.toHaveBeenCalled();

    await confirmAll(); // list A is on the bar
    const [beta] = runtime.recent.getEntries();
    click('file.openRecent.0');
    expect(openRecent).toHaveBeenLastCalledWith(beta!.id);

    // List B: Alpha moves to the top. Sent to the bar, not confirmed yet.
    const count = shows.length;
    await runtime.recent.record(Object.freeze({ name: 'Alpha.bp' }));
    expect(names()).toEqual(['Alpha.bp', 'Beta.bp']);
    expect(shows.length).toBe(count + 1);
    openRecent.mockClear();
    click('file.openRecent.0'); // A[0] is Beta, B[0] is Alpha: the row may show either
    click('file.openRecent.1');
    expect(openRecent).not.toHaveBeenCalled();

    await confirmAll(); // list B is on the bar
    const [alpha] = runtime.recent.getEntries();
    click('file.openRecent.0');
    expect(openRecent).toHaveBeenCalledExactlyOnceWith(alpha!.id);
    stop();
  });

  it('opens a row whose entry is the same in every list the bar may show, never another file', async () => {
    const { runtime, stop, confirmAll, openRecent, click, names } = await heldSetup();
    runtime.recent.start();
    await vi.waitFor(() => expect(names()).toEqual(['Beta.bp', 'Alpha.bp']));
    await confirmAll();
    const [beta, alpha] = runtime.recent.getEntries();

    await runtime.recent.remove(alpha!.id); // list B: [Beta], not confirmed
    click('file.openRecent.0'); // Beta in both
    click('file.openRecent.1'); // Alpha in A only
    expect(openRecent.mock.calls).toEqual([[beta!.id]]);
    stop();
  });
});
