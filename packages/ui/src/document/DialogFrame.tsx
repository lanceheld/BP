// The frame every dialog shares (docs/ui/document-dialogs.md section 1): a modal `<dialog>`, its focus and its keys.
import { useLayoutEffect, useRef, type DialogHTMLAttributes } from 'react';
import { useKeyPressGuard } from './key-press-guard';

export interface DialogFrameProps extends Omit<
  DialogHTMLAttributes<HTMLDialogElement>,
  'onKeyDown' | 'onKeyUp' | 'onCancel' | 'onClose'
> {
  /** Escape, or the browser closing the dialog on its own. */
  onDismiss(): void;
}

export function DialogFrame({ onDismiss, className, children, ...attributes }: DialogFrameProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const guard = useKeyPressGuard();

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
      onKeyDown={guard.onKeyDown}
      onKeyUp={guard.onKeyUp}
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
