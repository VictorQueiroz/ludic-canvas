import { HostNode } from '../nodes.ts';
import { Mutations } from './mutations.ts';
import { Batch, Prop, Style, State } from './wire.ts';

type Scalar = number | string | boolean;
function fields(node: HostNode) {
  const result = new Map<number, Scalar>();
  const collect = (source: object, tags: Readonly<Record<string, number>>) => {
    for (const key of Object.keys(source)) {
      const tag = tags[key];
      if (typeof tag !== 'number') continue;
      const value: unknown = (source as Record<string, unknown>)[key];
      if (
        typeof value === 'boolean' ||
        typeof value === 'string' ||
        (typeof value === 'number' && Number.isFinite(value))
      )
        result.set(tag, value);
    }
  };
  collect(node.props, Prop);
  if (node.props.style) collect(node.props.style, Style);
  if (node.hidden) result.set(State.hidden, true);
  return result;
}

type Entry = { parent: number; fields: Map<number, Scalar>; text?: string };

// Experimental mirror only. Observe the finished tree, never speculative
// createInstance/appendInitialChild calls or JS event and ref identities.
export class CommitBridge {
  readonly #writer = new Mutations();
  readonly #submit: (bytes: Uint8Array) => void;
  #accepted = new Map<number, Entry>();
  #children = new Map<number, number[]>();
  constructor(submit: (bytes: Uint8Array) => void) {
    this.#submit = submit;
  }

  commit(root: HostNode) {
    const writer = this.#writer;
    writer.reset();
    const next = new Map<number, Entry>();
    const children = new Map<number, number[]>();
    const visit = (parent: HostNode, id: number) => {
      const order: number[] = [];
      children.set(id, order);
      for (const node of parent.children) {
        if (!(node instanceof HostNode) || node.retained || node.exiting) continue;
        const prior = this.#accepted.get(node.id);
        if (!prior) writer.create(node.id, node.type);
        const props = fields(node);
        for (const [key, value] of props) if (prior?.fields.get(key) !== value) writer.update(node.id, key, value);
        if (prior) for (const key of prior.fields.keys()) if (!props.has(key)) writer.update(node.id, key, null);
        const text = node.type === 'text' ? node.text : undefined;
        if (text !== undefined && text !== prior?.text) writer.text(node.id, text);
        next.set(node.id, { parent: id, fields: props, text });
        order.push(node.id);
        visit(node, node.id);
      }
      // Insert from the end so every named sibling is already attached.
      const previous = this.#children.get(id);
      const positions = new Map(previous?.map((child, i) => [child, i]));
      let limit = positions.size;
      let before = 0;
      for (let i = order.length - 1; i >= 0; i--) {
        const child = order[i];
        if (child === undefined) continue;
        const position = positions.get(child);
        if (position === undefined || position >= limit) writer.insert(child, id, before);
        else limit = position;
        before = child;
      }
    };
    visit(root, 0);
    for (const [id, { parent }] of this.#accepted)
      if (!next.has(id) && (!parent || next.has(parent))) writer.remove(id);
    const bytes = writer.finish();
    if (bytes.length === Batch.size) return;
    this.#submit(bytes);
    this.#accepted = next;
    this.#children = children;
  }
}
