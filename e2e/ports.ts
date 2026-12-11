/** Ports the E2E web servers listen on. Shared by playwright.config.ts and the specs. */
export const WEB_PORT = 4173;
// Desktop's dev server uses Tauri's fixed port 1420; E2E previews the built bundle on its own port.
export const DESKTOP_PORT = 4174;
