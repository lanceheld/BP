import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createDocument } from './factories';
import { NODE_TYPES, type Node } from './schema';
import { sequentialIds } from './ids';
import { canonicalStringify, deserialize, serialize } from './serialize';
import { arbDocument, reverseKeyOrder, sampleDocument } from './testing';
import { validateDocument } from './validate';

const RUNS = { numRuns: 200 };

describe('canonicalStringify', () => {
  it('sorts keys by code unit at every level and keeps array order', () => {
    expect(canonicalStringify({ b: 1, a: { d: [3, 1, 2], c: null }, B: true, _: 'x' })).toBe(
      '{"B":true,"_":"x","a":{"c":null,"d":[3,1,2]},"b":1}',
    );
  });

  it('sorts integer-like keys as strings, not numerically', () => {
    expect(canonicalStringify({ '10': 1, '9': 2, a: 3 })).toBe('{"10":1,"9":2,"a":3}');
  });

  it('writes -0 as 0, omits undefined members and nulls undefined array items', () => {
    expect(canonicalStringify({ z: -0, u: undefined, a: [undefined, -0] })).toBe('{"a":[null,0],"z":0}');
  });

  it('pretty-prints with 2-space indent like JSON.stringify', () => {
    const value = { b: [1, { c: 'x' }], a: {}, e: [] };
    expect(canonicalStringify(value, true)).toBe(JSON.stringify({ a: {}, b: [1, { c: 'x' }], e: [] }, null, 2));
  });

  it('escapes strings, including lone surrogates, so they round-trip', () => {
    const value = { s: 'a"\\\n\u0000\ud800' };
    expect(JSON.parse(canonicalStringify(value))).toEqual(value);
  });

  it.each([NaN, Infinity, -Infinity])('rejects non-finite number %s', (n) => {
    expect(() => canonicalStringify({ n })).toThrow(TypeError);
  });

  it.each([() => 1, Symbol('s'), 1n])('rejects non-JSON value %s', (v) => {
    expect(() => canonicalStringify({ v })).toThrow(TypeError);
  });
});

describe('serialize / deserialize', () => {
  it('round-trips the sample document', () => {
    const doc = sampleDocument();
    const result = deserialize(serialize(doc));
    expect(result).toStrictEqual({ ok: true, doc });
  });

  it('round-trips a new empty document', () => {
    const doc = createDocument(sequentialIds('d'));
    expect(deserialize(serialize(doc, { pretty: true }))).toStrictEqual({ ok: true, doc });
  });

  it('reports malformed JSON as a json error', () => {
    const result = deserialize('{"schemaVersion": 1,');
    expect(result.ok).toBe(false);
    expect(!result.ok && result.error.kind).toBe('json');
  });

  it.each(['"__proto__"', '"\\u005f_proto__"'])('rejects a %s key instead of dropping it', (key) => {
    const json = serialize(sampleDocument()).replace('"com.example.plugin"', key);
    expect(deserialize(json)).toStrictEqual({
      ok: false,
      error: { kind: 'json', message: 'the key "__proto__" is not allowed' },
    });
  });

  it('reports a too-new version', () => {
    const json = serialize(sampleDocument()).replace('"schemaVersion":1', '"schemaVersion":7');
    expect(deserialize(json)).toStrictEqual({ ok: false, error: { kind: 'versionTooNew', found: 7, supported: 1 } });
  });
});

describe('properties (fast-check)', () => {
  it('every generated document validates', () => {
    fc.assert(
      fc.property(arbDocument(), (doc) => {
        const result = validateDocument(doc);
        expect(result.ok ? [] : result.issues).toEqual([]);
      }),
      RUNS,
    );
  });

  it('deserialize(serialize(d)) is lossless', () => {
    fc.assert(
      fc.property(arbDocument(), (doc) => {
        const result = deserialize(serialize(doc));
        expect(result).toStrictEqual({ ok: true, doc });
      }),
      RUNS,
    );
  });

  it('serialize is idempotent through a round trip (compact and pretty)', () => {
    fc.assert(
      fc.property(arbDocument(), fc.boolean(), (doc, pretty) => {
        const once = serialize(doc, { pretty });
        const result = deserialize(once);
        if (!result.ok) {
          throw new Error(JSON.stringify(result.error));
        }
        expect(serialize(result.doc, { pretty })).toBe(once);
      }),
      RUNS,
    );
  });

  it('input key order does not change the output', () => {
    fc.assert(
      fc.property(arbDocument(), (doc) => {
        expect(serialize(reverseKeyOrder(doc))).toBe(serialize(doc));
      }),
      RUNS,
    );
  });

  it('generates non-trivial documents', () => {
    const docs = fc.sample(arbDocument({ maxNodes: 30 }), { numRuns: 100, seed: 42 });
    const types = new Set(docs.flatMap((d) => Object.values(d.nodes).map((n) => n.type)));
    expect([...types].sort()).toEqual([...NODE_TYPES].sort());
    expect(docs.some((d) => Object.values(d.nodes).some((n) => n.type === 'group' && n.maskId !== undefined))).toBe(
      true,
    );
    expect(docs.some((d) => Object.values(d.nodes).some((n) => n.type === 'group' && n.children.length > 0))).toBe(
      true,
    );
  });

  it('covers every node type across 200 seeded documents', () => {
    const docs = fc.sample(arbDocument(), { numRuns: 200, seed: 5 });
    const types = new Set(docs.flatMap((d) => Object.values(d.nodes).map((n) => n.type)));
    expect(NODE_TYPES.filter((type) => !types.has(type))).toEqual([]);
  });

  it('generates the slice 2a structures the validator checks', () => {
    const nodes = fc
      .sample(arbDocument({ maxNodes: 30 }), { numRuns: 200, seed: 42 })
      .flatMap((d) => Object.values(d.nodes));
    const some = (predicate: (n: Node) => boolean) => expect(nodes.some(predicate)).toBe(true);
    some((n) => n.type === 'symbolInstance' && n.children.length > 0 && Object.keys(n.overridden).length > 0);
    some((n) => n.type === 'symbolInstance' && n.sourceId !== undefined); // nested instance copy
    some((n) => n.type === 'symbolMaster' && n.states.some((s) => Object.keys(s.overrides).length > 0));
    some((n) => n.type === 'repeatGrid' && Object.keys(n.overrides).length > 0);
    some((n) => n.type === 'booleanGroup' && n.children.length > 1);
  });

  it('generates every slice 2b field across 200 seeded documents', () => {
    const docs = fc.sample(arbDocument({ maxNodes: 30 }), { numRuns: 200, seed: 42 });
    const nodes = docs.flatMap((d) => Object.values(d.nodes));
    const some = (predicate: boolean) => expect(predicate).toBe(true);
    some(docs.some((d) => (d.assets?.colors.length ?? 0) > 0));
    some(docs.some((d) => (d.assets?.characterStyles.length ?? 0) > 0));
    some(docs.some((d) => (d.assets?.components.length ?? 0) > 0));
    some(docs.some((d) => (d.flows?.length ?? 0) > 0));
    some(docs.some((d) => d.homeArtboardId !== undefined));
    some(docs.some((d) => d.gridDefaults?.layout !== undefined));
    some(docs.some((d) => d.gridDefaults?.square !== undefined));
    some(docs.some((d) => d.pages.some((p) => (p.guides?.length ?? 0) > 0)));
    some(nodes.some((n) => n.type === 'artboard' && n.grid?.layout !== undefined));
    some(nodes.some((n) => n.type === 'artboard' && n.grid?.square !== undefined));
    some(nodes.some((n) => n.type === 'artboard' && (n.guides?.length ?? 0) > 0));
    some(nodes.some((n) => n.type === 'artboard' && n.viewportHeight !== undefined));
  });
});
