// The start screen: artboard presets and a custom size (docs/ui/home-screen.md). It covers the workspace below the app
// bar; a document always exists behind it.
import { useEffect, useId, useRef, useState, useSyncExternalStore, type KeyboardEvent } from 'react';
import { useKeyPressGuard } from '../document/key-press-guard';
import type { DocumentRuntime } from '../document/runtime';
import { HOME } from '../document/strings';
import { Icon } from '../icons';
import type { OsId } from '../shell/platform';
import { CustomSize } from './CustomSize';
import { HomeRecent } from './HomeRecent';
import { PRESETS, type Preset } from './presets';

export interface HomeScreenProps {
  runtime: DocumentRuntime;
  /** For the path separator in a recent file's tooltip. */
  os: OsId;
  /** The app takes input: the recovery check at launch is done. The first tile gets the focus then. */
  ready: boolean;
  /** An in-app menu is open, and takes Escape first. */
  isMenuOpen(): boolean;
}

const presetName = ({ label, width, height }: Preset): string =>
  HOME.presetName.replace('{label}', label).replace('{w}', String(width)).replace('{h}', String(height));

/** A share of the preview box's side: the preset's longer side fills it. */
const previewSide = (side: number, { width, height }: Preset): string =>
  `calc(var(--bp-size-home-preview) * ${side / Math.max(width, height)})`;

/** Where the arrows, Home and End take the roving focus from `index`; `null` for any other key. */
function nextTile(key: string, index: number): number | null {
  const count = PRESETS.length;
  switch (key) {
    case 'ArrowRight':
    case 'ArrowDown':
      return (index + 1) % count;
    case 'ArrowLeft':
    case 'ArrowUp':
      return (index - 1 + count) % count;
    case 'Home':
      return 0;
    case 'End':
      return count - 1;
    default:
      return null;
  }
}

export function HomeScreen({ runtime, os, ready, isMenuOpen }: HomeScreenProps) {
  const { session, home, dialogs, recovery } = runtime;
  const getBusy = () => session.getState().busy !== null;
  const busy = useSyncExternalStore(session.subscribe, getBusy, getBusy);
  const headingId = useId();
  const guard = useKeyPressGuard();
  /** The preset group's one tab stop, remembered while Home is open. */
  const [current, setCurrent] = useState(0);
  const tiles = useRef<(HTMLButtonElement | null)[]>([]);

  useEffect(() => {
    if (ready) {
      tiles.current[0]?.focus();
    }
  }, [ready]);

  // On the window, so that Escape closes Home also after a click on its background has left the focus on `body`. A
  // dialog, an open menu or a field with something to restore takes it first.
  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || event.repeat) {
        return;
      }
      if (dialogs.getState() !== null || recovery.blocking() || isMenuOpen()) {
        return;
      }
      event.preventDefault();
      home.close();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [home, dialogs, recovery, isMenuOpen]);

  const onTileKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number): void => {
    const next = nextTile(event.key, index);
    if (next === null || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) {
      return;
    }
    event.preventDefault(); // the arrows move the focus, not the page
    tiles.current[next]?.focus();
  };

  return (
    <section
      className="bp-home"
      aria-labelledby={headingId}
      data-testid="home-screen"
      onKeyDown={guard.onKeyDown}
      onKeyUp={guard.onKeyUp}
    >
      <button
        type="button"
        aria-label={HOME.close}
        title={HOME.close}
        className="bp-app-bar-button bp-home-close"
        data-testid="home-close"
        onClick={() => home.close()}
      >
        <Icon id="close" size="sm" />
      </button>
      <div className="bp-home-content">
        <h1 id={headingId} className="bp-home-title">
          {HOME.heading}
        </h1>
        <div className="bp-home-tiles">
          <div role="group" aria-label={HOME.presets} className="bp-home-presets">
            {PRESETS.map((preset, index) => (
              <button
                key={preset.id}
                ref={(element) => {
                  tiles.current[index] = element;
                }}
                type="button"
                tabIndex={index === current ? 0 : -1}
                aria-label={presetName(preset)}
                aria-disabled={busy || undefined}
                className="bp-home-tile"
                data-testid={`home-preset-${preset.id}`}
                onFocus={() => setCurrent(index)}
                onKeyDown={(event) => onTileKeyDown(event, index)}
                onClick={(event) => {
                  // Some browsers don't focus a clicked button, and a cancelled prompt returns to the control used.
                  event.currentTarget.focus();
                  if (!busy) {
                    void runtime.newArtboard(preset); // no `await` before it: a save picker needs the click
                  }
                }}
              >
                <span className="bp-home-preview" aria-hidden="true">
                  <span
                    className="bp-home-preview-shape"
                    style={{ width: previewSide(preset.width, preset), height: previewSide(preset.height, preset) }}
                  />
                </span>
                <span className="bp-home-tile-label">{preset.label}</span>
                <span className="bp-home-tile-size">
                  {preset.width} × {preset.height}
                </span>
              </button>
            ))}
          </div>
          <CustomSize busy={busy} onCreate={(spec) => void runtime.newArtboard(spec)} />
        </div>
        <HomeRecent runtime={runtime} os={os} busy={busy} />
      </div>
    </section>
  );
}
