import { useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { UNTITLED } from '../document/strings';
import { DocumentTitle } from './DocumentTitle';
import { LeftPanel } from './LeftPanel';
import { useLeftPanel } from './useLeftPanel';
import { Icon, type IconId } from '../icons';
import { currentOs } from './platform';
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
}

const PANEL_ICONS: Record<PanelId, IconId> = {
  assets: 'panel-assets',
  layers: 'panel-layers',
  plugins: 'panel-plugins',
};

/** The Blank Page window layout: app bar, tool column, left panel, canvas area and inspector. */
export function Workspace({ children, documentName = UNTITLED, edited = false }: WorkspaceProps) {
  const [os] = useState(currentOs);
  const [mode, setMode] = useState<ModeId>('design');
  const panel = useLeftPanel();
  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({});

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
    <div className="bp-workspace" data-testid="workspace" data-os={os}>
      <header role="banner" className="bp-app-bar" data-testid="app-bar">
        <div className="bp-app-bar-left">
          {os !== 'mac' && (
            <button
              type="button"
              aria-label="Menu"
              aria-haspopup="menu"
              aria-expanded="false"
              aria-disabled="true"
              title="Menu"
              className="bp-app-menu-button"
              data-testid="app-menu-button"
            >
              <Icon id="cmd-menu" />
            </button>
          )}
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
          <button
            type="button"
            aria-label="Zoom, 100%"
            aria-disabled="true"
            className="bp-app-bar-button bp-zoom-readout"
            data-testid="zoom-readout"
          >
            <span>100%</span>
            <Icon id="chevron-down" size="sm" />
          </button>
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
      <div className="bp-toolbar-column" data-testid="toolbar-column">
        <div
          role="toolbar"
          aria-label="Tools"
          aria-orientation="vertical"
          className="bp-toolbar"
          data-testid="toolbar"
        />
        <div role="group" aria-label="Panel toggles" className="bp-panel-toggles" data-testid="panel-toggles">
          {PANEL_IDS.map((id) => (
            <button
              key={id}
              type="button"
              aria-pressed={panel.open === id}
              aria-controls="left-panel"
              aria-label={PANEL_TITLES[id]}
              title={PANEL_TITLES[id]}
              className="bp-panel-toggle"
              data-testid={`panel-toggle-${id}`}
              onClick={() => panel.togglePanel(id)}
            >
              <span className="bp-panel-toggle-visual">
                <Icon id={PANEL_ICONS[id]} />
              </span>
            </button>
          ))}
        </div>
      </div>
      <LeftPanel
        open={panel.open}
        width={panel.width}
        onPreviewWidth={panel.previewWidth}
        onCommitWidth={panel.setWidth}
      />
      <main aria-label="Canvas" tabIndex={0} className="bp-canvas-area" data-testid="canvas-area">
        {children}
      </main>
      <aside aria-label="Properties" className="bp-inspector" data-testid="inspector">
        <div className="bp-inspector-empty" data-testid="inspector-empty">
          <div className="bp-inspector-empty-title">No selection</div>
          <div>Select an object to see its properties.</div>
        </div>
      </aside>
    </div>
  );
}
