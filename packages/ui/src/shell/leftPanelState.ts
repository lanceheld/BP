export const PANEL_IDS = ['assets', 'layers', 'plugins'] as const;
export type PanelId = (typeof PANEL_IDS)[number];

export const PANEL_TITLES: Record<PanelId, string> = {
  assets: 'Assets',
  layers: 'Layers',
  plugins: 'Plugins',
};

export const STORAGE_KEY = 'bp.ui.leftPanel';
export const DEFAULT_WIDTH = 240;
export const MIN_WIDTH = 200;
export const MAX_WIDTH = 400;
export const STEP = 8;
export const SHIFT_STEP = 32;

export interface LeftPanelState {
  open: PanelId | null;
  width: number;
}

export const DEFAULT_STATE: LeftPanelState = { open: null, width: DEFAULT_WIDTH };

/** Round and clamp to the allowed range; non-finite input becomes the default. */
export function clampWidth(width: number): number {
  if (typeof width !== 'number' || !Number.isFinite(width)) {
    return DEFAULT_WIDTH;
  }
  return Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, Math.round(width)));
}

function isPanelId(value: unknown): value is PanelId {
  return typeof value === 'string' && (PANEL_IDS as readonly string[]).includes(value);
}

/** Parse a stored value; falls back per field and never throws. */
export function parseLeftPanelState(raw: string | null | undefined): LeftPanelState {
  if (typeof raw !== 'string') {
    return { ...DEFAULT_STATE };
  }
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return { ...DEFAULT_STATE };
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    return { ...DEFAULT_STATE };
  }
  const record = data as Record<string, unknown>;
  if (record.v !== 1) {
    return { ...DEFAULT_STATE };
  }
  return {
    open: isPanelId(record.open) ? record.open : null,
    width: typeof record.width === 'number' ? clampWidth(record.width) : DEFAULT_WIDTH,
  };
}

export function serializeLeftPanelState(state: LeftPanelState): string {
  return JSON.stringify({ v: 1, open: state.open, width: clampWidth(state.width) });
}

/** Closed to open, open to other, same to closed. Width is kept. */
export function togglePanel(state: LeftPanelState, id: PanelId): LeftPanelState {
  return { ...state, open: state.open === id ? null : id };
}

export type WidthKey = 'ArrowLeft' | 'ArrowRight' | 'Home' | 'End';

export function stepWidth(width: number, key: WidthKey, shift = false): number {
  const step = shift ? SHIFT_STEP : STEP;
  switch (key) {
    case 'ArrowLeft':
      return clampWidth(width - step);
    case 'ArrowRight':
      return clampWidth(width + step);
    case 'Home':
      return MIN_WIDTH;
    case 'End':
      return MAX_WIDTH;
  }
}

export function loadLeftPanelState(): LeftPanelState {
  try {
    return parseLeftPanelState(window.localStorage.getItem(STORAGE_KEY));
  } catch {
    return { ...DEFAULT_STATE };
  }
}

export function saveLeftPanelState(state: LeftPanelState): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, serializeLeftPanelState(state));
  } catch {
    // Blocked or full storage: keep working with in-memory state.
  }
}
