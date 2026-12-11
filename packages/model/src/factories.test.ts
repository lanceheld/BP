import { describe, expect, it } from 'vitest';
import { createDocument, createNode, createPage } from './factories';
import { randomIds, sequentialIds } from './ids';
import { NODE_TYPES, NodeSchema } from './schema';
import { validateDocument } from './validate';

const RESOURCE = 'c'.repeat(64);

describe('ids', () => {
  it('sequentialIds counts from 1 with a prefix', () => {
    const ids = sequentialIds('x');
    expect([ids(), ids(), ids()]).toEqual(['x1', 'x2', 'x3']);
    expect(sequentialIds()()).toBe('n1');
  });

  it('randomIds gives 16 base62 chars and does not repeat', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 1000; i++) {
      const id = randomIds();
      expect(id).toMatch(/^[0-9A-Za-z]{16}$/);
      seen.add(id);
    }
    expect(seen.size).toBe(1000);
  });
});

describe('factories', () => {
  it('createDocument makes a valid document with one empty page', () => {
    const doc = createDocument(sequentialIds('d'));
    expect(doc).toStrictEqual({
      schemaVersion: 1,
      id: 'd1',
      pages: [{ id: 'd2', name: 'Page 1', children: [] }],
      nodes: {},
      resources: {},
    });
    expect(validateDocument(doc).ok).toBe(true);
  });

  it('createDocument and createPage default to random ids', () => {
    expect(createDocument().id).toMatch(/^[0-9A-Za-z]{16}$/);
    expect(createPage('Other')).toMatchObject({ name: 'Other', children: [] });
  });

  it.each(NODE_TYPES)('createNode("%s") passes the node schema', (type) => {
    const node = createNode(type, type === 'image' ? { resourceId: RESOURCE } : {}, sequentialIds());
    expect(node.type).toBe(type);
    expect(node.id).toBe('n1');
    expect(NodeSchema.safeParse(node).success).toBe(true);
  });

  it('applies props, keeps an explicit id and drops undefined props', () => {
    const node = createNode('rectangle', { id: 'mine', width: 5, exportMark: undefined });
    expect(node.id).toBe('mine');
    expect(node.width).toBe(5);
    expect('exportMark' in node).toBe(false);
  });

  it('requires a resourceId for images', () => {
    expect(() => createNode('image')).toThrow(/resourceId/);
  });
});
