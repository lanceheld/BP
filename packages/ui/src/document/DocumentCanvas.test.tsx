// @vitest-environment jsdom
import type { CanvasKit, Renderer } from '@bp/render';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createFakePlatform } from '../testing/fake-platform';
import { insertArtboard } from '../testing/insert-artboard';
import { DocumentCanvas } from './DocumentCanvas';
import { createDocumentRuntime } from './runtime';

vi.mock('@bp/render', async (original) => ({
  ...(await original<typeof import('@bp/render')>()),
  loadChromeFont: () => new Promise<ArrayBuffer>(() => {}),
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('DocumentCanvas', () => {
  it('draws the editor’s selection, and an edit that keeps it does not set it again', async () => {
    const runtime = createDocumentRuntime(createFakePlatform());
    const renderer = {
      setDocument: vi.fn<(...args: unknown[]) => void>(),
      setViewport: vi.fn<(...args: unknown[]) => void>(),
      resize: vi.fn<(...args: unknown[]) => void>(),
      setChromeFont: vi.fn<(...args: unknown[]) => void>(),
      dispose: vi.fn<(...args: unknown[]) => void>(),
      setOverlayState: vi.fn<(...args: unknown[]) => void>(),
    };
    render(
      <DocumentCanvas
        runtime={runtime}
        load={() => Promise.resolve({} as CanvasKit)}
        createRenderer={() => renderer as unknown as Renderer}
      />,
    );
    await act(async () => {});
    expect(renderer.setOverlayState).toHaveBeenLastCalledWith({ selection: [], hoverId: null });
    act(() => insertArtboard(runtime.editor, 'a'));
    act(() => insertArtboard(runtime.editor, 'b', 'Other'));
    act(() => runtime.editor.setSelection({ ids: ['a'] }));
    expect(renderer.setOverlayState).toHaveBeenLastCalledWith({ selection: ['a'], hoverId: null });
    renderer.setOverlayState.mockClear();
    act(() => void runtime.editor.dispatch('node.move', { ids: ['b'], dx: 5, dy: 0 }));
    expect(renderer.setDocument).toHaveBeenLastCalledWith(runtime.editor.getState().document, expect.any(String));
    expect(runtime.editor.getState().selection.ids).toEqual(['a']);
    expect(renderer.setOverlayState).not.toHaveBeenCalled();
  });
});
