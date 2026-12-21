// The readout's text field: it shows the zoom and takes a typed percentage (docs/ui/canvas-navigation.md section 6b,
// issue #14 slice 14e).
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type FocusEvent,
  type KeyboardEvent,
} from 'react';
import { formatZoom, parseZoom, zoomTo } from '../canvas/zoom';
import { matchShortcut } from '../commands/keymap';
import type { DocumentRuntime } from '../document/runtime';
import { ZOOM_FIELD_LABEL } from '../document/strings';
import type { OsId } from '../shell/platform';

/** Text typed over the zoom the field was showing. It is edited, and so can be applied, while the two differ. */
interface Draft {
  readonly text: string;
  readonly base: string;
}

/** With Cmd or Ctrl, the characters that zoom a browser or WebView. */
const UI_ZOOM_KEYS: ReadonlySet<string> = new Set(['=', '+', '-', '_', '0']);
const ZOOM_KEY_COMMANDS: ReadonlySet<string> = new Set(['view.zoomIn', 'view.zoomOut', 'view.zoomFit']);

const focusCanvas = (): void => document.querySelector<HTMLElement>('main')?.focus();

export function ZoomField({ runtime, os }: { runtime: DocumentRuntime; os: OsId }) {
  const { view, dialogs } = runtime;
  const getZoom = () => view.getState().viewport.zoom;
  const zoom = formatZoom(useSyncExternalStore(view.subscribe, getZoom, getZoom));
  const inputRef = useRef<HTMLInputElement>(null);
  const [draft, setDraftState] = useState<Draft | null>(null);
  // Read by the blur handler, which can run before the render that follows a change.
  const draftRef = useRef<Draft | null>(null);
  /** The window lost focus with the field focused: its return isn't a new focus, so nothing is selected. */
  const windowAway = useRef(false);
  /** The press that is focusing the field: its release must not collapse the selection. */
  const focusingPress = useRef(false);

  const setDraft = useCallback((next: Draft | null): void => {
    draftRef.current = next;
    setDraftState(next);
  }, []);

  /** Applies the edited text if it is a zoom, and shows the live zoom again either way. */
  const commit = (): void => {
    const current = draftRef.current;
    if (current === null) {
      return; // unedited text is never applied: a 66.67% zoom shown as 67% stays
    }
    setDraft(null);
    const value = parseZoom(current.text);
    if (value !== null) {
      view.setViewport(zoomTo(view.getState(), value));
    }
  };

  // A modal dialog reverts the field. Told by the store, so before the dialog takes focus and the blur would apply.
  useEffect(
    () =>
      dialogs.subscribe(() => {
        if (dialogs.getState() !== null) {
          windowAway.current = false;
          setDraft(null);
        }
      }),
    [dialogs, setDraft],
  );

  // An unedited field follows the live zoom and stays fully selected.
  useLayoutEffect(() => {
    const input = inputRef.current;
    if (input !== null && document.activeElement === input && draftRef.current === null) {
      input.select();
    }
  }, [zoom]);

  const onFocus = (event: FocusEvent<HTMLInputElement>): void => {
    if (windowAway.current) {
      windowAway.current = false;
    } else {
      event.currentTarget.select();
    }
  };

  const onBlur = (event: FocusEvent<HTMLInputElement>): void => {
    focusingPress.current = false;
    if (document.activeElement === event.currentTarget) {
      windowAway.current = true; // still the focused element: it is the window that lost focus
      return;
    }
    commit();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    const { nativeEvent } = event;
    if (event.ctrlKey || event.metaKey) {
      const id = matchShortcut(nativeEvent, os)?.id;
      if ((!event.altKey && UI_ZOOM_KEYS.has(event.key)) || (id !== undefined && ZOOM_KEY_COMMANDS.has(id))) {
        event.preventDefault(); // never zoom the whole UI from here
        return;
      }
    }
    if (nativeEvent.isComposing || event.ctrlKey || event.altKey || event.metaKey) {
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      if (!event.repeat) {
        commit();
        focusCanvas();
      }
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation(); // it cancels the edit, and nothing else
      setDraft(null);
      focusCanvas();
    }
  };

  return (
    <input
      ref={inputRef}
      type="text"
      inputMode="decimal"
      maxLength={8}
      autoComplete="off"
      autoCorrect="off"
      spellCheck={false}
      aria-label={ZOOM_FIELD_LABEL}
      className="bp-zoom-input"
      data-testid="zoom-readout-input"
      value={draft?.text ?? zoom}
      onChange={(event) => {
        const text = event.currentTarget.value;
        const base = draftRef.current?.base ?? zoom;
        setDraft(text === base ? null : { text, base });
      }}
      onFocus={onFocus}
      onBlur={onBlur}
      onKeyDown={onKeyDown}
      onMouseDown={(event) => {
        focusingPress.current = document.activeElement !== event.currentTarget;
        if (focusingPress.current) {
          windowAway.current = false;
        }
      }}
      onMouseUp={(event) => {
        if (focusingPress.current) {
          focusingPress.current = false;
          event.preventDefault();
          event.currentTarget.select();
        }
      }}
    />
  );
}
