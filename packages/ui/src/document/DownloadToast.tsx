import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { shortDisplayName } from './display-name';
import type { DocumentRuntime, StatusNotice } from './runtime';
import { TOAST } from './strings';
import { WithName } from './WithName';

export const TOAST_MS = 5000;
/** The first one has a second sentence to read. */
export const FIRST_TOAST_MS = 8000;

/**
 * Says that a save was handed to the browser as a download (docs/ui/document-dialogs.md §8.1), or a command's message
 * (docs/ui/app-menu.md §10). One slot.
 */
export function DownloadToast({ runtime }: { runtime: DocumentRuntime }) {
  const { status, dialogs } = runtime;
  const notice = useSyncExternalStore(status.subscribe, status.getState, status.getState);
  const dialogOpen = useSyncExternalStore(dialogs.subscribe, dialogs.getState, dialogs.getState) !== null;
  // The live region is always there, so that the first message is announced.
  return (
    <div role="status" aria-live="polite" aria-atomic="true" className="bp-toast" data-testid="toast">
      {notice !== null && (
        <ToastMessage
          key={'message' in notice ? `m${notice.id}` : `d${notice.id}`}
          notice={notice}
          covered={dialogOpen}
        />
      )}
    </div>
  );
}

function ToastMessage({ notice, covered }: { notice: StatusNotice; covered: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const [hovered, setHovered] = useState(false);
  const [phase, setPhase] = useState<'shown' | 'leaving' | 'gone'>('shown');
  const isFirst = 'downloaded' in notice && notice.id === 1;
  const paused = hovered || covered;

  // Leaving the pointer, or closing the dialog, gives the full time again.
  useEffect(() => {
    if (paused || phase !== 'shown') {
      return undefined;
    }
    const timer = setTimeout(() => setPhase('leaving'), isFirst ? FIRST_TOAST_MS : TOAST_MS);
    return () => clearTimeout(timer);
  }, [paused, phase, isFirst]);

  useEffect(() => {
    if (phase !== 'leaving') {
      return;
    }
    // The fade-out, or nothing under prefers-reduced-motion. `finished` also settles if it is interrupted.
    const fades = ref.current?.getAnimations?.() ?? [];
    if (fades.length === 0) {
      setPhase('gone');
    } else {
      void Promise.allSettled(fades.map((fade) => fade.finished)).then(() => setPhase('gone'));
    }
  }, [phase]);

  if (phase === 'gone') {
    return null;
  }
  return (
    <div
      ref={ref}
      className="bp-toast-message"
      data-testid="toast-message"
      data-leaving={phase === 'leaving' ? 'true' : undefined}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      onClick={() => setPhase('leaving')}
    >
      {'message' in notice ? (
        notice.message
      ) : (
        <WithName
          template={isFirst ? TOAST.downloadedFirst : TOAST.downloaded}
          name={shortDisplayName(notice.downloaded)}
        />
      )}
    </div>
  );
}
