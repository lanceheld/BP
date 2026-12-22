import type { PlatformFs } from './fs';
import type { PlatformMenuBar } from './menu';
import type { PlatformRecent } from './recent';
import type { PlatformRecovery } from './recovery';
import type { PlatformWindow } from './window';

/**
 * Abstraction over Tauri and browser APIs. Dialogs, menus, fonts and clipboard are added by
 * later issues (see docs/ARCHITECTURE.md).
 */
export type PlatformKind = 'tauri' | 'web';

export interface Platform {
  readonly kind: PlatformKind;
  readonly fs: PlatformFs;
  readonly window: PlatformWindow;
  /** Recovery copies of unsaved work (ADR 0021). */
  readonly recovery: PlatformRecovery;
  /** Files opened or saved lately, for File > Open Recent and the Home screen (ADR 0022). */
  readonly recent: PlatformRecent;
  /** The system's menu bar (ADR 0018): null where there is none (web), and `ui` shows the hamburger menu instead. */
  readonly menuBar: PlatformMenuBar | null;
}

export function isPlatformKind(value: unknown): value is PlatformKind {
  return value === 'tauri' || value === 'web';
}
