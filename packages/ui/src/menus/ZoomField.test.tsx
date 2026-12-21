// @vitest-environment jsdom
import { act, cleanup, createEvent, fireEvent, render, screen } from '@testing-library/react';
import { documentToScreen } from '@bp/render';
import { useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { listenForShortcuts } from '../commands/shortcut-listener';
import { createDocumentRuntime, type DocumentRuntime } from '../document/runtime';
import type { OsId } from '../shell/platform';
import { createFakePlatform } from '../testing/fake-platform';
import { installModalDialog } from '../testing/modal-dialog';
import { ZoomMenu } from './ZoomMenu';

const field = () => screen.getByTestId<HTMLInputElement>('zoom-readout-input');
const button = () => screen.getByTestId('zoom-menu-button');
const main = () => screen.getByRole('main');
const zoom = () => runtime.view.getState().viewport.zoom;
const setZoom = (value: number) => act(() => runtime.view.setViewport({ zoom: value, panX: 0, panY: 0 }));
const focus = () => act(() => field().focus());
const type = (text: string) => fireEvent.change(field(), { target: { value: text } });
const press = (key: string, init: KeyboardEventInit = {}) => fireEvent.keyDown(field(), { key, ...init });
/** Focus moves elsewhere in the page. */
const leave = () => act(() => button().focus());
const selected = () => [field().selectionStart, field().selectionEnd];
const all = () => [0, field().value.length];

let runtime: DocumentRuntime;

function Harness({ os }: { os: OsId }) {
  const ref = useRef<HTMLElement>(null);
  return (
    <>
      <ZoomMenu runtime={runtime} os={os} desktop={false} />
      <main ref={ref} tabIndex={0} aria-label="Canvas" />
    </>
  );
}

function mount(os: OsId = 'windows') {
  runtime = createDocumentRuntime(createFakePlatform());
  runtime.view.setSize({ width: 1000, height: 600 });
  return render(<Harness os={os} />);
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('the field', () => {
  it('is a text box named Zoom that shows the live zoom, before the caret button, in one box', () => {
    mount();
    expect(screen.getByRole('textbox', { name: 'Zoom' })).toBe(field());
    expect(field().getAttribute('type')).toBe('text');
    expect(field().getAttribute('inputmode')).toBe('decimal');
    expect(field().getAttribute('maxlength')).toBe('8');
    expect(field().getAttribute('autocomplete')).toBe('off');
    expect(field().getAttribute('autocorrect')).toBe('off');
    expect(field().getAttribute('spellcheck')).toBe('false');
    expect(field().readOnly).toBe(false);
    const box = screen.getByTestId('zoom-readout');
    expect([...box.children]).toEqual([field(), button()]);
    expect(box.hasAttribute('role')).toBe(false);
    expect(box.hasAttribute('tabindex')).toBe(false);
    expect(field().value).toBe('100%');
    setZoom(2 / 3);
    expect(field().value).toBe('67%');
    expect(button().getAttribute('aria-label')).toBe('Zoom menu, 67%');
  });

  it('selects all on focus, and the release of that first press keeps the selection', () => {
    mount();
    fireEvent.mouseDown(field());
    focus();
    expect(selected()).toEqual(all());
    field().setSelectionRange(2, 2); // where the browser would put the caret on release
    expect(fireEvent.mouseUp(field())).toBe(false);
    expect(selected()).toEqual(all());
    // A later click places the caret as usual.
    fireEvent.mouseDown(field());
    field().setSelectionRange(2, 2);
    expect(fireEvent.mouseUp(field())).toBe(true);
    expect(selected()).toEqual([2, 2]);
  });
});

describe('Enter and Escape', () => {
  it('Enter applies about the canvas center and focuses the canvas area', () => {
    mount();
    focus();
    type('150');
    press('Enter');
    const { viewport } = runtime.view.getState();
    expect(viewport.zoom).toBe(1.5);
    expect(documentToScreen(viewport, { x: 500, y: 300 })).toEqual({ x: 500, y: 300 });
    expect(document.activeElement).toBe(main());
    expect(field().value).toBe('150%');
  });

  it('shows the applied zoom in the display format, keeping the typed value', () => {
    mount();
    focus();
    type('33,5');
    press('Enter');
    expect(zoom()).toBeCloseTo(0.335, 12);
    expect(field().value).toBe('34%');
  });

  it.each([
    ['1', 0.025, '2.5%'],
    ['9999', 64, '6400%'],
  ])('clamps %s', (text, value, shown) => {
    mount();
    focus();
    type(text);
    press('Enter');
    expect(zoom()).toBe(value);
    expect(field().value).toBe(shown);
  });

  it.each(['', 'abc', '0', '1,600'])('Enter on %j reverts, without an error', (text) => {
    mount();
    setZoom(2);
    focus();
    type(text);
    press('Enter');
    expect(zoom()).toBe(2);
    expect(field().value).toBe('200%');
    expect(field().hasAttribute('aria-invalid')).toBe(false);
    expect(document.activeElement).toBe(main());
  });

  it('Escape reverts, focuses the canvas area, applies nothing and goes no further', () => {
    mount();
    const outside = vi.fn<() => void>();
    window.addEventListener('keydown', outside);
    focus();
    type('200');
    expect(press('Escape')).toBe(false);
    window.removeEventListener('keydown', outside);
    expect(outside).not.toHaveBeenCalled();
    expect(zoom()).toBe(1);
    expect(field().value).toBe('100%');
    expect(document.activeElement).toBe(main());
  });

  it('ignores Enter as a key repeat or during IME composition', () => {
    mount();
    focus();
    type('150');
    press('Enter', { repeat: true });
    press('Enter', { isComposing: true });
    expect(zoom()).toBe(1);
    expect(field().value).toBe('150');
    expect(document.activeElement).toBe(field());
  });

  it('leaves the arrows, Alt+Down, Home, End and Tab to the browser', () => {
    mount();
    focus();
    for (const key of ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'Tab']) {
      expect(press(key)).toBe(true);
    }
    expect(press('ArrowDown', { altKey: true })).toBe(true);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(zoom()).toBe(1);
  });
});

describe('leaving the field', () => {
  it('applies a valid edit, and focus stays where it went', () => {
    mount();
    focus();
    type('50');
    leave();
    expect(zoom()).toBe(0.5);
    expect(document.activeElement).toBe(button());
    expect(field().value).toBe('50%');
  });

  it('reverts an invalid one', () => {
    mount();
    focus();
    type('abc');
    leave();
    expect(zoom()).toBe(1);
    expect(field().value).toBe('100%');
  });

  it.each<[string, () => void]>([
    ['Enter', () => void press('Enter')],
    ['a blur', leave],
  ])('keeps the exact zoom on %s of an unedited field, also after typing its own text back', (_label, finish) => {
    mount();
    setZoom(2 / 3);
    focus();
    finish();
    expect(zoom()).toBe(2 / 3);
    focus();
    type('6');
    type('67%');
    finish();
    expect(zoom()).toBe(2 / 3);
  });

  it('keeps the draft and applies nothing while the window is away, and selects nothing on return', () => {
    mount();
    focus();
    type('150');
    field().setSelectionRange(3, 3);
    fireEvent.blur(field()); // the field is still the active element
    expect(zoom()).toBe(1);
    expect(field().value).toBe('150');
    fireEvent.focus(field());
    expect(selected()).toEqual([3, 3]);
    press('Enter');
    expect(zoom()).toBe(1.5);
    focus(); // a new focus selects all again
    expect(selected()).toEqual(all());
  });

  it('a modal dialog reverts it', () => {
    const restore = installModalDialog();
    mount();
    focus();
    type('150');
    act(() => runtime.dialogs.showError({ title: 't', message: 'm', workState: 'w' }));
    leave(); // the dialog takes focus
    expect(zoom()).toBe(1);
    expect(field().value).toBe('100%');
    restore();
  });
});

describe('a zoom from elsewhere while the field has focus', () => {
  it('updates an unedited field and keeps it selected', () => {
    mount();
    focus();
    setZoom(16);
    expect(field().value).toBe('1600%');
    expect(selected()).toEqual(all());
  });

  it('leaves an edited one; applying goes over the new zoom', () => {
    mount();
    focus();
    type('150');
    setZoom(4);
    expect(field().value).toBe('150');
    press('Enter');
    expect(zoom()).toBe(1.5);
  });

  it('leaves an edited one; Escape reverts to the new zoom', () => {
    mount();
    focus();
    type('150');
    setZoom(4);
    press('Escape');
    expect(zoom()).toBe(4);
    expect(field().value).toBe('400%');
  });
});

describe('keys in the field', () => {
  it.each<[OsId, KeyboardEventInit]>([
    ['windows', { ctrlKey: true }],
    ['mac', { metaKey: true }],
  ])('%s: the UI zoom keys are prevented and run nothing', (os, modifier) => {
    mount(os);
    const run = vi.fn<() => boolean>(() => true);
    const stop = listenForShortcuts(window, { os, run, menuOpen: () => false, dialogOpen: () => false });
    focus();
    for (const [key, code] of [
      ['=', 'Equal'],
      ['+', 'Equal'],
      ['-', 'Minus'],
      ['0', 'Digit0'],
    ] as const) {
      const event = createEvent.keyDown(field(), { key, code, ...modifier });
      fireEvent(field(), event);
      expect(event.defaultPrevented).toBe(true);
    }
    expect(run).not.toHaveBeenCalled();
    // Editing keys and Space are the browser's.
    for (const key of ['a', 'c', 'v', 'x', 'z']) {
      expect(press(key, modifier)).toBe(true);
    }
    expect(press(' ', { code: 'Space' })).toBe(true);
    expect(press('Delete')).toBe(true);
    stop();
  });

  it('a file command runs, and neither applies nor discards the typed text', () => {
    mount();
    const run = vi.fn<(id: string) => boolean>(() => true);
    const stop = listenForShortcuts(window, { os: 'windows', run, menuOpen: () => false, dialogOpen: () => false });
    focus();
    type('150');
    press('s', { code: 'KeyS', ctrlKey: true });
    expect(run).toHaveBeenCalledWith('file.save');
    expect(field().value).toBe('150');
    expect(zoom()).toBe(1);
    stop();
  });
});

describe('with the dropdown', () => {
  it('the caret applies the typed level first, so the menu shows it checked', () => {
    mount();
    focus();
    type('200');
    act(() => button().focus());
    fireEvent.click(button(), { detail: 1 });
    expect(zoom()).toBe(2);
    expect(screen.getByTestId('zoom-menu-item-view.zoom200').getAttribute('aria-checked')).toBe('true');
  });

  it('a press on the field while it is open only closes it', () => {
    mount();
    fireEvent.click(button(), { detail: 1 });
    expect(fireEvent.pointerDown(field())).toBe(false);
    fireEvent.click(field(), { detail: 1 });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).not.toBe(field());
  });
});
