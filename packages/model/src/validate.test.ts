import { describe, expect, it } from 'vitest';
import { createNode } from './factories';
import { sequentialIds } from './ids';
import type { BpDocument, Node } from './schema';
import type { LoadError } from './errors';
import { deserialize } from './serialize';
import { sampleDocument } from './testing';
import {
  checkReferences,
  MAX_ISSUES,
  PLACEMENT_CHECKS,
  REF_FIELDS,
  RESOURCE_FIELDS,
  toPointer,
  validateDocument,
} from './validate';

type Raw = any;

const OTHER_RESOURCE = 'b'.repeat(64);

function node(doc: Raw, id: string): Raw {
  return doc.nodes[id];
}

function addNode(doc: Raw, n: Node): void {
  doc.nodes[n.id] = n;
}

interface Case {
  name: string;
  mutate(doc: Raw): void;
  kind: LoadError['kind'];
  /** Expected [path, code] pairs, in order. */
  issues: [string, string][];
}

const CASES: Case[] = [
  // --- shape (zod) ---
  {
    name: 'bad color',
    mutate: (d) => (node(d, 'n2').fills[0].stops[0].color = 'red'),
    kind: 'schema',
    issues: [['/nodes/n2/fills/0/stops/0/color', 'invalid_format']],
  },
  {
    name: 'uppercase color',
    mutate: (d) => (node(d, 'n4').fills[0].color = '#FFFFFFFF'),
    kind: 'schema',
    issues: [['/nodes/n4/fills/0/color', 'invalid_format']],
  },
  {
    name: 'unknown key',
    mutate: (d) => (node(d, 'n2').colour = '#000000ff'),
    kind: 'schema',
    issues: [['/nodes/n2/colour', 'unrecognized_keys']],
  },
  {
    name: 'unknown top-level key',
    mutate: (d) => (d.extra = true),
    kind: 'schema',
    issues: [['/extra', 'unrecognized_keys']],
  },
  {
    name: 'wrong node type',
    mutate: (d) => (node(d, 'n4').type = 'circle'),
    kind: 'schema',
    issues: [['/nodes/n4/type', 'invalid_union']],
  },
  {
    name: 'missing field',
    mutate: (d) => delete node(d, 'n2').width,
    kind: 'schema',
    issues: [['/nodes/n2/width', 'invalid_type']],
  },
  {
    name: 'wrong value type',
    mutate: (d) => (node(d, 'n2').opacity = '1'),
    kind: 'schema',
    issues: [['/nodes/n2/opacity', 'invalid_type']],
  },
  {
    name: 'opacity out of range',
    mutate: (d) => (node(d, 'n2').opacity = 2),
    kind: 'schema',
    issues: [['/nodes/n2/opacity', 'too_big']],
  },
  {
    name: 'matrix with 5 entries',
    mutate: (d) => node(d, 'n2').transform.pop(),
    kind: 'schema',
    issues: [['/nodes/n2/transform', 'too_small']],
  },
  {
    name: 'polygon with 2 sides',
    mutate: (d) => (node(d, 'n9').sides = 2),
    kind: 'schema',
    issues: [['/nodes/n9/sides', 'too_small']],
  },
  {
    name: 'non-integer polygon sides',
    mutate: (d) => (node(d, 'n9').sides = 3.5),
    kind: 'schema',
    issues: [['/nodes/n9/sides', 'invalid_type']],
  },
  {
    name: 'relative path command',
    mutate: (d) => (node(d, 'n10').d = 'M 0 0 l 10 10'),
    kind: 'schema',
    issues: [['/nodes/n10/d', 'invalid_format']],
  },
  {
    name: 'passThrough on a non-group',
    mutate: (d) => (node(d, 'n2').blendMode = 'passThrough'),
    kind: 'schema',
    issues: [['/nodes/n2/blendMode', 'invalid_value']],
  },
  {
    name: 'children on a non-container',
    mutate: (d) => (node(d, 'n2').children = []),
    kind: 'schema',
    issues: [['/nodes/n2/children', 'unrecognized_keys']],
  },
  {
    name: 'fills on text',
    mutate: (d) => (node(d, 'n5').fills = []),
    kind: 'schema',
    issues: [['/nodes/n5/fills', 'unrecognized_keys']],
  },
  {
    name: 'invalid node id key',
    mutate: (d) => (d.nodes['bad id'] = node(d, 'n7')),
    kind: 'schema',
    issues: [['/nodes/bad id', 'invalid_key']],
  },
  {
    name: 'no pages',
    mutate: (d) => (d.pages = []),
    kind: 'schema',
    issues: [['/pages', 'too_small']],
  },
  {
    name: 'zero-length text run',
    mutate: (d) => (node(d, 'n5').runs[0].length = 0),
    kind: 'schema',
    issues: [['/nodes/n5/runs/0/length', 'too_small']],
  },
  {
    name: 'JSON Pointer escaping of "/" and "~" in keys',
    mutate: (d) => (node(d, 'n2').pluginData = { 'a/b~c': { k: 1 } }),
    kind: 'schema',
    issues: [['/nodes/n2/pluginData/a~1b~0c/k', 'invalid_type']],
  },
  // --- references ---
  {
    name: 'node key differs from id',
    mutate: (d) => (node(d, 'n7').id = 'n77'),
    kind: 'reference',
    issues: [['/nodes/n7/id', 'key_mismatch']],
  },
  {
    name: 'resource key differs from id',
    mutate: (d) => (d.resources['a'.repeat(64)].id = OTHER_RESOURCE),
    kind: 'reference',
    issues: [[`/resources/${'a'.repeat(64)}/id`, 'key_mismatch']],
  },
  {
    name: 'duplicate page id',
    mutate: (d) => d.pages.push({ id: 'p1', name: 'Again', children: [] }),
    kind: 'reference',
    issues: [['/pages/1/id', 'duplicate_id']],
  },
  {
    name: 'duplicate interaction id',
    mutate: (d) =>
      (node(d, 'n7').interactions = [{ id: 'i1', trigger: { type: 'tap' }, action: { type: 'previous' } }]),
    kind: 'reference',
    issues: [['/nodes/n7/interactions/0/id', 'duplicate_id']],
  },
  {
    name: 'dangling child',
    mutate: (d) => node(d, 'n1').children.push('ghost'),
    kind: 'reference',
    issues: [['/nodes/n1/children/3', 'dangling_ref']],
  },
  {
    name: 'dangling page root',
    mutate: (d) => d.pages[0].children.push('ghost'),
    kind: 'reference',
    issues: [['/pages/0/children/3', 'dangling_ref']],
  },
  {
    name: 'two parents',
    mutate: (d) => d.pages[0].children.push('n2'),
    kind: 'reference',
    issues: [['/nodes/n1/children/0', 'multiple_parents']],
  },
  {
    name: 'listed twice by the same parent',
    mutate: (d) => node(d, 'n8').children.push('n9'),
    kind: 'reference',
    issues: [['/nodes/n8/children/2', 'multiple_parents']],
  },
  {
    name: 'cycle',
    mutate: (d) => {
      addNode(d, createNode('group', { id: 'c1', children: ['c2'] }));
      addNode(d, createNode('group', { id: 'c2', children: ['c1'] }));
    },
    kind: 'reference',
    issues: [
      ['/nodes/c1', 'cycle'],
      ['/nodes/c2', 'cycle'],
    ],
  },
  {
    name: 'self-cycle with an unreachable descendant',
    mutate: (d) => {
      addNode(d, createNode('group', { id: 'c1', children: ['c1', 'r1'] }));
      addNode(d, createNode('rectangle', { id: 'r1' }));
    },
    kind: 'reference',
    issues: [['/nodes/c1', 'cycle']],
  },
  {
    name: 'orphan',
    mutate: (d) => addNode(d, createNode('rectangle', { id: 'lost' })),
    kind: 'reference',
    issues: [['/nodes/lost', 'orphan']],
  },
  {
    name: 'orphan subtree reports only its root',
    mutate: (d) => {
      addNode(d, createNode('group', { id: 'og', children: ['oc'] }));
      addNode(d, createNode('ellipse', { id: 'oc' }));
    },
    kind: 'reference',
    issues: [['/nodes/og', 'orphan']],
  },
  {
    name: 'artboard inside a group',
    mutate: (d) => {
      d.pages[0].children.pop();
      node(d, 'n3').children.push('n8');
    },
    kind: 'reference',
    issues: [['/nodes/n3/children/2', 'artboard_not_root']],
  },
  {
    name: 'mask is not a child',
    mutate: (d) => (node(d, 'n3').maskId = 'n2'),
    kind: 'reference',
    issues: [['/nodes/n3/maskId', 'mask_not_child']],
  },
  {
    name: 'dangling mask',
    mutate: (d) => (node(d, 'n3').maskId = 'ghost'),
    kind: 'reference',
    issues: [
      ['/nodes/n3/maskId', 'dangling_ref'],
      ['/nodes/n3/maskId', 'mask_not_child'],
    ],
  },
  {
    name: 'gaps longer than children − 1',
    mutate: (d) => (node(d, 'n3').layout = { stack: { axis: 'vertical', spacing: 8, gaps: [1, 2, 3, 4, 5] } }),
    kind: 'reference',
    issues: [['/nodes/n3/layout/stack/gaps', 'gaps_length_mismatch']],
  },
  {
    name: 'gaps shorter than children − 1',
    mutate: (d) => (node(d, 'n3').layout = { stack: { axis: 'vertical', spacing: 8, gaps: [] } }),
    kind: 'reference',
    issues: [['/nodes/n3/layout/stack/gaps', 'gaps_length_mismatch']],
  },
  {
    name: 'transition to a non-artboard',
    mutate: (d) => (node(d, 'n2').interactions[0].action.destinationId = 'n7'),
    kind: 'reference',
    issues: [['/nodes/n2/interactions/0/action/destinationId', 'wrong_ref_type']],
  },
  {
    name: 'scrollTo a missing node',
    mutate: (d) =>
      (node(d, 'n7').interactions = [
        { id: 'i2', trigger: { type: 'tap' }, action: { type: 'scrollTo', destinationId: 'ghost' } },
      ]),
    kind: 'reference',
    issues: [['/nodes/n7/interactions/0/action/destinationId', 'dangling_ref']],
  },
  {
    name: 'run lengths differ from text length',
    mutate: (d) => (node(d, 'n5').runs[0].length = 5),
    kind: 'reference',
    issues: [['/nodes/n5/runs', 'run_length_mismatch']],
  },
  {
    name: 'text without runs',
    mutate: (d) => (node(d, 'n5').runs = []),
    kind: 'reference',
    issues: [['/nodes/n5/runs', 'run_length_mismatch']],
  },
  {
    name: 'unsorted gradient stops',
    mutate: (d) => node(d, 'n2').fills[0].stops.reverse(),
    kind: 'reference',
    issues: [['/nodes/n2/fills/0/stops/1', 'stops_unsorted']],
  },
  {
    name: 'missing image resource',
    mutate: (d) => (node(d, 'n6').resourceId = OTHER_RESOURCE),
    kind: 'reference',
    issues: [['/nodes/n6/resourceId', 'missing_resource']],
  },
  {
    name: 'missing image-fill resource',
    mutate: (d) => (node(d, 'n2').fills[1].resourceId = OTHER_RESOURCE),
    kind: 'reference',
    issues: [['/nodes/n2/fills/1/resourceId', 'missing_resource']],
  },
  {
    name: 'missing stroke-paint resource',
    mutate: (d) =>
      (node(d, 'n7').strokes[0].paint = {
        type: 'image',
        visible: true,
        resourceId: OTHER_RESOURCE,
        scaleMode: 'cover',
      }),
    kind: 'reference',
    issues: [['/nodes/n7/strokes/0/paint/resourceId', 'missing_resource']],
  },
];

function mutated(mutate: (doc: Raw) => void): string {
  const doc = sampleDocument();
  mutate(doc);
  return JSON.stringify(doc);
}

describe('rejection of malformed documents', () => {
  it('the unmodified sample is valid', () => {
    expect(validateDocument(sampleDocument())).toStrictEqual({ ok: true, doc: sampleDocument() });
  });

  it.each(CASES)('$name', ({ mutate, kind, issues }) => {
    const result = deserialize(mutated(mutate));
    expect(result.ok).toBe(false);
    const error = (result as { error: LoadError }).error;
    expect(error.kind).toBe(kind);
    const got = 'issues' in error ? error.issues.map((i) => [i.path, i.code]) : [];
    expect(got).toEqual(issues);
  });

  it('keeps messages readable', () => {
    const messages = CASES.map(({ name, mutate }) => {
      const result = deserialize(mutated(mutate));
      const error = (result as { error: LoadError }).error;
      return [name, 'issues' in error ? error.issues.map((i) => `${i.path}: ${i.message}`) : error];
    });
    expect(Object.fromEntries(messages)).toMatchSnapshot();
  });

  it.each([
    ['a too-new version', { schemaVersion: 2 }, { kind: 'versionTooNew', found: 2, supported: 1 }],
    ['version 0', { schemaVersion: 0 }, { kind: 'versionInvalid' }],
    ['a string version', { schemaVersion: '1' }, { kind: 'versionInvalid' }],
    ['a fractional version', { schemaVersion: 1.5 }, { kind: 'versionInvalid' }],
    ['no version', { schemaVersion: undefined }, { kind: 'versionInvalid' }],
  ])('rejects %s', (_name, patch, expected) => {
    const result = deserialize(JSON.stringify({ ...sampleDocument(), ...patch }));
    expect(result.ok).toBe(false);
    expect((result as { error: LoadError }).error).toMatchObject(expected);
  });

  it.each(['[]', 'null', '42', '"doc"'])('rejects non-object JSON %s', (json) => {
    const result = deserialize(json);
    expect((result as { error: LoadError }).error.kind).toBe('versionInvalid');
  });

  it('rejects a non-object at the shape stage when called directly', () => {
    const result = validateDocument(null);
    expect(result).toMatchObject({ ok: false, kind: 'schema', issues: [{ path: '', code: 'invalid_type' }] });
  });
});

describe('issue limits', () => {
  it(`returns at most ${MAX_ISSUES} shape issues`, () => {
    const doc: Raw = sampleDocument();
    node(doc, 'n2').fills = Array.from({ length: 80 }, () => ({ type: 'solid', visible: true, color: 'red' }));
    const result = validateDocument(doc);
    expect(!result.ok && result.issues.length).toBe(MAX_ISSUES);
  });

  it(`returns at most ${MAX_ISSUES} reference issues`, () => {
    const doc: Raw = sampleDocument();
    for (let i = 0; i < 80; i++) {
      addNode(doc, createNode('rectangle', { id: `lost${i}` }));
    }
    expect(checkReferences(doc)).toHaveLength(MAX_ISSUES);
  });
});

describe('toPointer', () => {
  it('follows RFC 6901', () => {
    expect(toPointer([])).toBe('');
    expect(toPointer(['nodes', 'a/b', 0, 'm~n'])).toBe('/nodes/a~1b/0/m~0n');
  });

  it('truncates long segments and escapes control characters', () => {
    expect(toPointer(['x'.repeat(64)])).toBe('/' + 'x'.repeat(64));
    expect(toPointer(['x'.repeat(65)])).toBe('/' + 'x'.repeat(64) + '…');
    expect(toPointer(['a\nb\u0000c\u0085d\u2028e'])).toBe('/a\\u000ab\\u0000c\\u0085d\\u2028e');
  });
});

describe('hostile input (bounded, escaped errors)', () => {
  const MB = 1024 * 1024;
  const HUGE = 'k\n\u0000\u2028\u0085'.padEnd(MB, 'x');
  // oxlint-disable-next-line no-control-regex -- detecting control chars is the point
  const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
  const LIMIT = 200;

  function withHugeNodeKey(): Raw {
    const doc: Raw = sampleDocument();
    doc.nodes[HUGE] = doc.nodes.n7;
    return doc;
  }

  it.each([
    ['a 1 MB schemaVersion string', () => ({ ...sampleDocument(), schemaVersion: HUGE })],
    ['a 1 MB schemaVersion object', () => ({ ...sampleDocument(), schemaVersion: { [HUGE]: HUGE } })],
    ['a 1 MB schemaVersion array', () => ({ ...sampleDocument(), schemaVersion: [HUGE] })],
    ['a 1 MB unknown top-level key', () => ({ ...sampleDocument(), [HUGE]: 1 })],
    [
      'a 1 MB unknown node key',
      () => {
        const doc: Raw = sampleDocument();
        doc.nodes.n2[HUGE] = HUGE;
        return doc;
      },
    ],
    ['a 1 MB nodes record key', withHugeNodeKey],
  ])('%s yields short paths and messages with control characters escaped', (_name, build) => {
    const result = deserialize(JSON.stringify(build()));
    expect(result.ok).toBe(false);
    const error = (result as { error: LoadError }).error;
    const texts = 'issues' in error ? error.issues.flatMap((i) => [i.path, i.message]) : [JSON.stringify(error)];
    expect(texts.length).toBeGreaterThan(0);
    for (const text of texts) {
      expect(text.length).toBeLessThanOrEqual(LIMIT);
      expect(text).not.toMatch(CONTROL);
    }
  });
});

describe('scale', () => {
  // Correctness at scale only; the timing budget (10k nodes < 100 ms) is a #55 benchmark, not a unit test.
  it('validates a 10k-node document', () => {
    const ids = sequentialIds('n');
    const doc: BpDocument = sampleDocument();
    const artboard = createNode('artboard', {}, ids);
    artboard.id = 'big';
    for (let i = 0; i < 10_000; i++) {
      const rect = createNode('rectangle', { transform: [1, 0, 0, 1, i, i] }, ids);
      rect.id = `r${i}`;
      doc.nodes[rect.id] = rect;
      artboard.children.push(rect.id);
    }
    doc.nodes[artboard.id] = artboard;
    doc.pages[0]?.children.push(artboard.id);
    expect(validateDocument(doc).ok).toBe(true);
  });
});

describe('table-driven reference checks', () => {
  it('RESOURCE_FIELDS rejects a dangling image resourceId', () => {
    const doc = sampleDocument();
    const n6 = doc.nodes['n6'] as Extract<Node, { type: 'image' }>;
    n6.resourceId = OTHER_RESOURCE;
    expect(RESOURCE_FIELDS.flatMap((r) => r.collect(n6)).map((r) => r.id)).toEqual([OTHER_RESOURCE]);
    expect(checkReferences(doc).map((i) => [i.path, i.code])).toEqual([['/nodes/n6/resourceId', 'missing_resource']]);
  });

  it('PLACEMENT_CHECKS rejects a non-child maskId', () => {
    const doc = sampleDocument();
    const n3 = doc.nodes['n3'] as Extract<Node, { type: 'group' }>;
    n3.maskId = 'n2';
    expect(PLACEMENT_CHECKS.find((c) => c.code === 'mask_not_child')?.check(n3)).toHaveLength(1);
    expect(checkReferences(doc).map((i) => [i.path, i.code])).toEqual([['/nodes/n3/maskId', 'mask_not_child']]);
  });

  it('exposes the field tables', () => {
    expect(REF_FIELDS.map((r) => r.field)).toEqual(['maskId', 'destinationId']);
  });
});
