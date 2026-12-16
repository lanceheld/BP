// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakePlatform } from '../testing/fake-platform';
import { DownloadToast, FIRST_TOAST_MS, TOAST_MS } from './DownloadToast';
import { createDocumentRuntime } from './runtime';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function setup(name = 'Landing.bp') {
  const runtime = createDocumentRuntime(
    createFakePlatform({ savesByDownload: () => true, saveFile: async () => Object.freeze({ name }) }),
  );
  render(<DownloadToast runtime={runtime} />);
  const save = () => act(() => runtime.run('file.save'));
  return { runtime, save };
}

const text = () => screen.getByTestId('toast').textContent;
const message = () => screen.getByTestId('toast').firstElementChild as HTMLElement;
const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms));
const FIRST =
  'Downloaded a copy of “Landing.bp”. Your browser saves files as downloads. Look in your Downloads folder.';

describe('DownloadToast', () => {
  it('is a polite live region from the start', () => {
    setup();
    const region = screen.getByRole('status');
    expect(region).toBe(screen.getByTestId('toast'));
    expect(region.getAttribute('aria-live')).toBe('polite');
    expect(region.getAttribute('aria-atomic')).toBe('true');
    expect(region.childElementCount).toBe(0);
  });

  it('explains the first download for 8 seconds, and later ones for 5', async () => {
    const { save } = setup();
    await save();
    expect(text()).toBe(FIRST);
    expect(message().querySelector('bdi')?.textContent).toBe('Landing.bp');
    wait(FIRST_TOAST_MS - 1);
    expect(text()).toBe(FIRST);
    wait(1);
    expect(text()).toBe('');

    await save();
    expect(text()).toBe('Downloaded a copy of “Landing.bp”.');
    wait(TOAST_MS - 1);
    expect(text()).not.toBe('');
    wait(1);
    expect(text()).toBe('');
  });

  it('a new message replaces the old one and has its own time', async () => {
    const { save } = setup();
    await save();
    wait(FIRST_TOAST_MS - 100);
    await save();
    expect(screen.getByTestId('toast').childElementCount).toBe(1);
    wait(200);
    expect(text()).toBe('Downloaded a copy of “Landing.bp”.');
  });

  it('stays while the pointer is over it; a click dismisses it', async () => {
    const { save } = setup();
    await save();
    fireEvent.pointerEnter(message());
    wait(FIRST_TOAST_MS * 2);
    expect(text()).toBe(FIRST);
    fireEvent.pointerLeave(message());
    wait(FIRST_TOAST_MS);
    expect(text()).toBe('');

    await save();
    fireEvent.click(message());
    expect(text()).toBe('');
  });

  it('waits behind a dialog', async () => {
    const { runtime, save } = setup();
    await save();
    act(() => runtime.dialogs.showError({ title: 't', message: 'm', workState: 'w' }));
    wait(FIRST_TOAST_MS * 2);
    expect(text()).toBe(FIRST);

    act(() => runtime.dialogs.answer(runtime.dialogs.getState()?.id as number, 'ok'));
    wait(FIRST_TOAST_MS);
    expect(text()).toBe('');
  });

  it('fades out when the browser animates', async () => {
    const { save } = setup();
    await save();
    const shown = message();
    let finish = () => {};
    const finished = new Promise<void>((resolve) => (finish = resolve));
    Object.assign(shown, { getAnimations: () => [{ finished }] });
    fireEvent.click(shown);
    expect(shown.dataset.leaving).toBe('true');
    expect(text()).toBe(FIRST);
    await act(async () => finish());
    expect(text()).toBe('');
  });

  it('cleans and shortens the name', async () => {
    const { save } = setup(`x${String.fromCodePoint(0x202e)}${'y'.repeat(200)}.bp`);
    await save();
    expect(message().querySelector('bdi')?.textContent).toMatch(/^xy{49}…y{26}\.bp$/);
  });
});

describe('messages', () => {
  it('shows a command message for 5 seconds, and a newer message replaces the older', () => {
    const { runtime } = setup();
    act(() => runtime.showMessage('One.'));
    expect(text()).toBe('One.');
    wait(2000);
    act(() => runtime.showMessage('Two.'));
    expect(text()).toBe('Two.');
    wait(TOAST_MS - 1);
    expect(text()).toBe('Two.');
    wait(1);
    expect(text()).toBe('');
  });

  it('a message does not use up the long first download text, and a download replaces a message', async () => {
    const { runtime, save } = setup();
    act(() => runtime.showMessage('One.'));
    await save();
    expect(text()).toBe(FIRST);
  });
});
