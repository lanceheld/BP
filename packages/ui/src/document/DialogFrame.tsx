// The frame every dialog shares (docs/ui/document-dialogs.md section 1): a modal `<dialog>`, its focus and its keys.
import { useLayoutEffect, useRef, type DialogHTMLAttributes, type KeyboardEvent } from 'react';

export interface DialogFrameProps extends Omit<
  DialogHTMLAttributes<HTMLDialogElement>,
  'onKeyDown' | 'onKeyUp' | 'onCancel' | 'onClose'
> {
  /** Escape, or the browser closing the dialog on its own. */
  onDismiss(): void;
}

export function DialogFrame({ onDismiss, className, children, ...attributes }: DialogFrameProps) {
  const ref = useRef<HTMLDialogElement>(null);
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
      {...attributes}
      ref={ref}
      className={className === undefined ? 'bp-dialog' : `bp-dialog ${className}`}
      onKeyDown={onKeyDown}
      onKeyUp={onKeyUp}
      onCancel={(event) => {
        event.preventDefault();
        onDismiss();
      }}
      onClose={(event) => {
        // The browser closed it without a `cancel` event. StrictMode's close() ends up here too, after the dialog was
        // opened again.
        if (!event.currentTarget.open) {
          onDismiss();
        }
      }}
    >
      {children}
    </dialog>
  );
}
