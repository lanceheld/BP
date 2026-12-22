import type { PlatformFs } from '@bp/platform';
import { useId, useState, useSyncExternalStore, type ReactNode } from 'react';
import { usePlatform } from '../platform/context';
import { markAutofocus } from './autofocus';
import { DialogFrame } from './DialogFrame';
import { currentOs } from '../shell/platform';
import type { DialogAnswer, DialogRequest } from './dialogs';
import { shortDisplayName } from './display-name';
import { recoveryWhen } from './recovery-time';
import type { DocumentRuntime } from './runtime';
import { ShortcutsDialog } from './ShortcutsDialog';
import { ERROR_OK, RECOVERY, REVERT, UNSAVED, UNTITLED } from './strings';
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
  if (request.kind === 'shortcuts') {
    return <ShortcutsDialog key={request.id} onClose={() => dialogs.answer(request.id, 'ok')} />;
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
  request: Exclude<DialogRequest, { kind: 'shortcuts' }>,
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
    case 'recover': {
      const restore: DialogButton = {
        testId: 'recovery-restore',
        label: RECOVERY.restore,
        look: 'primary',
        answer: 'restore',
        initial: true,
      };
      const discard: DialogButton = {
        testId: 'recovery-discard',
        label: RECOVERY.discard,
        look: 'danger',
        answer: 'discard',
        apart: isMac,
      };
      const when = recoveryWhen(request.savedAt, request.openedAt);
      const [beforeWhen = '', afterWhen] = RECOVERY.body.split('{when}');
      return {
        testId: 'recovery-dialog',
        title: RECOVERY.title,
        body: (
          <>
            <p>
              <WithName template={beforeWhen} name={shortDisplayName(request.name ?? UNTITLED)} />
              <time dateTime={when.dateTime} data-testid="recovery-time">
                {when.text}
              </time>
              {afterWhen}
            </p>
            <p>{RECOVERY.warning}</p>
          </>
        ),
        buttons: isMac ? [discard, restore] : [restore, discard],
        escape: 'restore',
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
            {request.note !== undefined && <p data-testid="error-dialog-recent">{request.note}</p>}
          </>
        ),
        buttons: [{ testId: 'error-dialog-ok', label: ERROR_OK, look: 'primary', answer: 'ok', initial: true }],
        escape: 'ok',
      };
  }
}

function ModalDialog({ view, onAnswer }: { view: DialogView; onAnswer: (answer: DialogAnswer) => void }) {
  const titleId = useId();
  const bodyId = useId();
  return (
    <DialogFrame
      role="alertdialog"
      aria-labelledby={titleId}
      aria-describedby={bodyId}
      data-testid={view.testId}
      onDismiss={() => onAnswer(view.escape)}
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
    </DialogFrame>
  );
}
