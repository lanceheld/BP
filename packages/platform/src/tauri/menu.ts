// The macOS menu bar through Rust (ADR 0018 §2, §3). Rust builds the whole bar once; after that only the label and
// `enabled` of items change, by id, one call at a time.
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

export function createTauriMenuBar(
  invoke: Invoke = coreInvoke,
  createChannel: CreateMenuChannel = (onMessage) => new Channel<string>(onMessage),
): PlatformMenuBar {
  /** What Rust has, as of the last call that succeeded. Null until `menu_set` has. */
  let sent: Map<string, ItemState> | null = null;
  let onCommand: (id: string) => void = () => {};
  /** The newest state that hasn't been looked at yet: states that arrive during a call replace each other. */
  let latest: readonly MenuNode[] | null = null;
  let running: Promise<void> | null = null;
  let isRunning = false;

  async function send(nodes: readonly MenuNode[]): Promise<void> {
    if (sent === null) {
      const channel = createChannel((id) => onCommand(id));
      await invoke('menu_set', { nodes, onCommand: channel });
      sent = collect(nodes);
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
      // Not recorded as sent, so the next change compares with what Rust has.
      console.error('Blank Page: updating the menu failed.', error instanceof Error ? error.message : String(error));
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
