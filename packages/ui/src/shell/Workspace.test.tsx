// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { PlatformMenuBar } from '@bp/platform';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { createViewStore } from '../canvas/viewStore';
import { Workspace } from './Workspace';
import { createFakePlatform } from '../testing/fake-platform';

afterEach(() => {
  cleanup();
  window.history.replaceState(null, '', '/');
});

const withOs = (os: string) => window.history.replaceState(null, '', `/?os=${os}&home=0`);

const TEST_IDS = [
  'workspace',
  'app-bar',
  'mode-tabs',
  'mode-tab-design',
  'mode-tab-prototype',
  'mode-tab-share',
  'doc-title',
  'zoom-readout',
  'zoom-readout-input',
  'zoom-menu-button',
  'preview-button',
  'mobile-preview-button',
  'toolbar',
  'left-panel',
  'toolbar-column',
  'panel-toggles',
  'panel-toggle-assets',
  'panel-toggle-layers',
  'panel-toggle-plugins',
  'canvas-area',
  'inspector',
  'inspector-empty',
];

const selected = () =>
  screen
    .getAllByRole('tab')
    .filter((t) => t.getAttribute('aria-selected') === 'true')
    .map((t) => t.textContent);

describe('Workspace', () => {
  it('renders every landmark test id', () => {
    render(<Workspace />);
    for (const id of TEST_IDS) {
      expect(screen.queryByTestId(id) !== null).toBe(true);
    }
  });

  it('exposes the expected roles and labels', () => {
    render(<Workspace />);
    expect(screen.getAllByRole('banner')).toHaveLength(1);
    expect(screen.getAllByRole('main')).toHaveLength(1);
    expect(screen.getByRole('main').getAttribute('aria-label')).toBe('Canvas');
    expect(screen.getByRole('main').getAttribute('aria-keyshortcuts')).toBe('Shift+F10 ContextMenu');
    expect(screen.getByRole('toolbar', { name: 'Tools' }).getAttribute('aria-orientation')).toBe('vertical');
    expect(screen.getByRole('complementary', { name: 'Properties' })).toBe(screen.getByTestId('inspector'));
    const left = screen.getByTestId('left-panel');
    expect(left.hasAttribute('hidden')).toBe(true);
    expect(left.getAttribute('aria-label')).toBe('Panels');
    expect(screen.getByRole('tablist', { name: 'Mode' })).toBe(screen.getByTestId('mode-tabs'));
    expect(screen.getAllByRole('tab')).toHaveLength(3);
  });

  it('shows the default document name and zoom', () => {
    render(<Workspace />);
    expect(screen.getByTestId('doc-title').textContent).toBe('Untitled');
    expect(screen.getByTestId('doc-title').getAttribute('aria-label')).toBe('Document name');
    expect(screen.getByTestId<HTMLInputElement>('zoom-readout-input').value).toBe('100%');
  });

  describe('document name', () => {
    const title = () => screen.getByTestId('doc-title');
    const parts = () => [...title().children].map((child) => `${child.className}:${child.textContent}`);

    it('is a labeled group with the name and its extension apart', () => {
      render(<Workspace documentName="Landing.BP" />);
      expect(screen.getByRole('group', { name: 'Document name' })).toBe(title());
      expect(title().dataset.edited).toBe('false');
      expect(title().title).toBe('Landing.BP');
      expect(parts()).toEqual(['bp-doc-stem:Landing', 'bp-doc-ext:.BP']);
      expect([...title().children].every((child) => child.tagName === 'BDI')).toBe(true);
    });

    it.each([
      ['windows', '*'],
      ['linux', '*'],
      ['mac', ''], // drawn as a dot
    ])('marks an edited document on %s', (os, marker) => {
      withOs(os);
      render(<Workspace documentName="Landing.bp" edited />);
      expect(title().dataset.edited).toBe('true');
      expect(title().title).toBe('Landing.bp (edited)');
      expect(parts()).toEqual([
        'bp-doc-stem:Landing',
        'bp-doc-ext:.bp',
        `bp-doc-marker:${marker}`,
        'bp-visually-hidden:, edited',
      ]);
      expect(screen.getByTestId('doc-edited-marker').getAttribute('aria-hidden')).toBe('true');
    });

    it('shows a cleaned-up name', () => {
      const override = String.fromCodePoint(0x202e);
      render(<Workspace documentName={`x${override}pb.exe`} />);
      expect(title().textContent).toBe('xpb.exe');
      expect(title().title).toBe('xpb.exe');
    });
  });

  it('selects Design by default and switches on click', () => {
    render(<Workspace />);
    expect(selected()).toEqual(['Design']);
    fireEvent.click(screen.getByTestId('mode-tab-share'));
    expect(screen.getByTestId('mode-tab-share').getAttribute('aria-selected')).toBe('true');
    expect(screen.getByTestId('mode-tab-design').getAttribute('aria-selected')).toBe('false');
  });

  it('uses a roving tabindex', () => {
    render(<Workspace />);
    expect(screen.getByTestId('mode-tab-design').tabIndex).toBe(0);
    expect(screen.getByTestId('mode-tab-prototype').tabIndex).toBe(-1);
    fireEvent.click(screen.getByTestId('mode-tab-prototype'));
    expect(screen.getByTestId('mode-tab-prototype').tabIndex).toBe(0);
    expect(screen.getByTestId('mode-tab-design').tabIndex).toBe(-1);
  });

  it('moves selection and focus with arrow, Home and End keys, with wraparound', () => {
    render(<Workspace />);
    const key = (id: string, k: string) => fireEvent.keyDown(screen.getByTestId(id), { key: k });
    key('mode-tab-design', 'ArrowRight');
    expect(selected()).toEqual(['Prototype']);
    expect(document.activeElement).toBe(screen.getByTestId('mode-tab-prototype'));
    key('mode-tab-prototype', 'End');
    expect(selected()).toEqual(['Share']);
    key('mode-tab-share', 'ArrowRight');
    expect(selected()).toEqual(['Design']);
    key('mode-tab-design', 'ArrowLeft');
    expect(selected()).toEqual(['Share']);
    key('mode-tab-share', 'Home');
    expect(selected()).toEqual(['Design']);
    expect(document.activeElement).toBe(screen.getByTestId('mode-tab-design'));
    key('mode-tab-design', 'a');
    expect(selected()).toEqual(['Design']);
  });

  it('renders an aria-hidden svg icon in each wired button and keeps the names', () => {
    render(<Workspace />);
    const wired: [string, string, string][] = [
      ['zoom-menu-button', 'chevron-down', 'Zoom menu, 100%'],
      ['preview-button', 'cmd-preview', 'Preview'],
      ['mobile-preview-button', 'cmd-preview-device', 'Preview on device'],
      ['panel-toggle-assets', 'panel-assets', 'Assets'],
      ['panel-toggle-layers', 'panel-layers', 'Layers'],
      ['panel-toggle-plugins', 'panel-plugins', 'Plugins'],
    ];
    for (const [testId, icon, name] of wired) {
      const button = screen.getByTestId(testId);
      const svg = button.querySelector('svg');
      expect(svg?.getAttribute('data-icon')).toBe(icon);
      expect(svg?.getAttribute('aria-hidden')).toBe('true');
      expect(svg?.getAttribute('focusable')).toBe('false');
      expect(button.querySelectorAll('svg')).toHaveLength(1);
      expect(button.getAttribute('aria-label')).toBe(name);
      expect(screen.getByRole('button', { name })).toBe(button);
    }
    for (const id of ['assets', 'layers', 'plugins']) {
      expect(screen.getByTestId(`panel-toggle-${id}`).getAttribute('title')).toBeTruthy();
      expect(screen.getByTestId(`panel-toggle-${id}`).textContent).toBe('');
    }
  });

  it('keeps the zoom, preview and device preview buttons inert', () => {
    render(<Workspace />);
    const buttons: [string, string][] = [
      ['zoom-menu-button', 'Zoom menu, 100%'],
      ['preview-button', 'Preview'],
      ['mobile-preview-button', 'Preview on device'],
    ];
    for (const [id, label] of buttons) {
      const button = screen.getByTestId(id);
      expect(button.getAttribute('aria-label')).toBe(label);
      expect(button.getAttribute('aria-disabled')).toBe('true');
      expect(button.hasAttribute('disabled')).toBe(false);
      fireEvent.click(button);
    }
    expect(selected()).toEqual(['Design']);
    const field = screen.getByRole<HTMLInputElement>('textbox', { name: 'Zoom' });
    expect(field).toBe(screen.getByTestId('zoom-readout-input'));
    expect(field.readOnly).toBe(true);
    expect(field.getAttribute('aria-disabled')).toBe('true');
    expect(field.value).toBe('100%');
  });

  it('shows the live zoom in the readout and its name (#14; canvas-navigation.md section 3)', () => {
    const view = createViewStore();
    render(<Workspace view={view} />);
    const field = screen.getByTestId<HTMLInputElement>('zoom-readout-input');
    const button = screen.getByTestId('zoom-menu-button');
    act(() => view.setViewport({ zoom: 2 / 3, panX: 0, panY: 0 }));
    expect(field.value).toBe('67%');
    expect(button.getAttribute('aria-label')).toBe('Zoom menu, 67%');
    act(() => view.setViewport({ zoom: 0.025, panX: 0, panY: 0 }));
    expect(field.value).toBe('2.5%');
    expect(button.getAttribute('aria-label')).toBe('Zoom menu, 2.5%');
    expect(button.getAttribute('aria-disabled')).toBe('true');
    expect(field.getAttribute('aria-disabled')).toBe('true');
  });

  it('shows the empty inspector state', () => {
    render(<Workspace />);
    const empty = within(screen.getByTestId('inspector')).getByTestId('inspector-empty');
    expect(empty.textContent).toContain('No selection');
    expect(empty.textContent).toContain('Select an object to see its properties.');
  });

  it('hosts the canvas inside the canvas area', () => {
    render(<App platform={createFakePlatform()} load={() => new Promise(() => {})} />);
    const canvas = within(screen.getByTestId('canvas-area')).getByTestId('canvas');
    expect(canvas.tagName).toBe('CANVAS');
    expect(canvas.getAttribute('aria-label')).toBe('Design canvas');
  });

  describe('app bar platform variant', () => {
    const app = (kind: 'web' | 'tauri' = 'web') => (
      <App platform={{ ...createFakePlatform(), kind }} load={() => new Promise(() => {})} />
    );

    it.each(['windows', 'linux', 'mac'])('shows the menu button on the web on %s, before the tabs', (os) => {
      withOs(os);
      render(app());
      expect(screen.getByTestId('workspace').getAttribute('data-os')).toBe(os);
      const button = screen.getByTestId('app-menu-button');
      expect(button.tagName).toBe('BUTTON');
      expect(button.getAttribute('type')).toBe('button');
      expect(button.getAttribute('aria-label')).toBe('Menu');
      expect(button.getAttribute('title')).toBe('Menu');
      expect(button.getAttribute('aria-haspopup')).toBe('menu');
      expect(button.getAttribute('aria-expanded')).toBe('false');
      expect(button.hasAttribute('aria-disabled')).toBe(false);
      expect(button.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
      expect(screen.getByTestId('mode-tabs').contains(button)).toBe(false);
      expect(screen.getAllByRole('tab')).toHaveLength(3);
      expect(button.nextElementSibling).toBe(screen.getByTestId('mode-tabs'));
    });

    it.each(['windows', 'linux'])('shows it on the desktop app on %s', (os) => {
      withOs(os);
      render(app('tauri'));
      expect(screen.getByTestId('app-menu-button')).toBeTruthy();
    });

    describe('with a native menu bar (ADR 0018 §7)', () => {
      const withBar = (show: PlatformMenuBar['show'], kind: 'web' | 'tauri' = 'tauri') => (
        <App platform={{ ...createFakePlatform(), kind, menuBar: { show } }} load={() => new Promise(() => {})} />
      );
      const shown = () => vi.fn<PlatformMenuBar['show']>(async () => {});

      it('is not rendered on mac, and the bar is shown', () => {
        withOs('mac');
        const show = shown();
        render(withBar(show));
        expect(screen.getByTestId('workspace').getAttribute('data-os')).toBe('mac');
        expect(screen.queryByTestId('app-menu-button')).toBeNull();
        expect(screen.getAllByRole('tab')).toHaveLength(3);
        expect(show).toHaveBeenCalledOnce();
      });

      it.each(['windows', 'linux'])('is rendered on %s, which does not use it', (os) => {
        withOs(os);
        const show = shown();
        render(withBar(show));
        expect(screen.getByTestId('app-menu-button')).toBeTruthy();
        expect(show).not.toHaveBeenCalled();
      });

      it('is rendered on mac when there is no bar, as in a browser', () => {
        withOs('mac');
        render(app('tauri'));
        expect(screen.getByTestId('app-menu-button')).toBeTruthy();
        cleanup();
        render(app('web'));
        expect(screen.getByTestId('app-menu-button')).toBeTruthy();
      });

      it('shows the hamburger and logs when the bar can not be shown', async () => {
        withOs('mac');
        const log = vi.spyOn(console, 'error').mockImplementation(() => {});
        render(withBar(() => Promise.reject(new Error('refused'))));
        expect(await screen.findByTestId('app-menu-button')).toBeTruthy();
        expect(log).toHaveBeenCalledOnce();
        log.mockRestore();
      });
    });

    it('renders no button in a bare Workspace', () => {
      render(<Workspace />);
      expect(screen.queryByTestId('app-menu-button')).toBeNull();
    });

    it('ignores an invalid override and falls back to detection', () => {
      withOs('beos');
      render(<Workspace />);
      expect(['windows', 'mac', 'linux']).toContain(screen.getByTestId('workspace').getAttribute('data-os'));
    });
  });
});
