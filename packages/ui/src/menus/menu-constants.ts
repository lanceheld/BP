import { EXIT_HINT } from '../document/strings';
import type { AppCommandId } from '../commands/app-commands';

/** Shortcuts that are shown but never bound: the window manager handles the key (docs/ui/app-menu.md section 11). */
export const DISPLAY_ONLY_HINTS: Readonly<Partial<Record<AppCommandId, string>>> = { 'app.exit': EXIT_HINT };

/** The pointer heading to a submenu keeps it open this long after its last move in the cone. */
export const GRACE_MS = 300;
