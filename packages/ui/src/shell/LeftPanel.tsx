import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  type KeyboardEvent,
  type PointerEvent,
  type RefObject,
} from 'react';
import {
  DEFAULT_WIDTH,
  MAX_WIDTH,
  MIN_WIDTH,
  PANEL_TITLES,
  clampWidth,
  stepWidth,
  type PanelId,
} from './leftPanelState';

export interface LeftPanelProps {
  open: PanelId | null;
  width: number;
  /** Live width change during a drag (not persisted). */
  onPreviewWidth: (width: number) => void;
  /** Committed width change (persisted). */
  onCommitWidth: (width: number) => void;
  /** Also set to the `aside`, for the focus rule in `Workspace` (shell-layout.md section 11.8.2). */
  elementRef?: RefObject<HTMLElement | null>;
  /** Takes no input: the Home screen covers it. */
  inert?: boolean;
}

const endDragOnBody = (): void => {
  document.body.style.cursor = '';
  document.body.style.userSelect = '';
};

/** The left panel: header, empty state and resizer. Closed panels stay in the DOM, hidden. */
export function LeftPanel({ open, width, onPreviewWidth, onCommitWidth, elementRef, inert }: LeftPanelProps) {
  const panelRef = useRef<HTMLElement | null>(null);
  const drag = useRef<{ left: number; width: number } | null>(null);
  const title = open ? PANEL_TITLES[open] : '';
  const setPanel = useCallback(
    (element: HTMLElement | null) => {
      panelRef.current = element;
      if (elementRef) {
        elementRef.current = element;
      }
    },
    [elementRef],
  );

  useEffect(() => endDragOnBody, []);

  // Closed during a drag (a shortcut or menu while the pointer is down, section 11.8.1): the resizer unmounts, so its
  // pointer handlers never see the release. The width reached so far is already in the state that the close saved.
  useLayoutEffect(() => {
    if (open === null && drag.current !== null) {
      drag.current = null;
      endDragOnBody();
    }
  }, [open]);

  const widthFromPointer = (clientX: number, left: number) => clampWidth(clientX - left);

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) {
      return;
    }
    const left = panelRef.current?.getBoundingClientRect().left ?? 0;
    drag.current = { left, width };
    event.currentTarget.setPointerCapture?.(event.pointerId);
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    event.currentTarget.setAttribute('data-dragging', 'true');
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!drag.current) {
      return;
    }
    const next = widthFromPointer(event.clientX, drag.current.left);
    drag.current.width = next;
    onPreviewWidth(next);
  };

  const endDrag = (event: PointerEvent<HTMLDivElement>) => {
    if (!drag.current) {
      return;
    }
    const final = drag.current.width;
    drag.current = null;
    event.currentTarget.removeAttribute('data-dragging');
    endDragOnBody();
    onCommitWidth(final);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      onCommitWidth(DEFAULT_WIDTH);
      return;
    }
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight' || event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      onCommitWidth(stepWidth(width, event.key, event.shiftKey));
    }
  };

  return (
    <aside
      ref={setPanel}
      id="left-panel"
      aria-label="Panels"
      hidden={open === null}
      className="bp-left-panel"
      data-testid="left-panel"
      inert={inert}
      style={{ '--bp-left-panel-current': `${width}px` } as React.CSSProperties}
    >
      {open !== null && (
        <>
          <div className="bp-left-panel-header" data-testid="left-panel-header">
            <h2 className="bp-left-panel-title" data-testid="left-panel-title">
              {title}
            </h2>
          </div>
          <div className="bp-left-panel-body" data-testid="left-panel-body">
            <div className="bp-left-panel-empty" data-testid="left-panel-empty">
              {title} will appear here.
            </div>
          </div>
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize panel"
            aria-valuenow={width}
            aria-valuemin={MIN_WIDTH}
            aria-valuemax={MAX_WIDTH}
            tabIndex={0}
            className="bp-left-panel-resizer"
            data-testid="left-panel-resizer"
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
            onDoubleClick={() => onCommitWidth(DEFAULT_WIDTH)}
            onKeyDown={onKeyDown}
          />
        </>
      )}
    </aside>
  );
}
