import { describe, expect, it, vi } from 'vitest';
import { createDialogController, type DialogAnswer } from './dialogs';

const ERROR = { title: 'Title', message: 'Message.', workState: 'State.' };
const idOf = (dialogs: ReturnType<typeof createDialogController>) => dialogs.getState()?.id as number;

describe('createDialogController', () => {
  it('starts with no dialog', () => {
    expect(createDialogController().getState()).toBeNull();
  });

  it('shows a frozen, stable request and tells subscribers', () => {
    const dialogs = createDialogController();
    const listener = vi.fn<() => void>();
    const stop = dialogs.subscribe(listener);

    void dialogs.unsavedChanges({ name: 'Landing.bp', before: 'open' });

    const request = dialogs.getState();
    expect(request).toEqual({ id: expect.any(Number), kind: 'unsaved', name: 'Landing.bp', before: 'open' });
    expect(Object.isFrozen(request)).toBe(true);
    expect(dialogs.getState()).toBe(request);
    expect(listener).toHaveBeenCalledTimes(1);

    dialogs.answer(idOf(dialogs), 'cancel');
    expect(listener).toHaveBeenCalledTimes(2);
    stop();
    dialogs.showError(ERROR);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it.each<[DialogAnswer, string]>([
    ['save', 'save'],
    ['discard', 'discard'],
    ['cancel', 'cancel'],
    ['ok', 'cancel'], // not one of its answers: the one that loses nothing
  ])('unsaved changes: %s gives %s', async (answer, expected) => {
    const dialogs = createDialogController();
    const prompt = dialogs.unsavedChanges({ name: 'a', before: 'new' });

    dialogs.answer(idOf(dialogs), answer);

    expect(dialogs.getState()).toBeNull();
    expect(await prompt).toBe(expected);
  });

  it.each<[DialogAnswer, boolean]>([
    ['revert', true],
    ['cancel', false],
    ['save', false],
  ])('revert: %s gives %s', async (answer, expected) => {
    const dialogs = createDialogController();
    const prompt = dialogs.confirmRevert({ name: 'a' });
    expect(dialogs.getState()).toMatchObject({ kind: 'revert', name: 'a' });

    dialogs.answer(idOf(dialogs), answer);

    expect(await prompt).toBe(expected);
  });

  it('error: OK closes it', () => {
    const dialogs = createDialogController();
    dialogs.showError(ERROR);
    expect(dialogs.getState()).toMatchObject({ kind: 'error', ...ERROR });

    dialogs.answer(idOf(dialogs), 'ok');

    expect(dialogs.getState()).toBeNull();
  });

  it('has already closed when the promise continues', async () => {
    const dialogs = createDialogController();
    const after = dialogs.unsavedChanges({ name: 'a', before: 'new' }).then(() => dialogs.getState());

    dialogs.answer(idOf(dialogs), 'save');

    expect(await after).toBeNull();
  });

  it('ignores an old id, also when another dialog is showing', async () => {
    const dialogs = createDialogController();
    const first = dialogs.unsavedChanges({ name: 'a', before: 'new' });
    const old = idOf(dialogs);
    dialogs.answer(old, 'save');
    dialogs.answer(old, 'discard');
    expect(await first).toBe('save');

    const second = dialogs.confirmRevert({ name: 'a' });
    dialogs.answer(old, 'revert');
    expect(dialogs.getState()).toMatchObject({ kind: 'revert' });
    dialogs.answer(idOf(dialogs), 'cancel');
    expect(await second).toBe(false);
  });

  it('throws on a second request, and keeps the first', async () => {
    const dialogs = createDialogController();
    const first = dialogs.unsavedChanges({ name: 'a', before: 'new' });
    const request = dialogs.getState();

    expect(() => dialogs.unsavedChanges({ name: 'b', before: 'new' })).toThrow(/already open/);
    expect(() => dialogs.confirmRevert({ name: 'b' })).toThrow(/already open/);
    expect(() => dialogs.showError(ERROR)).toThrow(/already open/);

    expect(dialogs.getState()).toBe(request);
    dialogs.answer(idOf(dialogs), 'save');
    expect(await first).toBe('save');
  });
});

describe('the shortcuts window', () => {
  it('is one request, closed by any answer', () => {
    const dialogs = createDialogController();
    dialogs.showShortcuts();
    const request = dialogs.getState();
    expect(request).toMatchObject({ kind: 'shortcuts' });
    expect(Object.isFrozen(request)).toBe(true);
    expect(() => dialogs.showShortcuts()).toThrow('already open');

    dialogs.answer(request?.id ?? 0, 'ok');
    expect(dialogs.getState()).toBeNull();
  });
});
