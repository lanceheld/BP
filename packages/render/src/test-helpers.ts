import {
  createDocument,
  createNode,
  solidPaint,
  solidStroke,
  type BpDocument,
  type Matrix,
  type Node,
  type NodeProps,
  type NodeType,
  type Stroke,
} from '@bp/model';

export const PAGE = 'page';

export interface TestDoc {
  readonly doc: BpDocument;
  /** Adds a node under `parent` (the page when omitted) and returns it. */
  add<T extends NodeType>(type: T, id: string, props?: NodeProps<T>, parent?: string): Extract<Node, { type: T }>;
}

export function makeDoc(): TestDoc {
  const doc = createDocument(() => 'doc');
  const page = doc.pages[0];
  if (page === undefined) {
    throw new Error('no page');
  }
  page.id = PAGE;
  return {
    doc,
    add(type, id, props, parent) {
      const node = createNode(type, { ...props, id } as never);
      doc.nodes[id] = node;
      if (parent === undefined) {
        page.children.push(id);
      } else {
        const p = doc.nodes[parent];
        if (p === undefined || !('children' in p)) {
          throw new Error(`bad parent ${parent}`);
        }
        p.children.push(id);
      }
      return node;
    },
  };
}

export const fill = () => [solidPaint('#ff0000ff')];

export function stroke(width: number, align: Stroke['align'] = 'center', cap: Stroke['cap'] = 'butt'): Stroke {
  return { ...solidStroke('#000000ff', width), align, cap };
}

export function translateM(x: number, y: number): Matrix {
  return [1, 0, 0, 1, x, y];
}

export { RecordingBackend, type Call } from './draw/recording-backend';
