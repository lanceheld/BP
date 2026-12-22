// The macOS menu bar through Rust (ADR 0018 §2, §3). Rust builds the whole bar with `menu_set`; after that only the
// label and `enabled` of items change, by id, one call at a time. When the structure changes (the number of Open Recent
// rows, ADR 0022 §6), or an update fails, the whole bar is sent again. `show` resolves once Rust has the nodes it was
// given or newer ones, so the page can tell which rows the bar shows.
import { Channel, invoke as coreInvoke } from '@tauri-apps/api/core';
import type { MenuNode, PlatformMenuBar } from '../menu';
import type { Invoke } from './fs';

/** Makes the channel on which Rust sends the id of a chosen item; injectable for tests. */
export type CreateMenuChannel = (onMessage: (id: string) => void) => unknown;

interface ItemState {
  label: string;
  enabled: boolean;
}

function collect(nodes: readonly MenuNode[], into = new Map<string, ItemState>()): Map<string, ItemState> {
  for (const node of nodes) {
    if (node.kind === 'item') {
      into.set(node.id, { label: node.label, enabled: node.enabled });
    } else if (node.kind === 'submenu') {
      collect(node.items, into);
    }
  }
  return into;
}

/** What makes the structure: kinds, ids and roles, in order. Labels, keys and `enabled` are left out. */
function structureKey(nodes: readonly MenuNode[]): string {
  return nodes
    .map((node) => {
      switch (node.kind) {
        case 'item':
          return `i:${node.id}`;
        case 'submenu':
          return `m:${node.id}[${structureKey(node.items)}]`;
        case 'separator':
          return 's';
        case 'system':
          return `r:${node.role}`;
      }
    })
    .join(',');
}

export function createTauriMenuBar(
  invoke: Invoke = coreInvoke,
  createChannel: CreateMenuChannel = (onMessage) => new Channel<string>(onMessage),
): PlatformMenuBar {
  /** What Rust has, as of the last call that succeeded. Null until `menu_set` has. */
  let sent: Map<string, ItemState> | null = null;
  /** The structure of what `menu_set` last sent. */
  let sentKey = '';
  let onCommand: (id: string) => void = () => {};
  /** The newest state that hasn't been looked at yet: states that arrive during a call replace each other. */
  let latest: readonly MenuNode[] | null = null;
  let running: Promise<void> | null = null;
  let isRunning = false;

  /**
   * Sends the whole bar. Each call gets a new channel: Rust drops the one it had, and Tauri then ends that channel on
   * the page's side, so it can't be passed again.
   */
  async function set(nodes: readonly MenuNode[]): Promise<void> {
    const channel = createChannel((id) => onCommand(id));
    await invoke('menu_set', { nodes, onCommand: channel });
    sent = collect(nodes);
    sentKey = structureKey(nodes);
  }

  async function send(nodes: readonly MenuNode[]): Promise<void> {
    if (sent === null || structureKey(nodes) !== sentKey) {
      await set(nodes);
      return;
    }
    const items: { id: string; label: string; enabled: boolean }[] = [];
    for (const [id, now] of collect(nodes)) {
      const before = sent.get(id);
      if (before !== undefined && (before.label !== now.label || before.enabled !== now.enabled)) {
        items.push({ id, ...now });
      }
    }
    if (items.length === 0) {
      return;
    }
    try {
      await invoke('menu_update', { items });
      for (const { id, label, enabled } of items) {
        sent.set(id, { label, enabled });
      }
    } catch (error) {
      // Rust may now have some of the items and not others. The whole bar is sent again, so that what `show` resolves
      // with is what the bar shows; if that fails too, `show` rejects (ADR 0018 §7: the page falls back to the
      // hamburger).
      console.error('Blank Page: updating the menu failed.', error instanceof Error ? error.message : String(error));
      await set(nodes);
    }
  }

  async function drain(): Promise<void> {
    try {
      while (latest !== null) {
        const nodes = latest;
        latest = null;
        await send(nodes);
      }
    } finally {
      isRunning = false; // in the same step as the loop's last check, so no state can be left behind
    }
  }

  return {
    show(nodes, next) {
      onCommand = next;
      latest = nodes;
      if (!isRunning) {
        isRunning = true;
        running = drain();
      }
      return running ?? Promise.resolve();
    },
  };
}
