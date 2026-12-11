import { describe, expect, it } from 'vitest';
import { createNode } from './factories';
import { sequentialIds } from './ids';
import type { BpDocument, Node } from './schema';
import { cloneJson, materializeInstance } from './symbols';
import { sampleDocument } from './testing';
import { validateDocument } from './validate';

const STATE = [{ id: 's1', name: 'Default State', overrides: {} }];
const prefixed = (instanceId: string) => (id: string) => `${instanceId}_${id}`;

function add(doc: BpDocument, node: Node): void {
  doc.nodes[node.id] = node;
}

describe('materializeInstance', () => {
  it('copies the master subtree with new ids and sourceIds, leaving the document untouched', () => {
    const doc = sampleDocument();
    const before = cloneJson(doc);
    const result = materializeInstance(doc, 'n12', 'x1', prefixed('x1'));
    expect(doc).toStrictEqual(before);
    expect(result.children).toEqual(['x1_n13', 'x1_n14']);
    expect(Object.keys(result.nodes)).toEqual(['x1_n13', 'x1_n14']);
    expect(result.nodes['x1_n13']).toStrictEqual({ ...doc.nodes['n13'], id: 'x1_n13', sourceId: 'n13' });
  });

  it('accepts a plain IdGenerator', () => {
    const doc = sampleDocument();
    const result = materializeInstance(doc, 'n12', 'x1', sequentialIds('c'));
    expect(result.children).toEqual(['c1', 'c2']);
  });

  it('rewrites children, maskId, interaction ids and override keys; keeps destinationId', () => {
    const doc = sampleDocument();
    add(doc, createNode('ellipse', { id: 'e1' }));
    add(
      doc,
      createNode('group', {
        id: 'g1',
        children: ['e1'],
        maskId: 'e1',
        interactions: [
          {
            id: 'it1',
            trigger: { type: 'tap' },
            action: { type: 'transition', destinationId: 'n8', animation: 'none', easing: 'linear', duration: 0 },
          },
        ],
      }),
    );
    add(doc, createNode('text', { id: 't1' }));
    add(doc, createNode('group', { id: 'cell', children: ['t1'] }));
    add(
      doc,
      createNode('repeatGrid', {
        id: 'rg',
        children: ['cell'],
        columns: 2,
        overrides: { '1,0': { t1: { text: 'b' } } },
      }),
    );
    add(doc, createNode('symbolMaster', { id: 'm2', states: STATE, children: ['g1', 'rg'] }));

    const { children, nodes } = materializeInstance(doc, 'm2', 'x', prefixed('x'));
    expect(children).toEqual(['x_g1', 'x_rg']);
    const group = nodes['x_g1'] as Extract<Node, { type: 'group' }>;
    expect(group.children).toEqual(['x_e1']);
    expect(group.maskId).toBe('x_e1');
    expect(group.interactions?.[0]?.id).toBe('x_it1');
    expect(group.interactions?.[0]?.action).toMatchObject({ destinationId: 'n8' });
    const grid = nodes['x_rg'] as Extract<Node, { type: 'repeatGrid' }>;
    expect(grid.overrides).toEqual({ '1,0': { x_t1: { text: 'b' } } });
    expect(nodes['x_t1']?.sourceId).toBe('t1');
  });

  it('keeps nested copies pointing into the nested master and remaps their overridden keys', () => {
    const doc = sampleDocument();
    // m2 [instance i2 of n12], materialized; then copy m2 for instance x.
    const i2 = createNode('symbolInstance', { id: 'i2', masterId: 'n12', stateId: 's1' });
    const inner = materializeInstance(doc, 'n12', 'i2', prefixed('i2'));
    Object.assign(doc.nodes, inner.nodes);
    i2.children = inner.children;
    i2.overridden = { i2_n14: { text: true } };
    add(doc, i2);
    add(doc, createNode('symbolMaster', { id: 'm2', states: STATE, children: ['i2'] }));

    const { nodes } = materializeInstance(doc, 'm2', 'x', prefixed('x'));
    expect(nodes['x_i2']).toMatchObject({
      type: 'symbolInstance',
      masterId: 'n12',
      sourceId: 'i2',
      children: ['x_i2_n13', 'x_i2_n14'],
      overridden: { x_i2_n14: { text: true } },
    });
    expect(nodes['x_i2_n13']?.sourceId).toBe('n13');

    const instance = createNode('symbolInstance', { id: 'x', masterId: 'm2', stateId: 's1', children: ['x_i2'] });
    Object.assign(doc.nodes, nodes);
    add(doc, instance);
    (doc.nodes['n11'] as Extract<Node, { type: 'artboard' }>).children.push('m2', 'x');
    expect(validateDocument(doc)).toMatchObject({ ok: true });
  });

  it('throws for a non-master or an instance inside its own master', () => {
    const doc = sampleDocument();
    expect(() => materializeInstance(doc, 'n13', 'x')).toThrow(TypeError);
    expect(() => materializeInstance(doc, 'ghost', 'x')).toThrow(/not a symbol master/);
    expect(() => materializeInstance(doc, 'n12', 'n14')).toThrow(/symbol cycle/);
  });

  it('defaults to random ids', () => {
    const { children } = materializeInstance(sampleDocument(), 'n12', 'x');
    expect(children).toHaveLength(2);
    for (const id of children) {
      expect(id).toMatch(/^[0-9A-Za-z]{16}$/);
    }
  });
});
