// What a click on the canvas picks (ADR 0004 §4, ADR 0019 §5). Pure: no DOM, no React.
import type { Selection, SelectionInput } from '@bp/commands';
import type { BpDocument, NodeId } from '@bp/model';
import type { CanvasHit } from './CanvasView';

export interface Pick {
  readonly id: NodeId;
  /** The deep-select scope the pick keeps, or null for the top level. */
  readonly focusedGroupId: NodeId | null;
}

const isArtboard = (doc: BpDocument, id: NodeId | undefined): boolean =>
  id !== undefined && Object.hasOwn(doc.nodes, id) && doc.nodes[id]?.type === 'artboard';

/**
 * What a plain click picks (ADR 0004 §4); #18 reuses it. Null for nothing, and for a handle. A title gives its
 * artboard. Inside the focused group, the next node below it on the hit's path, keeping that scope. Otherwise the
 * top-level object: `path[0]`, or `path[1]` when `path[0]` is an artboard and the hit is inside it (a group, not its
 * member). The artboard's own background gives the artboard.
 */
export function pickNode(doc: BpDocument, hit: CanvasHit | null, focusedGroupId: NodeId | null): Pick | null {
  if (hit === null || hit.kind === 'handle') {
    return null;
  }
  if (hit.kind === 'artboardTitle') {
    return { id: hit.id, focusedGroupId: null };
  }
  const { path } = hit.hit;
  if (focusedGroupId !== null) {
    const at = path.indexOf(focusedGroupId);
    const next = at < 0 ? undefined : path[at + 1];
    if (next !== undefined) {
      return { id: next, focusedGroupId };
    }
  }
  const [first, second] = path;
  if (first === undefined) {
    return null;
  }
  return { id: isArtboard(doc, first) && second !== undefined ? second : first, focusedGroupId: null };
}

/**
 * The selection a right-click makes before the context menu opens (docs/ui/context-menus.md section 4), or null to leave
 * it as it is. A handle changes nothing; neither does a hit with a selected node on its path, but a selected artboard
 * counts only when the hit is the artboard itself (its background or title). Otherwise the pick, or an empty selection
 * when there is none. Modifier keys are ignored: they never add to the selection.
 */
export function selectionForContextMenu(
  doc: BpDocument,
  hit: CanvasHit | null,
  selection: Selection,
): SelectionInput | null {
  if (hit?.kind === 'handle') {
    return null;
  }
  if (hit !== null) {
    const path = hit.kind === 'artboardTitle' ? [hit.id] : hit.hit.path;
    const target = path[path.length - 1];
    const selected = new Set(selection.ids);
    if (path.some((id) => selected.has(id) && (id === target || !isArtboard(doc, id)))) {
      return null;
    }
  }
  const pick = pickNode(doc, hit, selection.focusedGroupId);
  return pick === null ? { ids: [], focusedGroupId: null } : { ids: [pick.id], focusedGroupId: pick.focusedGroupId };
}
