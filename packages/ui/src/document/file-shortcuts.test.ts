// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { OsId } from '../shell/platform';
import { listenForFileShortcuts, matchFileShortcut, type FileCommandId } from './file-shortcuts';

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

describe('listenForFileShortcuts', () => {
  let stop = () => {};
  afterEach(() => {
    stop();
    document.body.replaceChildren();
  });

  function listen() {
    const run = vi.fn<(id: FileCommandId) => void>();
    stop = listenForFileShortcuts(window, 'windows', run);
    return run;
  }

  it('runs the command and keeps the browser from saving the page', () => {
    const run = listen();
    const event = press(letter('s'));

    document.body.dispatchEvent(event);

    expect(run).toHaveBeenCalledExactlyOnceWith('file.save');
    expect(event.defaultPrevented).toBe(true);
  });

  it('works from an input, and no component can stop it', () => {
    const run = listen();
    const input = document.body.appendChild(document.createElement('input'));
    input.addEventListener('keydown', (event) => event.stopPropagation());
    const event = press(letter('o'));

    input.dispatchEvent(event);

    expect(run).toHaveBeenCalledExactlyOnceWith('file.open');
    expect(event.defaultPrevented).toBe(true);
  });

  it.each([
    ['a key repeat', { repeat: true }],
    ['IME composition', { isComposing: true }],
  ])('%s runs nothing, but is still prevented', (_label, extra) => {
    const run = listen();
    const event = press(letter('s', extra));

    document.body.dispatchEvent(event);

    expect(run).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(true);
  });

  it('leaves every other key alone, and stops', () => {
    const run = listen();
    const other = press(letter('p'));
    document.body.dispatchEvent(other);
    expect(other.defaultPrevented).toBe(false);

    stop();
    const save = press(letter('s'));
    document.body.dispatchEvent(save);
    expect(save.defaultPrevented).toBe(false);
    expect(run).not.toHaveBeenCalled();
  });
});
