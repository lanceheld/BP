// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { keydown, usKeyInit } from '../testing/key-events';
import { appCommand, isPlanned, type AppCommandId } from './app-commands';
import { bindings, createMatcher, eventToKeys, parseKeymap } from './keymap';
import {
  isTextEntry,
  KEY_PASSTHROUGH,
  listenForShortcuts,
  type KeyDispatch,
  type ShortcutListenerOptions,
} from './shortcut-listener';

type Init = KeyboardEventInit;
const letter = (key: string, extra: Init = {}): Init => ({
  key,
  code: `Key${key.toUpperCase()}`,
  ctrlKey: true,
  ...extra,
});

describe('isTextEntry', () => {
  it.each(['input', 'textarea', 'select'])('%s', (tag) => {
    expect(isTextEntry(document.createElement(tag))).toBe(true);
  });

  it('contenteditable, role=textbox, and what is inside them', () => {
    const editable = document.createElement('div');
    editable.setAttribute('contenteditable', 'true');
    const inner = editable.appendChild(document.createElement('span'));
    const textbox = document.createElement('div');
    textbox.setAttribute('role', 'textbox');
    expect([editable, inner, textbox].map(isTextEntry)).toEqual([true, true, true]);
  });

  it('nothing else', () => {
    const off = document.createElement('div');
    off.setAttribute('contenteditable', 'false');
    expect(
      [document.createElement('div'), off, document.createElement('button'), null, window].map(isTextEntry),
    ).toEqual([false, false, false, false, false]);
  });
});

describe('listenForShortcuts', () => {
  let stop = () => {};
  afterEach(() => {
    stop();
    document.body.replaceChildren();
  });

  function listen(menuOpen = false, dialogOpen = false, extra: Partial<ShortcutListenerOptions> = {}) {
    const run = vi.fn<(id: AppCommandId) => boolean>(() => true);
    const log: KeyDispatch[] = [];
    stop = listenForShortcuts(window, {
      os: 'windows',
      run,
      menuOpen: () => menuOpen,
      dialogOpen: () => dialogOpen,
      onDispatch: (dispatch) => log.push(dispatch),
      ...extra,
    });
    return { run, log };
  }

  it('runs the file command and keeps the browser from saving the page', () => {
    const { run, log } = listen();
    const event = keydown(letter('s'));

    document.body.dispatchEvent(event);

    expect(run).toHaveBeenCalledExactlyOnceWith('file.save');
    expect(event.defaultPrevented).toBe(true);
    expect(log).toEqual([{ id: 'file.save', keys: 'Mod+S', outcome: 'ran' }]);
  });

  it('works from an input, and no component can stop it', () => {
    const { run } = listen();
    const input = document.body.appendChild(document.createElement('input'));
    input.addEventListener('keydown', (event) => event.stopPropagation());
    const event = keydown(letter('o'));

    input.dispatchEvent(event);

    expect(run).toHaveBeenCalledExactlyOnceWith('file.open');
    expect(event.defaultPrevented).toBe(true);
  });

  it.each([
    ['a key repeat', { repeat: true }],
    ['IME composition', { isComposing: true }],
  ])('%s runs nothing, but is still prevented', (_label, extra) => {
    const { run, log } = listen();
    const save = keydown(letter('s', extra));
    const undo = keydown(letter('z', extra));
    const tool = keydown({ key: 'v', code: 'KeyV', ...extra });

    document.body.dispatchEvent(save);
    document.body.dispatchEvent(undo);
    document.body.dispatchEvent(tool);

    expect(run).not.toHaveBeenCalled();
    expect(log).toEqual([]);
    expect([save, undo, tool].map((event) => event.defaultPrevented)).toEqual([true, true, true]);
  });

  it('leaves every unbound key alone, and stops', () => {
    const { run } = listen();
    const other = keydown(letter('p'));
    document.body.dispatchEvent(other);
    expect(other.defaultPrevented).toBe(false);

    stop();
    const save = keydown(letter('s'));
    document.body.dispatchEvent(save);
    expect(save.defaultPrevented).toBe(false);
    expect(run).not.toHaveBeenCalled();
  });

  it.each<[string, Init, AppCommandId]>([
    ['Undo', letter('z'), 'edit.undo'],
    ['Redo', letter('Z', { shiftKey: true }), 'edit.redo'],
    ['Delete', { key: 'Delete', code: 'Delete' }, 'edit.delete'],
    ['Backspace, the second key of Delete', { key: 'Backspace', code: 'Backspace' }, 'edit.delete'],
  ])('%s runs once and is prevented', (_label, init, id) => {
    const { run, log } = listen();
    const event = keydown(init);

    document.body.dispatchEvent(event);

    expect(run).toHaveBeenCalledExactlyOnceWith(id);
    expect(event.defaultPrevented).toBe(true);
    expect(log.map((entry) => [entry.id, entry.outcome])).toEqual([[id, 'ran']]);
  });

  it('logs a disabled command, and still prevents its key', () => {
    const refuse = vi.fn<(id: AppCommandId) => boolean>(() => false);
    const { log } = listen(false, false, { run: refuse });
    const event = keydown(letter('z'));

    document.body.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
    expect(refuse).toHaveBeenCalledExactlyOnceWith('edit.undo');
    expect(log).toEqual([{ id: 'edit.undo', keys: 'Mod+Z', outcome: 'disabled' }]);
  });

  it('leaves Undo and Delete to the browser in a text field, and logs nothing', () => {
    const { run, log } = listen();
    const input = document.body.appendChild(document.createElement('input'));
    const events = [keydown(letter('z')), keydown({ key: 'Delete', code: 'Delete' })];

    events.forEach((event) => input.dispatchEvent(event));

    expect(run).not.toHaveBeenCalled();
    expect(events.map((event) => event.defaultPrevented)).toEqual([false, false]);
    expect(log).toEqual([]);
  });

  it('leaves Undo to the browser while a dialog is open, and does nothing', () => {
    const { run } = listen(false, true);
    const event = keydown(letter('z'));

    document.body.dispatchEvent(event);

    expect(run).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
  });

  it('tries a file command while a dialog is open: runCommand refuses it', () => {
    const run = vi.fn<(id: AppCommandId) => boolean>(() => false);
    const { log } = listen(false, true, { run });
    const event = keydown(letter('s'));

    document.body.dispatchEvent(event);

    expect(run).toHaveBeenCalledExactlyOnceWith('file.save');
    expect(event.defaultPrevented).toBe(true);
    expect(log).toEqual([{ id: 'file.save', keys: 'Mod+S', outcome: 'disabled' }]);
  });

  it('with the menu open runs nothing, but still prevents the browser Save', () => {
    const { run, log } = listen(true);
    const save = keydown(letter('s'));
    const undo = keydown(letter('z'));
    const tool = keydown({ key: 'v', code: 'KeyV' });

    [save, undo, tool].forEach((event) => document.body.dispatchEvent(event));

    expect(run).not.toHaveBeenCalled();
    expect(log).toEqual([]);
    expect([save, undo, tool].map((event) => event.defaultPrevented)).toEqual([true, false, false]);
  });

  it('prevents a planned command’s key, logs it and runs nothing', () => {
    const { run, log } = listen();
    const group = keydown(letter('g'));
    const tool = keydown({ key: 'v', code: 'KeyV' });
    const grid = keydown(letter("'", { code: 'Quote' }));

    [group, tool, grid].forEach((event) => document.body.dispatchEvent(event));

    expect(run).not.toHaveBeenCalled();
    expect([group, tool, grid].map((event) => event.defaultPrevented)).toEqual([true, true, true]);
    expect(log).toEqual([
      { id: 'object.group', keys: 'Mod+G', outcome: 'planned' },
      { id: 'tool.select', keys: 'V', outcome: 'planned' },
      { id: 'view.squareGrid', keys: 'Mod+Quote', outcome: 'planned' },
    ]);
  });

  it.each([
    ['Cut', 'x', 'edit.cut'],
    ['Copy', 'c', 'edit.copy'],
    ['Paste', 'v', 'edit.paste'],
  ] as const)('leaves %s to the browser and logs it as passed through', (_label, key, id) => {
    const { run, log } = listen();
    const event = keydown(letter(key));

    document.body.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(false);
    expect(run).not.toHaveBeenCalled();
    expect(log).toEqual([{ id, keys: `Mod+${key.toUpperCase()}`, outcome: 'passthrough' }]);
  });

  it.each([
    ['an input', 'input'],
    ['a textarea', 'textarea'],
  ])('lets a tool key type its letter in %s, and logs nothing', (_label, tag) => {
    const { run, log } = listen();
    const field = document.body.appendChild(document.createElement(tag));
    const events = ['v', 'r', 'e', 'y', 'l', 'p', 't', 'a', 'z'].map((key) =>
      keydown({ key, code: `Key${key.toUpperCase()}` }),
    );

    events.forEach((event) => field.dispatchEvent(event));

    expect(events.filter((event) => event.defaultPrevented)).toEqual([]);
    expect(run).not.toHaveBeenCalled();
    expect(log).toEqual([]);
  });

  describe.each(['windows', 'mac'] as const)('the panel keys on %s (#12, slice 12b)', (os) => {
    const mod = os === 'mac' ? { metaKey: true } : { ctrlKey: true };
    const y = (extra: Init = {}): Init => ({ key: extra.shiftKey ? 'Y' : 'y', code: 'KeyY', ...mod, ...extra });

    it('runs Layers on Mod+Y and Assets on Mod+Shift+Y, and logs `ran`', () => {
      const { run, log } = listen(false, false, { os });
      const layers = keydown(y());
      const assets = keydown(y({ shiftKey: true }));

      document.body.dispatchEvent(layers);
      document.body.dispatchEvent(assets);

      expect(run.mock.calls).toEqual([['view.panel.layers'], ['view.panel.assets']]);
      expect([layers.defaultPrevented, assets.defaultPrevented]).toEqual([true, true]);
      expect(log).toEqual([
        { id: 'view.panel.layers', keys: 'Mod+Y', outcome: 'ran' },
        { id: 'view.panel.assets', keys: 'Mod+Shift+Y', outcome: 'ran' },
      ]);
    });

    it.each(['input', 'textarea'])('leaves them to a focused %s: neither run nor prevented', (tag) => {
      const { run, log } = listen(false, false, { os });
      const field = document.body.appendChild(document.createElement(tag));
      field.focus();
      const events = [keydown(y()), keydown(y({ shiftKey: true }))];

      events.forEach((event) => field.dispatchEvent(event));

      expect(events.map((event) => event.defaultPrevented)).toEqual([false, false]);
      expect(run).not.toHaveBeenCalled();
      expect(log).toEqual([]);
    });

    it('runs once while held: a repeat runs nothing, but is still prevented', () => {
      const { run } = listen(false, false, { os });
      const held = [false, true, true].map((repeat) => keydown(y({ repeat })));

      held.forEach((event) => document.body.dispatchEvent(event));

      expect(run.mock.calls).toEqual([['view.panel.layers']]);
      expect(held.map((event) => event.defaultPrevented)).toEqual([true, true, true]);
    });

    it('runs nothing with a menu or a dialog open', () => {
      for (const [menu, dialog] of [
        [true, false],
        [false, true],
      ] as const) {
        const { run, log } = listen(menu, dialog, { os });
        const event = keydown(y());
        document.body.dispatchEvent(event);
        expect(run).not.toHaveBeenCalled();
        expect(event.defaultPrevented).toBe(false);
        expect(log).toEqual([]);
        stop();
      }
    });
  });

  it('runs a binding with `repeat` on every repeat', () => {
    const list = parseKeymap({ 'edit.undo': { keys: ['ArrowLeft'], repeat: true }, 'edit.redo': 'ArrowRight' }, 'win');
    const find = createMatcher(list);
    const { run } = listen(false, false, {
      match: (event) => {
        const keys = eventToKeys(event, 'windows');
        return keys === null ? null : find(keys, 'app');
      },
    });
    const held = [false, true, true].map((repeat) => keydown({ key: 'ArrowLeft', code: 'ArrowLeft', repeat }));
    const other = [false, true].map((repeat) => keydown({ key: 'ArrowRight', code: 'ArrowRight', repeat }));

    [...held, ...other].forEach((event) => document.body.dispatchEvent(event));

    expect(run.mock.calls).toEqual([['edit.undo'], ['edit.undo'], ['edit.undo'], ['edit.redo']]);
    expect([...held, ...other].map((event) => event.defaultPrevented)).toEqual([true, true, true, true, true]);
  });

  // The file path and the general path decide whether a key runs by the same rule (`runsNow`). Bind a file command and
  // another command alike, with and without `repeat`, and press each key as a first press, a repeat and an IME key.
  describe.each([false, true])('a file key and another key agree on whether to run (repeat %s)', (repeat) => {
    const entry = (key: string) => (repeat ? { keys: [key] as [string], repeat: true as const } : key);
    const list = parseKeymap({ 'file.save': entry('ArrowUp'), 'edit.undo': entry('ArrowDown') }, 'win');
    const find = createMatcher(list);
    const match: ShortcutListenerOptions['match'] = (event) => {
      const keys = eventToKeys(event, 'windows');
      return keys === null ? null : find(keys, 'app');
    };

    it.each<[string, Init]>([
      ['a first press', {}],
      ['a key repeat', { repeat: true }],
      ['IME composition', { isComposing: true }],
    ])('%s', (_label, extra) => {
      const { run } = listen(false, false, { match });
      const file = keydown({ key: 'ArrowUp', code: 'ArrowUp', ...extra });
      const other = keydown({ key: 'ArrowDown', code: 'ArrowDown', ...extra });

      document.body.dispatchEvent(file);
      document.body.dispatchEvent(other);

      const ran = (id: AppCommandId) => run.mock.calls.some(([called]) => called === id);
      const expected = !extra.isComposing && (!extra.repeat || repeat);
      expect([ran('file.save'), ran('edit.undo')]).toEqual([expected, expected]);
      expect([file.defaultPrevented, other.defaultPrevented]).toEqual([true, true]);
    });
  });

  it('works without onDispatch', () => {
    const run = vi.fn<(id: AppCommandId) => boolean>(() => true);
    stop = listenForShortcuts(window, { os: 'windows', run, menuOpen: () => false, dialogOpen: () => false });
    document.body.dispatchEvent(keydown(letter('z')));
    document.body.dispatchEvent(keydown(letter('c')));
    expect(run).toHaveBeenCalledExactlyOnceWith('edit.undo');
  });
});

// ADR 0018 §4, amended by ADR 0020 §6: on macOS WebKit sends a key to the menu again only if the page did not prevent
// it, so the page prevents every key it owns: each binding outside text entry, except the clipboard keys.
describe('one key, one run on macOS', () => {
  const owned = bindings('mac').filter((binding) => !KEY_PASSTHROUGH.has(binding.id));

  it('has built and planned bindings to test, and leaves out only the clipboard keys', () => {
    expect(owned.map((b) => b.id)).toEqual(
      expect.arrayContaining(['file.new', 'file.save', 'edit.undo', 'edit.redo', 'edit.delete', 'tool.select']),
    );
    expect(bindings('mac').length - owned.length).toBe(3);
  });

  it.each(owned.map((binding) => [binding.keys, binding] as const))(
    'prevents %s outside a text field, and runs it once if built',
    (_keys, binding) => {
      const run = vi.fn<(id: AppCommandId) => boolean>(() => true);
      const log: KeyDispatch[] = [];
      const stop = listenForShortcuts(window, {
        os: 'mac',
        run,
        menuOpen: () => false,
        dialogOpen: () => false,
        onDispatch: (dispatch) => log.push(dispatch),
      });
      const event = keydown(usKeyInit(binding.keys, 'mac'));
      document.body.dispatchEvent(event);
      stop();
      const planned = isPlanned(appCommand(binding.id));
      expect(event.defaultPrevented).toBe(true);
      expect(run).toHaveBeenCalledTimes(planned ? 0 : 1);
      expect(log).toEqual([{ id: binding.id, keys: binding.keys, outcome: planned ? 'planned' : 'ran' }]);
    },
  );

  it.each(['Mod+Z', 'Mod+Shift+Z', 'Backspace', 'Delete'] as const)(
    'leaves %s to the menu in a text field, which runs the browser’s own command',
    (keys) => {
      const stop = listenForShortcuts(window, {
        os: 'mac',
        run: vi.fn<(id: AppCommandId) => boolean>(() => true),
        menuOpen: () => false,
        dialogOpen: () => false,
      });
      const input = document.createElement('input');
      document.body.append(input);
      const event = keydown(usKeyInit(keys, 'mac'));
      input.dispatchEvent(event);
      stop();
      input.remove();
      expect(event.defaultPrevented).toBe(false);
    },
  );
});
