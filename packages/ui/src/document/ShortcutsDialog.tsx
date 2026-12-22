// The Keyboard Shortcuts window (docs/ui/keyboard-shortcuts-window.md): a read-only list in the shared dialog frame.
import { useId, useRef, useState, type KeyboardEvent } from 'react';
import { shortcutGroups, type ShortcutGroup } from '../commands/shortcut-list';
import { formatKeys, spokenKeys } from '../commands/shortcuts';
import { currentOs, type OsId } from '../shell/platform';
import { markAutofocus } from './autofocus';
import { DialogFrame } from './DialogFrame';
import { SHORTCUTS_WINDOW } from './strings';

export function ShortcutsDialog({ onClose }: { onClose: () => void }) {
  const titleId = useId();
  const [os] = useState(currentOs);
  const list = useRef<HTMLDivElement | null>(null);
  const close = useRef<HTMLButtonElement>(null);
  // The list and Close are the only stops. The browser's own trap goes through the page body, or its own controls,
  // between the last and the first, so wrap here.
  const wrapTab = (event: KeyboardEvent): void => {
    if (event.key !== 'Tab' || event.ctrlKey || event.metaKey || event.altKey) {
      return;
    }
    const [last, next] = event.shiftKey ? [list.current, close.current] : [close.current, list.current];
    if (event.target === last) {
      event.preventDefault();
      next?.focus();
    }
  };
  const setList = (element: HTMLDivElement | null): void => {
    list.current = element;
    markAutofocus(element);
  };
  return (
    <DialogFrame
      role="dialog"
      aria-labelledby={titleId}
      className="bp-shortcuts-dialog"
      data-testid="shortcuts-dialog"
      onDismiss={onClose}
    >
      <h2 id={titleId} className="bp-dialog-title">
        {SHORTCUTS_WINDOW.title}
      </h2>
      {/* Focused when the dialog opens, so that the arrow and paging keys scroll at once. */}
      <div
        ref={setList}
        onKeyDown={wrapTab}
        className="bp-dialog-body bp-shortcuts-list"
        role="region"
        aria-label={SHORTCUTS_WINDOW.list}
        tabIndex={0}
        data-testid="shortcuts-list"
      >
        {shortcutGroups(os).map((group) => (
          <Group key={group.id} group={group} os={os} />
        ))}
      </div>
      <div className="bp-dialog-footer">
        <button
          ref={close}
          onKeyDown={wrapTab}
          type="button"
          className="bp-dialog-button"
          data-look="primary"
          data-testid="shortcuts-close"
          onClick={onClose}
        >
          {SHORTCUTS_WINDOW.close}
        </button>
      </div>
    </DialogFrame>
  );
}

function Group({ group, os }: { group: ShortcutGroup; os: OsId }) {
  const headingId = useId();
  return (
    <section className="bp-shortcuts-group" data-testid={`shortcuts-group-${group.id}`}>
      <h3 id={headingId} className="bp-shortcuts-heading">
        {group.heading}
      </h3>
      <table className="bp-shortcuts-table" aria-labelledby={headingId}>
        <thead>
          <tr>
            <th scope="col">
              <span className="bp-visually-hidden">{SHORTCUTS_WINDOW.command}</span>
            </th>
            <th scope="col">
              <span className="bp-visually-hidden">{SHORTCUTS_WINDOW.shortcut}</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {group.rows.map((row) => (
            <tr key={row.id} data-testid={`shortcuts-row-${row.id}`}>
              <th scope="row">
                {row.label}
                {row.planned && (
                  <>
                    {' '}
                    <span className="bp-shortcuts-planned">{SHORTCUTS_WINDOW.planned}</span>
                  </>
                )}
              </th>
              <td>
                <kbd aria-hidden="true">{formatKeys(row.keys, os)}</kbd>
                <span className="bp-visually-hidden">{spokenKeys(row.keys, os)}</span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
