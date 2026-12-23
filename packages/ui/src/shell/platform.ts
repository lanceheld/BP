export type OsId = 'windows' | 'mac' | 'linux';

const OS_IDS: readonly OsId[] = ['windows', 'mac', 'linux'];

/** The subset of `Navigator` that platform detection reads. */
export interface NavigatorLike {
  userAgentData?: { platform?: string };
  platform?: string;
  userAgent?: string;
}

/** Classify the host OS from the first non-empty of userAgentData.platform, platform and userAgent. */
export function detectOs(nav: NavigatorLike): OsId {
  const raw = [nav.userAgentData?.platform, nav.platform, nav.userAgent].find((s) => typeof s === 'string' && s !== '');
  const text = (raw ?? '').toLowerCase();
  if (text.includes('mac') || text.includes('iphone') || text.includes('ipad')) {
    return 'mac';
  }
  if (text.includes('win')) {
    return 'windows';
  }
  return 'linux';
}

/** Parse `?os=windows|mac|linux` from a query string; anything else is ignored. */
export function parseOsOverride(search: string): OsId | null {
  const value = new URLSearchParams(search).get('os');
  return OS_IDS.find((id) => id === value) ?? null;
}

/** Detection, with the URL override applied only when `allowOverride` is true. */
export function resolveOs(nav: NavigatorLike, search: string, allowOverride: boolean): OsId {
  return (allowOverride ? parseOsOverride(search) : null) ?? detectOs(nav);
}

/** Resolve the OS for the running page. The override is honored in dev and `e2e` builds only. */
export function currentOs(): OsId {
  if (typeof navigator === 'undefined') {
    return 'linux';
  }
  const allow = import.meta.env.DEV || import.meta.env.MODE === 'e2e';
  const search = typeof location === 'undefined' ? '' : location.search;
  return resolveOs(navigator as NavigatorLike, search, allow);
}

/** Home shows at launch unless `?home=0` says not to and `allowOverride` is true (docs/ui/home-screen.md section 2). */
export function resolveShowHome(search: string, allowOverride: boolean): boolean {
  return !(allowOverride && new URLSearchParams(search).get('home') === '0');
}

/** For the running page. The override is honored in dev and `e2e` builds only, and only changes what shows at launch. */
export function showHomeAtLaunch(): boolean {
  const allow = import.meta.env.DEV || import.meta.env.MODE === 'e2e';
  const search = typeof location === 'undefined' ? '' : location.search;
  return resolveShowHome(search, allow);
}
