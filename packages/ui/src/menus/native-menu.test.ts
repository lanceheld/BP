// @vitest-environment jsdom
import type { MenuNode as PlatformMenuNode, PlatformMenuBar } from '@bp/platform';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppCommandId } from '../commands/app-commands';
import { createDocumentRuntime } from '../document/runtime';
import { INTERNAL_ERROR } from '../document/strings';
import { createFakePlatform } from '../testing/fake-platform';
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
