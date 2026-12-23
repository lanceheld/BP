// @vitest-environment jsdom
// The selector convention of CONTRIBUTING.md ("Test ids"), checked on the real shell surfaces (#62): all chrome has a
// `data-testid`, every test id follows the naming rule, and no two elements on screen share one.
import { createNode } from '@bp/model';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import type { CanvasHandle } from './canvas/CanvasView';
import { createDocumentRuntime, type DocumentRuntime } from './document/runtime';
import { CanvasContextMenu } from './menus/CanvasContextMenu';
import { Workspace } from './shell/Workspace';
import { createFakePlatform } from './testing/fake-platform';
import { insertArtboard } from './testing/insert-artboard';
import { createMemoryRecent } from './testing/memory-recent';
import { installModalDialog } from './testing/modal-dialog';

const runtimes = vi.hoisted((): DocumentRuntime[] => []);
vi.mock('./document/runtime', async (original) => {
  const actual = await original<typeof import('./document/runtime')>();
  return {
    ...actual,
    createDocumentRuntime: (...args: Parameters<typeof actual.createDocumentRuntime>) => {
      const runtime = actual.createDocumentRuntime(...args);
      runtimes.push(runtime);
      return runtime;
    },
  };
});

/** Controls, and the bars, panels, menus and dialogs that hold them. */
const CHROME = [
  'button',
  'input',
  'select',
  'textarea',
  'summary',
  'a[href]',
  '[tabindex]',
  '[contenteditable]',
  '[role=button]',
  '[role=checkbox]',
  '[role=combobox]',
  '[role=menuitem]',
  '[role=menuitemcheckbox]',
  '[role=menuitemradio]',
  '[role=option]',
  '[role=radio]',
  '[role=slider]',
  '[role=switch]',
  '[role=tab]',
  '[role=textbox]',
  'header',
  'main',
  'aside',
  'form',
  'dialog',
  '[role=menu]',
  '[role=tablist]',
  '[role=toolbar]',
].join(',');

const KEBAB = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
/** The test ids that end in a command or menu id, spelled as the code spells it. */
const KEYED = /^((app-menu|context-menu|zoom-menu)-(item|panel)|shortcuts-row)-[a-z][a-zA-Z0-9]*(\.[a-zA-Z0-9]+)*$/;
const followsNamingRule = (testId: string): boolean => KEBAB.test(testId) || KEYED.test(testId);

/** Test ids that two elements may share. None so far; say why next to any that is added. */
const SHARED: ReadonlySet<string> = new Set();

/** A `<div onClick>` matches no selector above; React keeps its props on the element. */
function hasClickHandler(element: Element): boolean {
  const key = Object.keys(element).find((name) => name.startsWith('__reactProps$'));
  const props = key === undefined ? undefined : (element as unknown as Record<string, object>)[key];
  return props !== undefined && ('onClick' in props || 'onDoubleClick' in props);
}

function describeElement(element: Element): string {
  const labelledBy = element.getAttribute('aria-labelledby');
  const name =
    element.getAttribute('aria-label') ??
    (labelledBy === null ? null : document.getElementById(labelledBy)?.textContent) ??
    element.textContent?.trim().slice(0, 40);
  const role = element.getAttribute('role');
  return `<${element.tagName.toLowerCase()}${role ? ` role="${role}"` : ''} class="${element.className}"> "${name ?? ''}"`;
}

/** What breaks the convention in the page as it is now, menus and dialogs included. */
function problems(): string[] {
  const found: string[] = [];
  const seen = new Map<string, Element>();
  for (const element of document.body.querySelectorAll('*')) {
    const testId = element.getAttribute('data-testid');
    if (testId === null) {
      if (element.matches(CHROME) || hasClickHandler(element)) {
        found.push(`no data-testid: ${describeElement(element)}`);
      }
      continue;
    }
    if (!followsNamingRule(testId)) {
      found.push(`"${testId}" breaks the naming rule: ${describeElement(element)}`);
    }
    const first = seen.get(testId);
    if (first !== undefined && !SHARED.has(testId)) {
      found.push(`"${testId}" is used twice: ${describeElement(first)} and ${describeElement(element)}`);
    }
    seen.set(testId, element);
  }
  return found;
}

function check(surface: string, ...expected: string[]): void {
  // The surface is really there: an audit of nothing would pass.
  for (const testId of expected) {
    expect(screen.queryByTestId(testId), `${surface}: ${testId} is shown`).not.toBeNull();
  }
  expect(problems(), surface).toEqual([]);
}

/** Opens every submenu under this panel, at any depth, and checks the page with each one open. */
function checkSubmenus(menu: string, panel: HTMLElement): number {
  let opened = 0;
  for (const row of panel.querySelectorAll<HTMLElement>('[aria-haspopup=menu]')) {
    act(() => row.focus());
    fireEvent.keyDown(row, { key: 'ArrowRight' });
    const id = row.dataset.testid!.replace(`${menu}-item-`, '');
    const child = screen.getByTestId(`${menu}-panel-${id}`);
    check(`${menu} ${id}`);
    opened += 1 + checkSubmenus(menu, child);
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowLeft' });
    expect(screen.queryByTestId(`${menu}-panel-${id}`)).toBeNull();
  }
  return opened;
}

let uninstall = () => {};
beforeEach(() => {
  runtimes.length = 0;
  uninstall = installModalDialog();
  window.history.replaceState(null, '', '/?os=windows');
});
afterEach(() => {
  cleanup();
  uninstall();
  vi.restoreAllMocks();
  window.history.replaceState(null, '', '/');
});

/** The whole app with two recent files, at the Home screen. */
async function renderApp(): Promise<DocumentRuntime> {
  const memory = createMemoryRecent();
  memory.seed({ name: 'One.bp' });
  memory.seed({ name: 'Two.bp' });
  const platform = createFakePlatform({}, {}, null, undefined, memory.recent);
  render(<App platform={platform} load={() => new Promise(() => {})} />);
  await act(async () => {}); // the recovery check and the first read of the list
  return runtimes[0]!;
}

describe('the guard itself', () => {
  it('reports a control without a test id, by tag, role and name', () => {
    render(
      <>
        <button aria-label="Bold" />
        <div role="tab">Design</div>
        <div className="row" onClick={() => {}}>
          Dismiss
        </div>
      </>,
    );
    expect(problems()).toEqual([
      'no data-testid: <button class=""> "Bold"',
      'no data-testid: <div role="tab" class=""> "Design"',
      'no data-testid: <div class="row"> "Dismiss"',
    ]);
  });

  it('reports a shared test id', () => {
    render(
      <>
        <button data-testid="same">A</button>
        <button data-testid="same">B</button>
      </>,
    );
    expect(problems()).toEqual(['"same" is used twice: <button class=""> "A" and <button class=""> "B"']);
  });

  it('knows the naming rule', () => {
    for (const good of ['home-preset-web1920', 'app-menu-item-file.openRecent.0', 'shortcuts-row-view.zoom100']) {
      expect(followsNamingRule(good), good).toBe(true);
    }
    for (const bad of ['homeClose', 'Home-close', 'home_close', 'home--close', 'home-close-', 'toolbar-view.zoomIn']) {
      expect(followsNamingRule(bad), bad).toBe(false);
    }
  });
});

describe('the shell follows the test id convention', () => {
  it('Home, with its recent files and both size errors', async () => {
    await renderApp();
    for (const side of ['width', 'height']) {
      const field = screen.getByTestId(`home-custom-${side}`);
      fireEvent.change(field, { target: { value: 'x' } });
      fireEvent.blur(field);
    }
    check('Home', 'home-screen', 'home-recent-1', 'home-custom-width-error', 'app-menu-button');
  });

  it('the workspace with each left panel', async () => {
    await renderApp();
    fireEvent.click(screen.getByTestId('home-close'));
    check('workspace', 'app-bar', 'toolbar', 'inspector', 'zoom-menu-button');
    for (const panel of ['assets', 'layers', 'plugins']) {
      fireEvent.click(screen.getByTestId(`panel-toggle-${panel}`));
      check(`${panel} panel`, 'left-panel-resizer');
    }
  });

  it('the workspace on its own, with the inert zoom readout', () => {
    render(<Workspace />);
    check('bare workspace', 'zoom-readout-input', 'zoom-menu-button');
  });

  it('the app menu and every submenu', async () => {
    await renderApp();
    fireEvent.click(screen.getByTestId('app-menu-button'), { detail: 1 });
    check('app menu', 'app-menu-panel-root');
    expect(checkSubmenus('app-menu', screen.getByTestId('app-menu-panel-root'))).toBeGreaterThan(7);
  });

  it('the zoom menu', async () => {
    await renderApp();
    fireEvent.click(screen.getByTestId('home-close'));
    fireEvent.click(screen.getByTestId('zoom-menu-button'), { detail: 1 });
    check('zoom menu', 'zoom-menu-panel', 'zoom-menu-item-view.zoomIn');
  });

  it.each([
    ['empty', []],
    ['selection', ['a']],
  ])('the canvas context menu (%s) and every submenu', (_, ids) => {
    const runtime = createDocumentRuntime(createFakePlatform());
    insertArtboard(runtime.editor, 'a', 'Home');
    runtime.editor.dispatch('node.insert', { parentId: 'a', node: createNode('rectangle', { id: 'r' }) });
    runtime.editor.setSelection({ ids });
    const handle: Partial<CanvasHandle> = { isReady: () => true, hitAt: () => null, selectionBox: () => null };
    function Harness() {
      const canvas = useRef(handle as CanvasHandle);
      return (
        <main tabIndex={0} data-testid="canvas-area">
          <CanvasContextMenu runtime={runtime} os="windows" desktop canvas={canvas} isMenuOpen={() => false} />
        </main>
      );
    }
    render(<Harness />);
    fireEvent.contextMenu(screen.getByTestId('canvas-area'));
    check('context menu', 'context-menu-panel-root');
    checkSubmenus('context-menu', screen.getByTestId('context-menu-panel-root'));
  });

  it.each<[string, (runtime: DocumentRuntime) => unknown]>([
    ['unsaved-dialog', ({ dialogs }) => dialogs.unsavedChanges({ name: 'A.bp', before: 'new' })],
    ['revert-dialog', ({ dialogs }) => dialogs.confirmRevert({ name: 'A.bp' })],
    ['recovery-dialog', ({ dialogs }) => dialogs.recover({ name: 'A.bp', savedAt: 0 })],
    ['error-dialog', ({ dialogs }) => dialogs.showError({ title: 't', message: 'm', workState: 'w', note: 'n' })],
    ['shortcuts-dialog', ({ dialogs }) => dialogs.showShortcuts()],
  ])('the %s', async (testId, open) => {
    const runtime = await renderApp();
    act(() => void open(runtime));
    check(testId, testId);
  });

  it('the status toast', async () => {
    const runtime = await renderApp();
    act(() => runtime.showMessage('Saved.'));
    check('toast', 'toast-message');
  });
});
