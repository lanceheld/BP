import type { PlatformFs } from './fs';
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
}

export function isPlatformKind(value: unknown): value is PlatformKind {
  return value === 'tauri' || value === 'web';
}
