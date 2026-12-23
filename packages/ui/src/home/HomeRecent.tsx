// Open from computer and the recent files on the Home screen (docs/ui/home-screen.md section 9). Both run the File
// menu's own flows: File > Open, and File > Open Recent (docs/ui/open-recent.md section 5).
import type { RecentFile } from '@bp/platform';
import { useEffect, useId, useRef, useState, useSyncExternalStore, type KeyboardEvent } from 'react';
import { runCommand } from '../commands/app-commands';
import { shortDisplayName, visibleText } from '../document/display-name';
import type { DocumentRuntime } from '../document/runtime';
import { HOME, RECENT } from '../document/strings';
import { recentTitle } from '../menus/recent-labels';
import type { OsId } from '../shell/platform';

export interface HomeRecentProps {
  runtime: DocumentRuntime;
  os: OsId;
  /** A file command is running. */
  busy: boolean;
}

/** Where the arrows, Home and End take the roving focus from `index`, without wrapping; `null` for any other key. */
function nextRow(key: string, index: number, count: number): number | null {
  switch (key) {
    case 'ArrowDown':
      return Math.min(index + 1, count - 1);
    case 'ArrowUp':
      return Math.max(index - 1, 0);
    case 'Home':
      return 0;
    case 'End':
      return count - 1;
    default:
      return null;
  }
}

/** The day `openedAt` falls on; nothing for a time no date can hold, which would otherwise throw. */
function openedOn(openedAt: number): { dateTime: string; text: string } | null {
  const date = new Date(openedAt);
  return Number.isNaN(date.getTime())
    ? null
    : { dateTime: date.toISOString(), text: new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(date) };
}

export function HomeRecent({ runtime, os, busy }: HomeRecentProps) {
  const { recent, dialogs } = runtime;
  const entries = useSyncExternalStore(recent.subscribe, recent.getEntries, recent.getEntries);
  const loaded = useSyncExternalStore(recent.subscribe, recent.isLoaded, recent.isLoaded);
  const dialog = useSyncExternalStore(dialogs.subscribe, dialogs.getState, dialogs.getState);
  const headingId = useId();
  /** The list's one tab stop. */
  const [current, setCurrent] = useState(0);
  const tabStop = Math.min(current, entries.length - 1);
  const openButton = useRef<HTMLButtonElement>(null);
  const rows = useRef<(HTMLButtonElement | null)[]>([]);
  /** The position of a row chosen here whose entry was then removed, until the focus has been moved from it. */
  const removed = useRef<number | null>(null);

  // After the error dialog is gone: the row that took its place, else the previous one, else Open from computer.
  useEffect(() => {
    if (removed.current === null || dialog !== null) {
      return;
    }
    const row = entries.length === 0 ? null : rows.current[Math.min(removed.current, entries.length - 1)];
    removed.current = null;
    (row ?? openButton.current)?.focus();
  }, [dialog, entries]);

  const choose = (entry: RecentFile, index: number): void => {
    // No `await` before it: the browser's permission prompt needs the click. It settles with the error dialog, if any,
    // still open.
    void runtime.openRecent(entry.id).then(() => {
      if (!recent.getEntries().some(({ id }) => id === entry.id)) {
        removed.current = index;
      }
    });
  };

  const onRowKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number): void => {
    const next = nextRow(event.key, index, entries.length);
    if (next === null || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) {
      return;
    }
    event.preventDefault(); // the arrows move the focus, not the page, also at either end
    rows.current[next]?.focus();
  };

  return (
    <div className="bp-home-files">
      <button
        ref={openButton}
        type="button"
        aria-disabled={busy || undefined}
        className="bp-dialog-button bp-home-open"
        data-look="secondary"
        data-testid="home-open"
        onClick={(event) => {
          // Some browsers don't focus a clicked button, and a cancelled picker returns to the control used.
          event.currentTarget.focus();
          runCommand('file.open', runtime); // synchronous: the picker needs the click
        }}
      >
        {HOME.openFromComputer}
      </button>
      <div className="bp-home-recent" data-testid="home-recent">
        <h2 id={headingId} className="bp-home-recent-title">
          {HOME.recent}
        </h2>
        {entries.length > 0 ? (
          <ul aria-labelledby={headingId} className="bp-home-recent-list">
            {entries.map((entry, index) => {
              const folder = entry.location === undefined ? null : visibleText(entry.location);
              const opened = openedOn(entry.openedAt);
              return (
                <li key={entry.id}>
                  <button
                    ref={(element) => {
                      rows.current[index] = element;
                    }}
                    type="button"
                    tabIndex={index === tabStop ? 0 : -1}
                    title={recentTitle(entry, os)}
                    aria-disabled={busy || undefined}
                    className="bp-home-recent-row"
                    data-testid={`home-recent-${index}`}
                    onFocus={() => setCurrent(index)}
                    onKeyDown={(event) => onRowKeyDown(event, index)}
                    onClick={(event) => {
                      event.currentTarget.focus();
                      if (!busy) {
                        choose(entry, index);
                      }
                    }}
                  >
                    <span className="bp-home-recent-file">
                      <span className="bp-home-recent-name">
                        <bdi>{shortDisplayName(entry.name)}</bdi>
                      </span>
                      {folder !== null && (
                        <span className="bp-home-recent-folder">
                          <bdi>{folder}</bdi>
                        </span>
                      )}
                    </span>
                    {opened !== null && (
                      <time className="bp-home-recent-date" dateTime={opened.dateTime}>
                        {opened.text}
                      </time>
                    )}
                  </button>
                </li>
              );
            })}
          </ul>
        ) : (
          loaded && (
            <p className="bp-home-recent-empty" data-testid="home-recent-empty">
              {recent.supported ? HOME.noRecent : RECENT.unsupportedHint}
            </p>
          )
        )}
      </div>
    </div>
  );
}
