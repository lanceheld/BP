// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { APP_COMMANDS, isPlanned, type AppCommandId } from '../commands/app-commands';
import { shortcutFor } from '../commands/shortcuts';
import type { OsId } from '../shell/platform';
import {
  isTextEntry,
  listenForShortcuts,
  matchEditShortcut,
  matchFileShortcut,
  type EditKeyCommandId,
  type FileCommandId,
} from './file-shortcuts';

type Init = KeyboardEventInit;
const press = (init: Init) =>
  new KeyboardEvent('keydown', { bubbles: true, cancelable: true, composed: true, ...init });
const match = (init: Init, os: OsId = 'windows') => matchFileShortcut(press(init), os);
const letter = (key: string, extra: Init = {}): Init => ({
  key,
  code: `Key${key.toUpperCase()}`,
  ctrlKey: true,
  ...extra,
});

describe('matchFileShortcut', () => {
  it.each<[string, Init, FileCommandId]>([
    ['New', letter('n'), 'file.new'],
    ['Open', letter('o'), 'file.open'],
    ['Save', letter('s'), 'file.save'],
    ['Save As', letter('S', { shiftKey: true }), 'file.saveAs'],
    ['Close', letter('w'), 'file.close'],
  ])('%s', (_label, init, id) => {
    expect(match(init, 'windows')).toBe(id);
    expect(match(init, 'linux')).toBe(id);
    expect(match(init, 'mac')).toBeNull(); // Ctrl isn't Mod there
    const withCommand = { ...init, ctrlKey: false, metaKey: true };
    expect(match(withCommand, 'mac')).toBe(id);
    expect(match(withCommand, 'windows')).toBeNull();
  });

  it.each<[string, Init]>([
    ['no modifier', letter('s', { ctrlKey: false })],
    ['both Ctrl and Meta', letter('s', { metaKey: true })],
    ['AltGr, which reports Ctrl+Alt', letter('s', { altKey: true })],
    ['Shift where it means nothing', letter('N', { shiftKey: true })],
    ['another letter', letter('p')],
    ['a key that is no letter', { key: 'Enter', code: 'Enter', ctrlKey: true }],
    ['the modifier itself', { key: 'Control', code: 'ControlLeft', ctrlKey: true }],
  ])('ignores %s', (_label, init) => {
    expect(match(init)).toBeNull();
    expect(match({ ...init, ctrlKey: init.metaKey ?? false, metaKey: init.ctrlKey ?? false }, 'mac')).toBeNull();
  });

  it('ignores Caps Lock: Shift decides between Save and Save As', () => {
    expect(match(letter('S'))).toBe('file.save');
    expect(match(letter('s', { shiftKey: true }))).toBe('file.saveAs');
  });

  it.each<[string, string, string, FileCommandId | null]>([
    ['AZERTY: the letter counts, not the place', 'w', 'KeyZ', 'file.close'],
    ['AZERTY: Z is where W is on QWERTY', 'z', 'KeyW', null],
    ['Dvorak: S', 's', 'Semicolon', 'file.save'],
    ['Dvorak: O is where S is on QWERTY', 'o', 'KeyS', 'file.open'],
    ['Cyrillic: the key with S', 'ы', 'KeyS', 'file.save'],
    ['Greek: the key with O', 'ο', 'KeyO', 'file.open'],
    ['Azerbaijani: ü is where W is, and there is no W', 'ü', 'KeyW', 'file.close'],
    ["Hebrew: the key with W types '", "'", 'KeyW', 'file.close'],
    ['Dvorak: comma is where W is', ',', 'KeyW', null],
    ['right-handed Dvorak: 8 is where S is', '8', 'KeyS', null],
    ['right-handed Dvorak: 6 is where W is', '6', 'KeyW', null],
    ['left-handed Dvorak: the period is where O is', '.', 'KeyO', null],
    ["BÉPO: ' is where N is", "'", 'KeyN', null],
    ['; counts only on the S key', ';', 'KeyW', null],
  ])('%s', (_label, key, code, id) => {
    expect(match({ key, code, ctrlKey: true })).toBe(id);
  });

  it('Lao: Shift with the key with S types ;', () => {
    expect(match({ key: ';', code: 'KeyS', ctrlKey: true, shiftKey: true })).toBe('file.saveAs');
  });
});

describe('matchEditShortcut', () => {
  const edit = (init: Init, os: OsId = 'windows') => matchEditShortcut(press(init), os);

  it.each<[string, Init, OsId, EditKeyCommandId | null]>([
    ['Undo', letter('z'), 'windows', 'edit.undo'],
    ['Undo on Linux', letter('z'), 'linux', 'edit.undo'],
    ['Redo', letter('Z', { shiftKey: true }), 'windows', 'edit.redo'],
    ['Undo with Cmd', { key: 'z', code: 'KeyZ', metaKey: true }, 'mac', 'edit.undo'],
    ['Redo with Cmd', { key: 'Z', code: 'KeyZ', metaKey: true, shiftKey: true }, 'mac', 'edit.redo'],
    ['Ctrl+Z is not Undo on a Mac', letter('z'), 'mac', null],
    ['Delete', { key: 'Delete', code: 'Delete' }, 'windows', 'edit.delete'],
    ['Delete on Linux', { key: 'Delete', code: 'Delete' }, 'linux', 'edit.delete'],
    ['Backspace on a Mac', { key: 'Backspace', code: 'Backspace' }, 'mac', 'edit.delete'],
    ['Delete is not bound on a Mac', { key: 'Delete', code: 'Delete' }, 'mac', null],
    ['Backspace is not bound on Windows (#12)', { key: 'Backspace', code: 'Backspace' }, 'windows', null],
    ['Ctrl+Y is not bound (#12)', letter('y'), 'windows', null],
    ['Shift+Delete', { key: 'Delete', code: 'Delete', shiftKey: true }, 'windows', null],
    ['Ctrl+Delete', { key: 'Delete', code: 'Delete', ctrlKey: true }, 'windows', null],
    ['Alt+Delete', { key: 'Delete', code: 'Delete', altKey: true }, 'windows', null],
    ['a file shortcut', letter('s'), 'windows', null],
  ])('%s', (_label, init, os, id) => {
    expect(edit(init, os)).toBe(id);
  });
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

  function listen(menuOpen = false, dialogOpen = false) {
    const handlers = {
      file: vi.fn<(id: FileCommandId) => void>(),
      edit: vi.fn<(id: EditKeyCommandId) => void>(),
      menuOpen: () => menuOpen,
      dialogOpen: () => dialogOpen,
    };
    stop = listenForShortcuts(window, 'windows', handlers);
    return handlers;
  }

  it('runs the file command and keeps the browser from saving the page', () => {
    const { file } = listen();
    const event = press(letter('s'));

    document.body.dispatchEvent(event);

    expect(file).toHaveBeenCalledExactlyOnceWith('file.save');
    expect(event.defaultPrevented).toBe(true);
  });

  it('works from an input, and no component can stop it', () => {
    const { file } = listen();
    const input = document.body.appendChild(document.createElement('input'));
    input.addEventListener('keydown', (event) => event.stopPropagation());
    const event = press(letter('o'));

    input.dispatchEvent(event);

    expect(file).toHaveBeenCalledExactlyOnceWith('file.open');
    expect(event.defaultPrevented).toBe(true);
  });

  it.each([
    ['a key repeat', { repeat: true }],
    ['IME composition', { isComposing: true }],
  ])('%s runs nothing, but is still prevented', (_label, extra) => {
    const { file, edit } = listen();
    const save = press(letter('s', extra));
    const undo = press(letter('z', extra));

    document.body.dispatchEvent(save);
    document.body.dispatchEvent(undo);

    expect(file).not.toHaveBeenCalled();
    expect(edit).not.toHaveBeenCalled();
    expect(save.defaultPrevented).toBe(true);
    expect(undo.defaultPrevented).toBe(true);
  });

  it('leaves every other key alone, and stops', () => {
    const { file } = listen();
    const other = press(letter('p'));
    document.body.dispatchEvent(other);
    expect(other.defaultPrevented).toBe(false);

    stop();
    const save = press(letter('s'));
    document.body.dispatchEvent(save);
    expect(save.defaultPrevented).toBe(false);
    expect(file).not.toHaveBeenCalled();
  });

  it.each<[string, Init, EditKeyCommandId]>([
    ['Undo', letter('z'), 'edit.undo'],
    ['Redo', letter('Z', { shiftKey: true }), 'edit.redo'],
    ['Delete', { key: 'Delete', code: 'Delete' }, 'edit.delete'],
  ])('%s runs once and is prevented', (_label, init, id) => {
    const { edit } = listen();
    const event = press(init);

    document.body.dispatchEvent(event);

    expect(edit).toHaveBeenCalledExactlyOnceWith(id);
    expect(event.defaultPrevented).toBe(true);
  });

  it('leaves Undo and Delete to the browser in a text field', () => {
    const { edit } = listen();
    const input = document.body.appendChild(document.createElement('input'));
    const events = [press(letter('z')), press({ key: 'Delete', code: 'Delete' })];

    events.forEach((event) => input.dispatchEvent(event));

    expect(edit).not.toHaveBeenCalled();
    expect(events.map((event) => event.defaultPrevented)).toEqual([false, false]);
  });

  it('leaves Undo to the browser while a dialog is open, and does nothing', () => {
    const { edit } = listen(false, true);
    const event = press(letter('z'));

    document.body.dispatchEvent(event);

    expect(edit).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
  });

  it('with the menu open runs nothing, but still prevents the browser Save', () => {
    const { file, edit } = listen(true);
    const save = press(letter('s'));
    const undo = press(letter('z'));

    document.body.dispatchEvent(save);
    document.body.dispatchEvent(undo);

    expect(file).not.toHaveBeenCalled();
    expect(edit).not.toHaveBeenCalled();
    expect(save.defaultPrevented).toBe(true);
    expect(undo.defaultPrevented).toBe(false);
  });
});

// ADR 0018 §4: on macOS WebKit sends a key to the menu again only if the page did not prevent it, so a built command
// whose key is in the menu must be prevented by the page, or it would run twice.
describe('one key, one run on macOS', () => {
  const eventFor = (keys: string): KeyboardEvent => {
    const parts = keys.split('+');
    const name = parts.pop() as string;
    const key = name.length === 1 ? name.toLowerCase() : name;
    return new KeyboardEvent('keydown', {
      key,
      code: name.length === 1 ? `Key${name}` : name,
      metaKey: parts.includes('Mod'),
      ctrlKey: parts.includes('Ctrl'),
      altKey: parts.includes('Alt'),
      shiftKey: parts.includes('Shift'),
      bubbles: true,
      cancelable: true,
    });
  };
  const built = (Object.keys(APP_COMMANDS) as AppCommandId[]).filter(
    (id) => !isPlanned(APP_COMMANDS[id] as never) && shortcutFor(id, 'mac') !== null,
  );

  it('has built commands with keys to test', () => {
    expect(built).toEqual(expect.arrayContaining(['file.new', 'file.save', 'edit.undo', 'edit.redo', 'edit.delete']));
  });

  it.each(built)('prevents the default of %s outside a text field', (id) => {
    const run = vi.fn<() => void>();
    const stop = listenForShortcuts(window, 'mac', {
      file: run,
      edit: run,
      menuOpen: () => false,
      dialogOpen: () => false,
    });
    const event = eventFor(shortcutFor(id, 'mac') as string);
    document.body.dispatchEvent(event);
    stop();
    expect(event.defaultPrevented).toBe(true);
    expect(run).toHaveBeenCalledOnce();
  });

  it.each(['edit.undo', 'edit.redo', 'edit.delete'] as const)(
    'leaves %s to the menu in a text field, which runs the browser’s own command',
    (id) => {
      const stop = listenForShortcuts(window, 'mac', {
        file: vi.fn<() => void>(),
        edit: vi.fn<() => void>(),
        menuOpen: () => false,
        dialogOpen: () => false,
      });
      const input = document.createElement('input');
      document.body.append(input);
      const event = eventFor(shortcutFor(id, 'mac') as string);
      input.dispatchEvent(event);
      stop();
      input.remove();
      expect(event.defaultPrevented).toBe(false);
    },
  );
});
