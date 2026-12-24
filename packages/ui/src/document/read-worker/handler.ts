// What the read worker does with one request (#81). No worker globals, so tests call it in Node.
import { readBp } from '@bp/io';
import { toWire, type ReadReply, type ReadRequest } from './protocol';

export async function handleRead({ bytes, options }: ReadRequest): Promise<{
  reply: ReadReply;
  transfer: ArrayBuffer[];
}> {
  try {
    const result = await readBp(bytes, options);
    // Resources can share a buffer, and a buffer listed twice throws `DataCloneError`.
    const buffers = new Set<ArrayBuffer>();
    for (const data of result.resources.values()) {
      buffers.add(data.buffer as ArrayBuffer);
    }
    return { reply: { ok: true, result }, transfer: [...buffers] };
  } catch (error) {
    return { reply: { ok: false, error: toWire(error) }, transfer: [] };
  }
}
