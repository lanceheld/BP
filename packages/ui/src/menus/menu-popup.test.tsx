// @vitest-environment jsdom
// The engine behind both in-app menus (ADR 0019 §2). Its behaviour is covered through its owners (AppMenu.test.tsx,
// CanvasContextMenu.test.tsx); this file tests what is new in the move.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useImperativeHandle, type Ref } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDocumentRuntime, type DocumentRuntime } from '../document/runtime';
import { createFakePlatform } from '../testing/fake-platform';
import { AppMenu } from './AppMenu';
import { MENU_BAR } from './menu-spec';
import { useMenuPopup, type MenuPopup, type MenuPopupOptions, type MenuRequest } from './menu-popup';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function Owner({ popupRef, ...options }: MenuPopupOptions & { popupRef: Ref<MenuPopup> }) {
  const popup = useMenuPopup(options);
  useImperativeHandle(popupRef, () => popup, [popup]);
  return <>{popup.panels}</>;
}

function mountOwner(overrides: Partial<MenuPopupOptions> = {}) {
  const runtime: DocumentRuntime = createDocumentRuntime(createFakePlatform());
  const ref: { current: MenuPopup | null } = { current: null };
  const focusTarget = vi.fn<MenuPopupOptions['focusTarget']>(() => document.querySelector('main'));
  render(
    <>
      <Owner
        popupRef={ref}
        runtime={runtime}
        os="windows"
        host={{ group: 'other', desktop: false }}
        label="Canvas"
        testId="context-menu"
        focusTarget={focusTarget}
        {...overrides}
      />
      <main tabIndex={0} />
    </>,
  );
  return { runtime, popup: () => ref.current as MenuPopup, focusTarget };
}

describe('useMenuPopup', () => {
  it('a right-click on the hamburger panels prevents the browser menu', () => {
    const runtime = createDocumentRuntime(createFakePlatform());
    render(<AppMenu runtime={runtime} os="windows" desktop={false} />);
    fireEvent.click(screen.getByTestId('app-menu-button'), { detail: 1 });
    expect(fireEvent.contextMenu(screen.getByTestId('app-menu-panel-root'))).toBe(false);
    expect(fireEvent.contextMenu(screen.getByTestId('app-menu-item-file'))).toBe(false);
    expect(screen.getByTestId('app-menu-panel-root')).toBeTruthy(); // nothing else happens
  });

  it('uses the test id prefix and label it is given, and places the root with the request', () => {
    const { popup } = mountOwner();
    const place = vi.fn<MenuRequest['place']>(() => ({ left: 30, top: 40, maxHeight: 500 }));
    act(() => popup().show({ entries: MENU_BAR, by: 'pointer', start: null, place }));
    const root = screen.getByTestId('context-menu-panel-root');
    expect(root.getAttribute('aria-label')).toBe('Canvas');
    expect(root.id).toBe(popup().rootId);
    expect(place).toHaveBeenCalledTimes(1);
    expect([root.style.left, root.style.top, root.style.maxHeight]).toEqual(['30px', '40px', '500px']);
    expect(screen.getByTestId('context-menu-item-file')).toBeTruthy();
    expect(popup().isOpen()).toBe(true);
  });

  it('a second show places the root again', () => {
    const { popup } = mountOwner();
    act(() =>
      popup().show({ entries: MENU_BAR, by: 'pointer', start: null, place: () => ({ left: 1, top: 2, maxHeight: 3 }) }),
    );
    act(() =>
      popup().show({ entries: MENU_BAR, by: 'pointer', start: null, place: () => ({ left: 5, top: 6, maxHeight: 7 }) }),
    );
    expect(screen.getByTestId('context-menu-panel-root').style.left).toBe('5px');
  });

  it('close(true) asks for the dismiss target, close(false) moves no focus', () => {
    const { popup, focusTarget } = mountOwner();
    const place = () => ({ left: 0, top: 0, maxHeight: 100 });
    act(() => popup().show({ entries: MENU_BAR, by: 'keyboard', start: 'first', place }));
    act(() => popup().close(false));
    expect(focusTarget).not.toHaveBeenCalled();
    act(() => popup().show({ entries: MENU_BAR, by: 'keyboard', start: 'first', place }));
    act(() => popup().close(true));
    expect(focusTarget).toHaveBeenCalledExactlyOnceWith('dismiss', 'keyboard');
    expect(document.activeElement).toBe(document.querySelector('main'));
    expect(screen.queryByRole('menu')).toBeNull();
  });
});
