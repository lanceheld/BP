// Test-only: a small `.bp` file with two image resources, ids in order.
import { sha256Hex, writeBp } from '@bp/io';
import { createDocument, createNode } from '@bp/model';

export async function sampleFile() {
  const document = createDocument();
  document.nodes = { a: { ...createNode('artboard'), id: 'a', name: 'Sample' } };
  document.pages[0]?.children.push('a');
  const resources = new Map<string, Uint8Array>();
  for (const seed of [1, 2]) {
    const data = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, seed, seed + 1]);
    const id = await sha256Hex(data);
    resources.set(id, data);
    document.resources[id] = { id, kind: 'image', mime: 'image/png', byteLength: data.length, width: 1, height: 1 };
  }
  return { bytes: await writeBp(document, resources), document, resources };
}
