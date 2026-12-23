// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { StrictMode, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PlatformContext } from '../platform/context';
import { createFakePlatform } from '../testing/fake-platform';
import { installModalDialog } from '../testing/modal-dialog';
import { DocumentDialogs } from './DocumentDialogs';
import { createDocumentRuntime } from './runtime';

let uninstall = () => {};
beforeEach(() => {
  uninstall = installModalDialog();
});
afterEach(() => {
  cleanup();
  uninstall();
  window.history.replaceState(null, '', '/');
});

function setup({ os = 'windows', byDownload = false, strict = false, kind = 'web' as 'web' | 'tauri' } = {}) {
  window.history.replaceState(null, '', `/?os=${os}&home=0`);
  const platform = { ...createFakePlatform({ savesByDownload: () => byDownload }), kind };
  const runtime = createDocumentRuntime(platform);
  const wrap = (children: ReactNode) => {
    const tree = <PlatformContext.Provider value={platform}>{children}</PlatformContext.Provider>;
    return strict ? <StrictMode>{tree}</StrictMode> : tree;
  };
  const page = (
    <>
      <main tabIndex={0} />
      <DocumentDialogs runtime={runtime} />
    </>
  );
  const view = render(wrap(page));
  const { dialogs } = runtime;
  const ask = (name = 'Landing.bp', before: 'new' | 'open' | 'close' = 'close') => {
    let prompt!: ReturnType<typeof dialogs.unsavedChanges>;
    act(() => {
      prompt = dialogs.unsavedChanges({ name, before });
    });
    return prompt;
  };
  const askRevert = () => {
    let prompt!: Promise<boolean>;
    act(() => {
      prompt = dialogs.confirmRevert({ name: 'Landing.bp' });
    });
    return prompt;
  };
  const showError = () =>
    act(() => dialogs.showError({ title: 'Can’t open the file', message: 'Message.', workState: 'State.' }));
  return { ...view, dialogs, ask, askRevert, showError, again: () => view.rerender(wrap(page)), wrap };
}

const dialog = () => screen.getByRole('alertdialog') as HTMLDialogElement;
const buttons = () =>
  within(dialog())
    .getAllByRole('button')
    .map((b) => b.dataset.testid);
const focused = () => (document.activeElement as HTMLElement).dataset.testid;
const escape = () => {
  const event = new Event('cancel', { cancelable: true });
  act(() => void dialog().dispatchEvent(event));
  return event;
};
/** Lets queued `close` events arrive. */
const tasks = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 5))));

describe('unsaved changes', () => {
  it('asks about the document by name, as an alert dialog with a title and description', () => {
    const { ask } = setup();
    void ask('Landing.bp', 'open');

    expect(dialog().dataset.testid).toBe('unsaved-dialog');
    expect(dialog().open).toBe(true);
    const text = (attribute: string) => document.getElementById(dialog().getAttribute(attribute) ?? '')?.textContent;
    expect(text('aria-labelledby')).toBe('Save your changes?');
    expect(text('aria-describedby')).toBe(
      '“Landing.bp” has changes that haven’t been saved. If you don’t save them, they will be lost.' +
        'Blank Page will then open the file you chose.',
    );
    expect(dialog().querySelector('bdi')?.textContent).toBe('Landing.bp');
  });

  it.each([
    ['new', 'Blank Page will then create a new document.'],
    ['close', 'Blank Page will then close this document.'],
  ] as const)('says what follows before %s', (before, line) => {
    const { ask } = setup();
    void ask('Landing.bp', before);
    expect(dialog().textContent).toContain(line);
  });

  it('says the window closes on the desktop, and only before close', () => {
    const { ask } = setup({ kind: 'tauri' });
    void ask('Landing.bp', 'close');
    expect(dialog().textContent).toContain('Blank Page will then close.');
    expect(dialog().textContent).not.toContain('close this document');
  });

  it('keeps the other lines on the desktop', () => {
    const { ask } = setup({ kind: 'tauri' });
    void ask('Landing.bp', 'new');
    expect(dialog().textContent).toContain('Blank Page will then create a new document.');
  });

  it.each([
    ['unsaved-save', 'save'],
    ['unsaved-discard', 'discard'],
    ['unsaved-cancel', 'cancel'],
  ])('%s answers %s and closes', async (id, answer) => {
    const { ask } = setup();
    const prompt = ask();

    fireEvent.click(screen.getByTestId(id));

    expect(await prompt).toBe(answer);
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('orders the buttons by platform and focuses Save', () => {
    void setup({ os: 'mac' }).ask();
    expect(buttons()).toEqual(['unsaved-discard', 'unsaved-cancel', 'unsaved-save']);
    expect(screen.getByTestId('unsaved-discard').dataset.apart).toBe('true');
    expect(focused()).toBe('unsaved-save');
    cleanup();

    for (const os of ['windows', 'linux']) {
      void setup({ os }).ask();
      expect(buttons()).toEqual(['unsaved-save', 'unsaved-discard', 'unsaved-cancel']);
      expect(screen.getByTestId('unsaved-discard').dataset.apart).toBeUndefined();
      expect(focused()).toBe('unsaved-save');
      cleanup();
    }
  });

  it('never says "save" for a download', () => {
    void setup({ byDownload: true }).ask();
    expect(screen.getByTestId('unsaved-save').textContent).toBe('Download a copy');
    expect(dialog().textContent).toContain('Your browser can’t save over files');
    cleanup();

    void setup().ask();
    expect(screen.getByTestId('unsaved-save').textContent).toBe('Save');
    expect(dialog().textContent).not.toContain('Your browser');
  });

  it('cleans and shortens the name, and shows it as text', () => {
    const { ask } = setup();
    void ask(`<b>x</b>${String.fromCodePoint(0x202e)}${'y'.repeat(200)}.bp`);
    const name = dialog().querySelector('bdi');
    expect(name?.children).toHaveLength(0);
    expect(name?.textContent).toMatch(/^<b>x<\/b>y+…y+\.bp$/);
    expect(name?.textContent).toHaveLength(80);
  });
});

describe('revert', () => {
  it.each([
    ['revert-confirm', true],
    ['revert-cancel', false],
  ])('%s answers %s', async (id, answer) => {
    const prompt = setup().askRevert();
    expect(dialog().textContent).toContain('since it was last saved.');

    fireEvent.click(screen.getByTestId(id));

    expect(await prompt).toBe(answer);
  });

  it('focuses Cancel, wherever it is', () => {
    void setup({ os: 'mac' }).askRevert();
    expect(buttons()).toEqual(['revert-cancel', 'revert-confirm']);
    expect(focused()).toBe('revert-cancel');
    cleanup();

    void setup().askRevert();
    expect(buttons()).toEqual(['revert-confirm', 'revert-cancel']);
    expect(focused()).toBe('revert-cancel');
  });
});

describe('error', () => {
  it('shows the message and the state of the work; OK closes it', () => {
    const { showError, dialogs } = setup();
    showError();

    expect(screen.getByTestId('error-dialog')).toBe(dialog());
    expect(screen.getByTestId('error-dialog-title').textContent).toBe('Can’t open the file');
    expect(screen.getByTestId('error-dialog-message').textContent).toBe('Message.');
    expect(screen.getByTestId('error-dialog-state').textContent).toBe('State.');
    expect(focused()).toBe('error-dialog-ok');

    fireEvent.click(screen.getByTestId('error-dialog-ok'));
    expect(dialogs.getState()).toBeNull();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.queryByTestId('error-dialog-recent')).toBeNull();
  });

  it('adds the note as a third paragraph when an Open Recent entry was removed', () => {
    const { dialogs } = setup();
    act(() =>
      dialogs.showError({
        title: 'Can’t open the file',
        message: 'Message.',
        workState: 'State.',
        note: 'It has been removed from Open Recent.',
      }),
    );

    const paragraphs = [...dialog().querySelectorAll('.bp-dialog-body p')].map((p) => p.getAttribute('data-testid'));
    expect(paragraphs).toEqual(['error-dialog-message', 'error-dialog-state', 'error-dialog-recent']);
    expect(screen.getByTestId('error-dialog-recent').textContent).toBe('It has been removed from Open Recent.');
  });
});

describe('closing', () => {
  it('Escape is Cancel, or OK for an error; the browser does not close the dialog itself', async () => {
    const { ask, askRevert, showError, dialogs } = setup();
    const unsaved = ask();
    expect(escape().defaultPrevented).toBe(true);
    expect(await unsaved).toBe('cancel');

    const revert = askRevert();
    escape();
    expect(await revert).toBe(false);

    showError();
    escape();
    expect(dialogs.getState()).toBeNull();
  });

  it('a close without a cancel event is Cancel', async () => {
    const prompt = setup().ask();

    dialog().close(); // what Chromium does on a second Escape
    await tasks();

    expect(await prompt).toBe('cancel');
  });

  it('gives the focus back, or to the canvas area when what had it is gone', () => {
    const { ask } = setup();
    const opener = document.body.appendChild(document.createElement('button'));
    opener.focus();
    void ask();
    fireEvent.click(screen.getByTestId('unsaved-cancel'));
    expect(document.activeElement).toBe(opener);

    void ask();
    opener.remove();
    fireEvent.click(screen.getByTestId('unsaved-cancel'));
    expect(document.activeElement).toBe(screen.getByRole('main'));
  });

  it('an unmounted prompt stays pending, and shows again', async () => {
    const { ask, rerender, again, wrap, dialogs } = setup();
    const prompt = ask();
    const request = dialogs.getState();

    rerender(wrap(null));
    await tasks();
    expect(dialogs.getState()).toBe(request);
    expect(screen.queryByRole('alertdialog')).toBeNull();

    again();
    expect(dialog().open).toBe(true);
    fireEvent.click(screen.getByTestId('unsaved-save'));
    expect(await prompt).toBe('save');
  });

  it('StrictMode opens it twice, and its late close event answers nothing', async () => {
    const { ask, dialogs } = setup({ strict: true });
    const prompt = ask();
    const request = dialogs.getState();

    await tasks();

    expect(dialogs.getState()).toBe(request);
    expect(dialog().open).toBe(true);
    fireEvent.click(screen.getByTestId('unsaved-discard'));
    expect(await prompt).toBe('discard');
  });
});

describe('a key that was held when the dialog opened', () => {
  const save = () => screen.getByTestId('unsaved-save');

  it.each(['Enter', ' '])('%s repeating on a button is consumed', (key) => {
    void setup().ask();
    expect(fireEvent.keyDown(save(), { key, repeat: true })).toBe(false);
    expect(fireEvent.keyDown(screen.getByTestId('unsaved-discard'), { key, repeat: true })).toBe(false);
  });

  it('Space released in the dialog does not press the button, unless it was pressed there', () => {
    void setup().ask();
    fireEvent.keyDown(save(), { key: ' ', repeat: true });
    expect(fireEvent.keyUp(save(), { key: ' ' })).toBe(false);

    expect(fireEvent.keyDown(save(), { key: ' ' })).toBe(true);
    expect(fireEvent.keyUp(save(), { key: ' ' })).toBe(true);
    expect(fireEvent.keyUp(save(), { key: ' ' })).toBe(false);
  });

  it('a fresh Enter, and other keys that repeat, are left to the browser', () => {
    void setup().ask();
    expect(fireEvent.keyDown(save(), { key: 'Enter' })).toBe(true);
    expect(fireEvent.keyDown(save(), { key: 'Tab', repeat: true })).toBe(true);
  });

  it('covers the error dialog that follows a failed Save', () => {
    setup().showError();
    expect(fireEvent.keyDown(screen.getByTestId('error-dialog-ok'), { key: 'Enter', repeat: true })).toBe(false);
  });
});

describe('restore prompt', () => {
  const askRecover = (s: ReturnType<typeof setup>, name: string | null = 'Landing.bp') => {
    let answer!: ReturnType<typeof s.dialogs.recover>;
    act(() => {
      answer = s.dialogs.recover({ name, savedAt: Date.now() - 5 * 60_000 });
    });
    return answer;
  };
  const describedBy = () => document.getElementById(dialog().getAttribute('aria-describedby') ?? '') as HTMLElement;

  it('names the document and the time, with Restore focused', () => {
    const s = setup();
    void askRecover(s);

    expect(dialog().dataset.testid).toBe('recovery-dialog');
    expect(document.getElementById(dialog().getAttribute('aria-labelledby') ?? '')?.textContent).toBe(
      'Restore your unsaved work?',
    );
    expect([...describedBy().querySelectorAll('p')].map((p) => p.textContent)).toEqual([
      '“Landing.bp” had unsaved changes when Blank Page last closed or reloaded. A recovery copy was made 5 minutes ago.',
      'If you discard it, the recovery copy is deleted for good. Files you saved aren’t changed.',
    ]);
    const time = screen.getByTestId('recovery-time');
    expect(time.tagName).toBe('TIME');
    expect(Number.isNaN(Date.parse(time.getAttribute('datetime') ?? ''))).toBe(false);
    expect(describedBy().querySelector('bdi')?.textContent).toBe('Landing.bp');
    expect(focused()).toBe('recovery-restore');
  });

  it('cleans the untrusted name, and calls a never-saved copy Untitled', () => {
    const s = setup();
    void askRecover(s, 'a\u202Egpj.bp');
    expect(describedBy().querySelector('bdi')?.textContent).toBe('agpj.bp');
    act(() => s.dialogs.answer(s.dialogs.getState()?.id as number, 'restore'));

    void askRecover(s, null);
    expect(describedBy().querySelector('bdi')?.textContent).toBe('Untitled');
  });

  it.each([
    ['windows', ['recovery-restore', 'recovery-discard']],
    ['linux', ['recovery-restore', 'recovery-discard']],
    ['mac', ['recovery-discard', 'recovery-restore']],
  ])('orders the buttons for %s', (os, order) => {
    const s = setup({ os });
    void askRecover(s);
    expect(buttons()).toEqual(order);
    expect(screen.getByTestId('recovery-discard').dataset.apart).toBe(os === 'mac' ? 'true' : undefined);
    expect(screen.getByTestId('recovery-discard').dataset.look).toBe('danger');
  });

  it.each([
    ['recovery-restore', 'restore'],
    ['recovery-discard', 'discard'],
  ])('%s answers %s', async (testId, expected) => {
    const answer = askRecover(setup());
    act(() => void fireEvent.click(screen.getByTestId(testId)));
    await expect(answer).resolves.toBe(expected);
    expect(screen.queryByTestId('recovery-dialog')).toBeNull();
  });

  it('Escape restores', async () => {
    const answer = askRecover(setup());
    expect(escape().defaultPrevented).toBe(true);
    await expect(answer).resolves.toBe('restore');
  });

  it('restores when the browser closes it on its own', async () => {
    const answer = askRecover(setup({ strict: true }));
    await tasks();
    expect(screen.getByTestId('recovery-dialog')).toBeTruthy();
    act(() => dialog().close());
    await tasks();
    await expect(answer).resolves.toBe('restore');
  });
});
