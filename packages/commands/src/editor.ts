import { type BpDocument, type IdGenerator, type NodeId, randomIds, validateDocument } from '@bp/model';
import { applyPatches, enablePatches, freeze, type Patch, produceWithPatches } from 'immer';
import { type Command, CommandError, type CommandArgsMap, CommandValidationError } from './command';
import { compactPatches, History, type HistoryEntry } from './history';
import type { CommandRegistry } from './registry';
import {
  emptySelection,
  mergeSelection,
  normalizeSelection,
  sameSelection,
  type Selection,
  type SelectionInput,
} from './selection';

enablePatches();

export type DispatchResult = { ok: true; recorded: boolean } | { ok: false; error: CommandError };

export interface EditorState {
  /** Frozen. */
  readonly document: BpDocument;
  /** Frozen. */
  readonly selection: Selection;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly undoLabel: string | null;
  readonly redoLabel: string | null;
  readonly dirty: boolean;
  readonly inGesture: boolean;
}

/**
 * `patches` are the document patches just applied (inverse ones for undo and cancel), `[]` when
 * only selection or editor metadata changed, `null` for reset (everything changed). `meta` covers
 * beginGesture, an empty endGesture and markSaved.
 */
export interface EditorChange {
  readonly source: 'command' | 'undo' | 'redo' | 'cancel' | 'selection' | 'reset' | 'meta';
  readonly patches: readonly Patch[] | null;
}

export interface EditorOptions {
  document: BpDocument;
  registry: CommandRegistry;
  ids?: IdGenerator;
  /** Defaults: Infinity, 500_000. */
  history?: { maxEntries?: number; maxPatchOps?: number };
  /** Default 'off'. */
  validate?: 'off' | 'commit' | 'every';
}

/** A committed state of the editor, taken with `savePoint()` before an async save (ADR 0014 §2). */
export interface SavePoint {
  /** The last committed document: excludes an open gesture's changes. Write exactly this. */
  readonly document: BpDocument;
}

export interface Editor {
  getState(): EditorState;
  subscribe(listener: (state: EditorState, change: EditorChange) => void): () => void;
  dispatch<K extends keyof CommandArgsMap>(type: K, args: CommandArgsMap[K]): DispatchResult;
  dispatchCommand(command: Command): DispatchResult;
  undo(): boolean;
  /** False when nothing to do. */
  redo(): boolean;
  beginGesture(label?: string): void;
  endGesture(): void;
  cancelGesture(): void;
  /** Selection-only change; never a history entry. */
  setSelection(next: SelectionInput): void;
  /** Replaces the document (File > Open / New): clears history and selection, marks clean. Freezes `document` in place. */
  reset(document: BpDocument): void;
  /** The state to write to a file; pass it to `markSaved` once written. Changes nothing and notifies nobody. */
  savePoint(): SavePoint;
  /**
   * Makes `point` (default: `savePoint()`) the clean state, so changes made since it was taken stay dirty. Ignored
   * when the document was `reset()` after the point was taken.
   */
  markSaved(point?: SavePoint): void;
  getLastCommand(): Command | null;
}

interface Gesture {
  /** The document when the gesture began (frozen, so this copies nothing). */
  readonly documentBefore: BpDocument;
  readonly label: string | undefined;
  firstLabel: string | undefined;
  patches: Patch[];
  inversePatches: Patch[];
  readonly selectionBefore: Selection;
}

/** Ids of nodes touched by patches (paths `['nodes', id, ...]`), for renderer invalidation. */
export function changedNodeIds(patches: readonly Patch[]): Set<NodeId> {
  const out = new Set<NodeId>();
  for (const p of patches) {
    if (p.path[0] === 'nodes' && typeof p.path[1] === 'string') {
      out.add(p.path[1]);
    }
  }
  return out;
}

/** True when a patch can add, remove or re-parent nodes, so the selection may need pruning. */
function mayPrune(patches: readonly Patch[]): boolean {
  return patches.some((p) => p.path[0] !== 'nodes' || p.path.length <= 2 || p.path.includes('children'));
}

export function createEditor(opts: EditorOptions): Editor {
  const { registry } = opts;
  const ids = opts.ids ?? randomIds;
  const validateMode = opts.validate ?? 'off';
  const history = new History({
    maxEntries: opts.history?.maxEntries ?? Infinity,
    maxPatchOps: opts.history?.maxPatchOps ?? 500_000,
  });
  const listeners = new Set<(state: EditorState, change: EditorChange) => void>();

  let doc: BpDocument;
  let selection: Selection;
  let savedId = 0;
  /** The history entry of each save point. Replaced on reset, when entry ids start to mean something else. */
  let savePoints = new WeakMap<SavePoint, number>();
  let nextEntryId = 1;
  let gesture: Gesture | null = null;
  let lastCommand: Command | null = null;
  let state: EditorState;

  function buildState(): EditorState {
    const top = history.undoTop;
    const redoTop = history.redoTop;
    const gestureHasPatches = gesture !== null && gesture.patches.length > 0;
    return Object.freeze({
      document: doc,
      selection,
      canUndo: top !== undefined || gesture !== null,
      canRedo: gesture === null && redoTop !== undefined,
      undoLabel: gesture !== null ? gestureLabel(gesture) : (top?.label ?? null),
      redoLabel: gesture === null ? (redoTop?.label ?? null) : null,
      dirty: gestureHasPatches || (top?.id ?? history.baseId) !== savedId,
      inGesture: gesture !== null,
    });
  }

  function commit(change: EditorChange): void {
    state = buildState();
    for (const listener of [...listeners]) {
      listener(state, change);
    }
  }

  function gestureLabel(g: Gesture): string | null {
    return g.label ?? g.firstLabel ?? null;
  }

  function load(next: BpDocument): void {
    doc = freeze(next, true);
    selection = emptySelection(doc);
    history.clear();
    savedId = 0;
    savePoints = new WeakMap();
    gesture = null;
    lastCommand = null;
  }

  function check(next: BpDocument): void {
    const result = validateDocument(next);
    if (!result.ok) {
      throw new CommandValidationError(result.issues);
    }
  }

  function executeCommand(command: Command): DispatchResult {
    const def = registry.get(command.type);
    if (!def) {
      return { ok: false, error: new CommandError('unknown_command', `unknown command "${command.type}"`) };
    }
    if (def.isArgs && !def.isArgs(command.args)) {
      return { ok: false, error: new CommandError('invalid_args', `invalid arguments for "${command.type}"`) };
    }
    const selectionBefore = selection;
    let requested: Selection | null = null;
    let produced: [BpDocument, Patch[], Patch[]];
    try {
      produced = produceWithPatches(doc, (draft) => {
        def.run(draft, command.args, {
          selection: selectionBefore,
          setSelection: (input) => {
            requested = mergeSelection(requested ?? selectionBefore, input);
          },
          ids,
        });
      }) as [BpDocument, Patch[], Patch[]];
    } catch (error) {
      if (error instanceof CommandError) {
        return { ok: false, error };
      }
      throw error;
    }
    const [nextDoc, patches, inversePatches] = produced;
    let nextSelection = selection;
    if (requested !== null) {
      nextSelection = resolveSelection(nextDoc, requested);
    } else if (mayPrune(patches)) {
      nextSelection = resolveSelection(nextDoc, selection);
    }
    if (patches.length === 0) {
      if (nextSelection !== selection) {
        selection = nextSelection;
        commit({ source: 'selection', patches: [] });
      }
      lastCommand = command;
      return { ok: true, recorded: false };
    }

    if (validateMode === 'every' || (validateMode === 'commit' && gesture === null)) {
      check(nextDoc);
    }
    const label = typeof def.label === 'function' ? def.label(command.args) : def.label;
    lastCommand = command;
    doc = nextDoc;
    selection = nextSelection;
    if (gesture) {
      gesture.firstLabel ??= label;
      gesture.patches.push(...patches);
      gesture.inversePatches.unshift(...inversePatches);
      history.clearRedo(); // the first patch-producing dispatch in a gesture clears redo
    } else {
      history.push({
        id: nextEntryId++,
        label,
        patches,
        inversePatches,
        selectionBefore,
        selectionAfter: nextSelection,
      });
    }
    commit({ source: 'command', patches });
    return { ok: true, recorded: true };
  }

  /** Normalizes `target`, keeping the current selection object when nothing changed. */
  function resolveSelection(forDoc: BpDocument, target: Selection): Selection {
    const normalized = normalizeSelection(forDoc, target);
    return sameSelection(selection, normalized) ? selection : normalized;
  }

  function takeSavePoint(): SavePoint {
    const point: SavePoint = Object.freeze({ document: gesture?.documentBefore ?? doc });
    savePoints.set(point, history.undoTop?.id ?? history.baseId);
    return point;
  }

  function applyEntry(patches: readonly Patch[], target: Selection): void {
    doc = applyPatches(doc, patches as Patch[]);
    selection = resolveSelection(doc, target);
  }

  function cancel(): void {
    const g = gesture as Gesture;
    const inverse = g.inversePatches;
    gesture = null;
    applyEntry(inverse, g.selectionBefore);
    commit({ source: 'cancel', patches: inverse });
  }

  function finish(): void {
    const g = gesture as Gesture;
    if (g.patches.length === 0) {
      gesture = null;
      commit({ source: 'meta', patches: [] });
      return;
    }
    if (validateMode !== 'off') {
      try {
        check(doc);
      } catch (error) {
        cancel();
        throw error;
      }
    }
    const { patches, inversePatches } = compactPatches(g.patches, g.inversePatches);
    gesture = null;
    history.push({
      id: nextEntryId++,
      label: gestureLabel(g) as string,
      patches,
      inversePatches,
      selectionBefore: g.selectionBefore,
      selectionAfter: selection,
    });
    commit({ source: 'command', patches: [] });
  }

  load(opts.document);
  state = buildState();

  const editor: Editor = {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    dispatch(type, args) {
      return executeCommand({ type, args });
    },
    dispatchCommand: executeCommand,
    undo() {
      if (gesture) {
        cancel();
        return true;
      }
      const entry: HistoryEntry | undefined = history.popUndo();
      if (!entry) {
        return false;
      }
      applyEntry(entry.inversePatches, entry.selectionBefore);
      commit({ source: 'undo', patches: entry.inversePatches });
      return true;
    },
    redo() {
      if (gesture) {
        return false;
      }
      const entry = history.popRedo();
      if (!entry) {
        return false;
      }
      applyEntry(entry.patches, entry.selectionAfter);
      commit({ source: 'redo', patches: entry.patches });
      return true;
    },
    beginGesture(label) {
      if (gesture) {
        throw new Error('beginGesture called while a gesture is open');
      }
      gesture = {
        documentBefore: doc,
        label,
        firstLabel: undefined,
        patches: [],
        inversePatches: [],
        selectionBefore: selection,
      };
      commit({ source: 'meta', patches: [] });
    },
    endGesture() {
      if (gesture) {
        finish();
      }
    },
    cancelGesture() {
      if (gesture) {
        cancel();
      }
    },
    setSelection(next) {
      const normalized = resolveSelection(doc, mergeSelection(selection, next));
      if (normalized !== selection) {
        selection = normalized;
        commit({ source: 'selection', patches: [] });
      }
    },
    reset(document) {
      load(document);
      commit({ source: 'reset', patches: null });
    },
    savePoint: takeSavePoint,
    markSaved(point = takeSavePoint()) {
      const id = savePoints.get(point);
      if (id === undefined) {
        return; // taken before a reset
      }
      savedId = id;
      commit({ source: 'meta', patches: [] });
    },
    getLastCommand: () => lastCommand,
  };
  return editor;
}
