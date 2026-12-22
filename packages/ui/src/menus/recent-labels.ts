// Labels and tooltips of File > Open Recent's rows (docs/ui/open-recent.md section 2). Names and paths come from disk,
// so everything shown is cleaned like a file name; labels stay under the 200 characters the native menu takes
// (ADR 0018 §2), so one long path can't fail the whole bar.
import type { RecentFile } from '@bp/platform';
import { shortDisplayName, visibleText } from '../document/display-name';
import type { OsId } from '../shell/platform';

/** Between a name and its folders: space, em dash, space. */
export const FOLDER_SEPARATOR = ' \u2014 ';
/**
 * The longest folder suffix, in code points. A label is at most 80 (`shortDisplayName`), so a label with its suffix is
 * at most 143, under the native menu's 200.
 */
export const MAX_FOLDER_SUFFIX = 60;

const separatorOf = (os: OsId): string => (os === 'windows' ? '\\' : '/');

/** A location's folders, outermost first, each cleaned; folders with nothing visible are left out. */
function foldersOf(location: string | undefined, os: OsId): string[] {
  if (location === undefined) {
    return [];
  }
  return location
    .split(os === 'windows' ? /[\\/]/ : '/')
    .map(visibleText)
    .filter((folder): folder is string => folder !== null);
}

/** Folders are added from the right until they differ, so the start of the suffix is what tells two rows apart. */
function bound(suffix: string): string {
  const chars = Array.from(suffix);
  return chars.length > MAX_FOLDER_SUFFIX ? `${chars.slice(0, MAX_FOLDER_SUFFIX - 1).join('')}…` : suffix;
}

/**
 * One label per entry, in order: the cleaned, shortened name, and for entries whose label another entry also has, as
 * many parent folders (from `location`, so desktop only) as it takes to tell them apart: `Index.bp — App/Mobile`.
 */
export function recentLabels(entries: readonly RecentFile[], os: OsId): string[] {
  const labels = entries.map((entry) => shortDisplayName(entry.name));
  const folders = entries.map((entry) => foldersOf(entry.location, os));
  const groups = new Map<string, number[]>();
  labels.forEach((label, index) => {
    const group = groups.get(label);
    if (group === undefined) {
      groups.set(label, [index]);
    } else {
      group.push(index);
    }
  });
  const separator = separatorOf(os);
  for (const group of groups.values()) {
    if (group.length < 2) {
      continue;
    }
    const suffix = (index: number, depth: number): string => (folders[index] as string[]).slice(-depth).join(separator);
    const deepest = Math.max(...group.map((index) => (folders[index] as string[]).length));
    let depth = 1;
    while (depth < deepest && new Set(group.map((index) => suffix(index, depth))).size < group.length) {
      depth += 1;
    }
    for (const index of group) {
      const folder = suffix(index, depth);
      if (folder !== '') {
        labels[index] = `${labels[index] as string}${FOLDER_SEPARATOR}${bound(folder)}`;
      }
    }
  }
  return labels;
}

/** The row's tooltip on desktop: the full path, cleaned, not shortened. Undefined without a location (the web). */
export function recentTitle(entry: RecentFile, os: OsId): string | undefined {
  if (entry.location === undefined) {
    return undefined;
  }
  const separator = separatorOf(os);
  const path = entry.location.endsWith(separator)
    ? `${entry.location}${entry.name}`
    : `${entry.location}${separator}${entry.name}`;
  return visibleText(path) ?? undefined;
}
