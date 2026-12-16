import {
  createDocument,
  createNode,
  serialize,
  solidPaint,
  type BpDocument,
  type Node,
  type NodeOf,
  type NodeProps,
  type Page as ModelPage,
} from '../../packages/model/src/index';

// Fixture documents for the specs, built over the `@bp/model` factories. Everything the spec depends on is set
// explicitly here, so a change to a factory default can't move a pixel probe.

/** A rectangle at (x, y), `width` x `height`, filled red and unstroked unless `props` say otherwise. Named after its id. */
export function rect(
  id: string,
  x: number,
  y: number,
  width: number,
  height: number,
  props: NodeProps<'rectangle'> = {},
): NodeOf<'rectangle'> {
  return createNode('rectangle', {
    id,
    name: id,
    transform: [1, 0, 0, 1, x, y],
    width,
    height,
    fills: [solidPaint('#ff0000ff')],
    strokes: [],
    ...props,
  });
}

/** An artboard at (x, y), `width` x `height`, white, unstroked and clipping, holding `children` (ids). */
export function artboard(
  id: string,
  x: number,
  y: number,
  width: number,
  height: number,
  children: string[] = [],
  props: NodeProps<'artboard'> = {},
): NodeOf<'artboard'> {
  return createNode('artboard', {
    id,
    transform: [1, 0, 0, 1, x, y],
    width,
    height,
    children,
    fills: [solidPaint('#ffffffff')],
    strokes: [],
    ...props,
  });
}

export interface FixtureSpec {
  /** Pages in order; default one page `page1` listing `roots`. */
  pages?: ModelPage[];
  /** Used for the default page: the ids at the top of the page. */
  roots?: string[];
  /** Every node in the document, children included. */
  nodes: Node[];
  id?: string;
}

/** A document over `createDocument`, with the nodes keyed by id. It is not validated: `fixtureJson` and the specs do that. */
export function fixtureDoc({ id = 'e2e-fixture', pages, roots = [], nodes }: FixtureSpec): BpDocument {
  const doc = createDocument(() => id);
  return {
    ...doc,
    pages: pages ?? [{ id: 'page1', name: 'Page 1', children: roots }],
    nodes: Object.fromEntries(nodes.map((n) => [n.id, n])),
  };
}

/** Canonical JSON for `open(page, { doc })`. */
export const fixtureJson = (spec: FixtureSpec): string => serialize(fixtureDoc(spec));
