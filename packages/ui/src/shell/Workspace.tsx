import { useLayoutEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode } from 'react';
import { createViewStore, type ViewStore } from '../canvas/viewStore';
import { formatZoom } from '../canvas/zoom';
import { PANEL_COMMANDS } from '../commands/app-commands';
import { ariaKeyshortcuts, formatKeys, shortcutFor } from '../commands/shortcuts';
import { CONTEXT_MENU_KEYS, UNTITLED, ZOOM_FIELD_LABEL, zoomMenuButtonName } from '../document/strings';
import { DocumentTitle } from './DocumentTitle';
import { LeftPanel } from './LeftPanel';
import { createLeftPanelStore, type LeftPanelStore } from './leftPanelStore';
import { useLeftPanel } from './useLeftPanel';
import { Icon, type IconId } from '../icons';
import { currentOs, type OsId } from './platform';
import { PANEL_IDS, PANEL_TITLES, type PanelId } from './leftPanelState';

const MODES = [
  { id: 'design', label: 'Design' },
  { id: 'prototype', label: 'Prototype' },
  { id: 'share', label: 'Share' },
] as const;

type ModeId = (typeof MODES)[number]['id'];

export interface WorkspaceProps {
  /** Hosted in the canvas area. */
  children?: ReactNode;
  /** The document's file name, as it is on disk; the app bar shows it cleaned up. */
  documentName?: string;
  /** The document has unsaved changes. */
  edited?: boolean;
  /** The app-bar menu button (the in-app menu), before the mode tabs. Absent on the macOS desktop app. */
  menu?: ReactNode;
  /**
   * The left panel's state, which commands also toggle (the runtime's). Read on the first render only. Without it the
   * workspace keeps its own, from `localStorage`.
   */
  leftPanel?: LeftPanelStore;
  /** The canvas's pan and zoom, which the zoom readout shows (the runtime's). Read on the first render only. */
  view?: ViewStore;
  /** The zoom readout with its field and dropdown (the runtime's). Without it, the readout is inert. */
  zoomMenu?: ReactNode;
  /**
   * The Home screen, while it is open: it covers everything below the app bar, which keeps only the menu button. The
   * rest stays mounted and laid out, so the canvas keeps its size, but takes no input.
   */
  home?: ReactNode;
  /** Takes no input: the recovery check at launch isn't done (ADR 0021 §6). */
  inert?: boolean;
}

const PANEL_ICONS: Record<PanelId, IconId> = {
  assets: 'panel-assets',
  layers: 'panel-layers',
  plugins: 'panel-plugins',
};

/** The toggle's tooltip and `aria-keyshortcuts`, from the keymap (shell-layout.md section 11.8.5). */
function toggleHint(id: PanelId, os: OsId): { title: string; keyshortcuts: string | undefined } {
  const keys = shortcutFor(PANEL_COMMANDS[id], os);
  const name = PANEL_TITLES[id];
  return keys === null
    ? { title: name, keyshortcuts: undefined }
    : { title: `${name} (${formatKeys(keys, os)})`, keyshortcuts: ariaKeyshortcuts(keys, os) };
}

/** Where focus was when the open panel changed with focus inside the panel (section 11.8.2). */
interface PanelFocus {
  /** The panel that was open. */
  readonly from: PanelId;
  /** The focused element, inside it. */
  readonly active: Element;
}

/** The Blank Page window layout: app bar, tool column, left panel, canvas area and inspector. */
export function Workspace({
  children,
  documentName = UNTITLED,
  edited = false,
  menu,
  leftPanel,
  view,
  zoomMenu,
  home,
  inert,
}: WorkspaceProps) {
  const covered = Boolean(home);
  const [os] = useState(currentOs);
  const [mode, setMode] = useState<ModeId>('design');
  const [store] = useState(() => leftPanel ?? createLeftPanelStore());
  const panel = useLeftPanel(store);
  const [viewStore] = useState(() => view ?? createViewStore());
  const getZoom = () => viewStore.getState().viewport.zoom;
  const zoom = formatZoom(useSyncExternalStore(viewStore.subscribe, getZoom, getZoom));
  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const toggleRefs = useRef<Partial<Record<PanelId, HTMLButtonElement | null>>>({});
  const panelRef = useRef<HTMLElement | null>(null);
  const panelFocus = useRef<PanelFocus | null>(null);

  // Every route (button, key, menu) changes the store, and its listeners run before React removes the old panel's
  // content, so this is where focus can still be seen inside the panel.
  useLayoutEffect(() => {
    let seen = store.getState().open;
    return store.subscribe(() => {
      const { open } = store.getState();
      if (open === seen) {
        return; // a width change
      }
      const from = seen;
      seen = open;
      const active = document.activeElement;
      if (from !== null && active !== null && panelRef.current?.contains(active)) {
        panelFocus.current = { from, active };
      }
    });
  }, [store]);

  // After the commit that changed the panel, before anything else runs, so focus never rests on `body`: closing moves
  // it to the closed panel's toggle; switching keeps it if the element is still there, and otherwise moves it to the
  // open panel's toggle.
  useLayoutEffect(() => {
    const pending = panelFocus.current;
    if (pending === null) {
      return;
    }
    panelFocus.current = null;
    if (panel.open === null) {
      toggleRefs.current[pending.from]?.focus();
    } else if (!pending.active.isConnected) {
      toggleRefs.current[panel.open]?.focus();
    }
  });

  const select = (id: ModeId, focus: boolean) => {
    setMode(id);
    if (focus) {
      tabRefs.current[id]?.focus();
    }
  };

  const onTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let next: number;
    switch (event.key) {
      case 'ArrowRight':
        next = (index + 1) % MODES.length;
        break;
      case 'ArrowLeft':
        next = (index - 1 + MODES.length) % MODES.length;
        break;
      case 'Home':
        next = 0;
        break;
      case 'End':
        next = MODES.length - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    select(MODES[next]!.id, true);
  };

  return (
    <div className="bp-workspace" data-testid="workspace" data-os={os} data-home={covered || undefined} inert={inert}>
      <header role="banner" className="bp-app-bar" data-testid="app-bar">
        <div className="bp-app-bar-left">
          {menu}
          <div role="tablist" aria-label="Mode" className="bp-mode-tabs" data-testid="mode-tabs">
            {MODES.map((m, i) => (
              <button
                key={m.id}
                ref={(el) => {
                  tabRefs.current[m.id] = el;
                }}
                type="button"
                role="tab"
                aria-selected={mode === m.id}
                tabIndex={mode === m.id ? 0 : -1}
                className="bp-mode-tab"
                data-testid={`mode-tab-${m.id}`}
                onClick={() => select(m.id, false)}
                onKeyDown={(e) => onTabKeyDown(e, i)}
              >
                {m.label}
              </button>
            ))}
          </div>
        </div>
        <DocumentTitle name={documentName} edited={edited} os={os} />
        <div className="bp-app-bar-actions">
          {zoomMenu ?? (
            <div className="bp-zoom-readout" data-testid="zoom-readout">
              <input
                type="text"
                readOnly
                aria-label={ZOOM_FIELD_LABEL}
                aria-disabled="true"
                className="bp-zoom-input"
                data-testid="zoom-readout-input"
                value={zoom}
              />
              <button
                type="button"
                aria-label={zoomMenuButtonName(zoom)}
                aria-disabled="true"
                className="bp-app-bar-button bp-zoom-menu-button"
                data-testid="zoom-menu-button"
              >
                <Icon id="chevron-down" size="sm" />
              </button>
            </div>
          )}
          <button
            type="button"
            aria-label="Preview"
            aria-disabled="true"
            className="bp-app-bar-button bp-icon-button"
            data-testid="preview-button"
          >
            <Icon id="cmd-preview" />
          </button>
          <button
            type="button"
            aria-label="Preview on device"
            aria-disabled="true"
            className="bp-app-bar-button bp-icon-button"
            data-testid="mobile-preview-button"
          >
            <Icon id="cmd-preview-device" />
          </button>
        </div>
      </header>
      <div className="bp-toolbar-column" data-testid="toolbar-column" inert={covered}>
        <div
          role="toolbar"
          aria-label="Tools"
          aria-orientation="vertical"
          className="bp-toolbar"
          data-testid="toolbar"
        />
        <div role="group" aria-label="Panel toggles" className="bp-panel-toggles" data-testid="panel-toggles">
          {PANEL_IDS.map((id) => {
            const hint = toggleHint(id, os);
            return (
              <button
                key={id}
                ref={(el) => {
                  toggleRefs.current[id] = el;
                }}
                type="button"
                aria-pressed={panel.open === id}
                aria-controls="left-panel"
                aria-label={PANEL_TITLES[id]}
                aria-keyshortcuts={hint.keyshortcuts}
                title={hint.title}
                className="bp-panel-toggle"
                data-testid={`panel-toggle-${id}`}
                onClick={() => panel.togglePanel(id)}
              >
                <span className="bp-panel-toggle-visual">
                  <Icon id={PANEL_ICONS[id]} />
                </span>
              </button>
            );
          })}
        </div>
      </div>
      <LeftPanel
        open={panel.open}
        width={panel.width}
        onPreviewWidth={panel.previewWidth}
        onCommitWidth={panel.setWidth}
        elementRef={panelRef}
        inert={covered}
      />
      <main
        aria-label="Canvas"
        aria-keyshortcuts={CONTEXT_MENU_KEYS}
        tabIndex={0}
        className="bp-canvas-area"
        data-testid="canvas-area"
        inert={covered}
      >
        {children}
      </main>
      <aside aria-label="Properties" className="bp-inspector" data-testid="inspector" inert={covered}>
        <div className="bp-inspector-empty" data-testid="inspector-empty">
          <div className="bp-inspector-empty-title">No selection</div>
          <div>Select an object to see its properties.</div>
        </div>
      </aside>
      {/* Last, so that it paints over the regions above; they are inert, so Tab still goes from the app bar to it. */}
      {home}
    </div>
  );
}
