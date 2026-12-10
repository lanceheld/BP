/**
 * Abstraction over Tauri and browser APIs. Only `kind` exists so far; file system,
 * dialogs, menus, fonts and clipboard are added by later issues (see docs/ARCHITECTURE.md).
 */
export type PlatformKind = 'tauri' | 'web';

export interface Platform {
  readonly kind: PlatformKind;
}

export function isPlatformKind(value: unknown): value is PlatformKind {
  return value === 'tauri' || value === 'web';
}
