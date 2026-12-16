import type { PlatformFs } from '@bp/platform';
import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { usePlatform } from '../platform/context';
import { currentOs } from '../shell/platform';
import type { DialogAnswer, DialogRequest } from './dialogs';
import { shortDisplayName } from './display-name';
import type { DocumentRuntime } from './runtime';
import { ERROR_OK, REVERT, UNSAVED } from './strings';
import { WithName } from './WithName';

interface DialogButton {
  readonly testId: string;
  readonly label: string;
  readonly look: 'primary' | 'secondary' | 'danger' | 'danger-filled';
  readonly answer: DialogAnswer;
  /** The safe choice: focused when the dialog opens. */
  readonly initial?: boolean;
  /** At the left edge, away from the others (macOS). */
  readonly apart?: boolean;
}

interface DialogView {
  readonly testId: string;
  readonly title: string;
  readonly titleTestId?: string;
  readonly body: ReactNode;
  /** In visual order, which is also the Tab order. */
  readonly buttons: readonly DialogButton[];
  readonly escape: DialogAnswer;
}

/** The dialog the runtime is asking for, if any (docs/ui/document-dialogs.md, ADR 0015 §2). */
export function DocumentDialogs({ runtime }: { runtime: DocumentRuntime }) {
  const { dialogs, session } = runtime;
  const { fs, kind } = usePlatform();
  const request = useSyncExternalStore(dialogs.subscribe, dialogs.getState, dialogs.getState);
  const [isMac] = useState(() => currentOs() === 'mac');
  if (request === null) {
    return null;
  }
  return (
    <ModalDialog
      key={request.id}
      view={viewOf(request, isMac, fs, kind === 'tauri', session.getState().handle)}
      onAnswer={(answer) => dialogs.answer(request.id, answer)}
    />
  );
}

function viewOf(
  request: DialogRequest,
  isMac: boolean,
  fs: PlatformFs,
  closesWindow: boolean,
  handle: Parameters<PlatformFs['savesByDownload']>[0],
): DialogView {
  switch (request.kind) {
    case 'unsaved': {
      const byDownload = fs.savesByDownload(handle);
      const save: DialogButton = {
        testId: 'unsaved-save',
        label: byDownload ? UNSAVED.download : UNSAVED.save,
        look: 'primary',
        answer: 'save',
        initial: true,
      };
      const discard: DialogButton = {
        testId: 'unsaved-discard',
        label: UNSAVED.discard,
        look: 'danger',
        answer: 'discard',
        apart: isMac,
      };
      const cancel: DialogButton = {
        testId: 'unsaved-cancel',
        label: UNSAVED.cancel,
        look: 'secondary',
        answer: 'cancel',
      };
      return {
        testId: 'unsaved-dialog',
        title: UNSAVED.title,
        body: (
          <>
            <p>
              <WithName template={UNSAVED.body} name={shortDisplayName(request.name)} />
            </p>
            <p>
              {request.before === 'close' && closesWindow ? UNSAVED.next.closeWindow : UNSAVED.next[request.before]}
            </p>
            {byDownload && <p className="bp-dialog-note">{UNSAVED.downloadNote}</p>}
          </>
        ),
        buttons: isMac ? [discard, cancel, save] : [save, discard, cancel],
        escape: 'cancel',
      };
    }
    case 'revert': {
      const confirm: DialogButton = {
        testId: 'revert-confirm',
        label: REVERT.confirm,
        look: 'danger-filled',
        answer: 'revert',
      };
      const cancel: DialogButton = {
        testId: 'revert-cancel',
        label: REVERT.cancel,
        look: 'secondary',
        answer: 'cancel',
        initial: true,
      };
      return {
        testId: 'revert-dialog',
        title: REVERT.title,
        body: (
          <>
            <p>
              <WithName template={REVERT.body} name={shortDisplayName(request.name)} />
            </p>
            <p>{REVERT.warning}</p>
          </>
        ),
        buttons: isMac ? [cancel, confirm] : [confirm, cancel],
        escape: 'cancel',
      };
    }
    case 'error':
      return {
        testId: 'error-dialog',
        title: request.title,
        titleTestId: 'error-dialog-title',
        body: (
          <>
            <p data-testid="error-dialog-message">{request.message}</p>
            <p data-testid="error-dialog-state">{request.workState}</p>
          </>
        ),
        buttons: [{ testId: 'error-dialog-ok', label: ERROR_OK, look: 'primary', answer: 'ok', initial: true }],
        escape: 'ok',
      };
  }
}

function ModalDialog({ view, onAnswer }: { view: DialogView; onAnswer: (answer: DialogAnswer) => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const bodyId = useId();
  const spacePressed = useRef(false);

  // A key that was already down when the dialog opened must not answer it: the Enter that ran New would otherwise press
  // Save as soon as it repeats, and Space when it is let go. Only a press that starts in this dialog counts.
  const onKeyDown = (event: KeyboardEvent<HTMLDialogElement>): void => {
    if ((event.key !== 'Enter' && event.key !== ' ') || !(event.target instanceof HTMLButtonElement)) {
      return;
    }
    if (event.repeat) {
      event.preventDefault();
    } else if (event.key === ' ') {
      spacePressed.current = true;
    }
  };
  const onKeyUp = (event: KeyboardEvent<HTMLDialogElement>): void => {
    if (event.key === ' ') {
      if (!spacePressed.current) {
        event.preventDefault(); // the release is what clicks a button
      }
      spacePressed.current = false;
    }
  };

  // A layout effect, because its cleanup runs while the dialog is still in the page: only then does close() give the
  // focus back.
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (dialog === null) {
      return undefined;
    }
    const before = document.activeElement;
    dialog.showModal();
    return () => {
      dialog.close();
      // What had the focus may be gone or hidden by now.
      if (before !== null && before !== document.body && document.activeElement !== before) {
        document.querySelector<HTMLElement>('main')?.focus();
      }
    };
  }, []);

  return (
    <dialog
      ref={ref}
      role="alertdialog"
      aria-labelledby={titleId}
      aria-describedby={bodyId}
      className="bp-dialog"
      data-testid={view.testId}
      onKeyDown={onKeyDown}
      onKeyUp={onKeyUp}
      onCancel={(event) => {
        event.preventDefault();
        onAnswer(view.escape);
      }}
      onClose={(event) => {
        // The browser closed it without a `cancel` event. StrictMode's close() ends up here too, after the dialog was
        // opened again.
        if (!event.currentTarget.open) {
          onAnswer(view.escape);
        }
      }}
    >
      <h2 id={titleId} className="bp-dialog-title" data-testid={view.titleTestId}>
        {view.title}
      </h2>
      <div id={bodyId} className="bp-dialog-body">
        {view.body}
      </div>
      <div className="bp-dialog-footer">
        {view.buttons.map((button) => (
          <button
            key={button.testId}
            ref={button.initial ? markAutofocus : undefined}
            type="button"
            className="bp-dialog-button"
            data-look={button.look}
            data-apart={button.apart ? 'true' : undefined}
            data-initial-focus={button.initial ? 'true' : undefined}
            data-testid={button.testId}
            onClick={() => onAnswer(button.answer)}
          >
            {button.label}
          </button>
        ))}
      </div>
    </dialog>
  );
}

/** `showModal()` focuses the element with this attribute. React's `autoFocus` sets none, and focuses too early. */
function markAutofocus(button: HTMLButtonElement | null): void {
  button?.setAttribute('autofocus', '');
}
