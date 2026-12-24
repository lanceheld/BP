// The worker's entry: one request in, one reply out. Vite emits it as its own chunk (see `worker-reader.ts`).
import { handleRead } from './handler';
import type { ReadRequest } from './protocol';

// The package is typed with the DOM library, not the worker one: only what is used here.
declare const self: {
  onmessage: ((event: { data: ReadRequest }) => void) | null;
  postMessage(message: unknown, transfer: ArrayBuffer[]): void;
};

self.onmessage = ({ data }) => {
  void handleRead(data).then(({ reply, transfer }) => self.postMessage(reply, transfer));
};
