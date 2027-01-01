import type { PlatformHost } from './host.ts';
import { Mutations } from '../runtime/engine/mutations.ts';
import { Batch, semanticVersion } from '../runtime/engine/wire.ts';
import { semanticFields } from './semantic-fields.ts';

type Row = { index: number; fields: ReturnType<typeof semanticFields> };

// Copy primitive slots rather than retaining mutable clip/editor references.
// Insert carries the final sibling index in the flat accessibility order.
export function nativeSemantics(send: (packet: ArrayBuffer) => void) {
  let previous: Map<number, Row> | undefined;
  let generation = 0;
  const writer = new Mutations();
  const sync: PlatformHost['syncSemantics'] = (nodes) => {
    writer.reset();
    if (!previous) writer.resetSemantics();
    const next = new Map<number, Row>();
    for (const [index, node] of nodes.entries()) {
      const id = node.key;
      if (next.has(id)) throw new Error('Duplicate semantic key');
      const prior = previous?.get(id);
      const fields = semanticFields(node);
      next.set(id, { index, fields });
      if (prior?.index !== index) writer.insert(id, index);
      for (const [i, [tag, value]] of fields.entries()) {
        if (prior?.fields[i]?.[1] !== value) writer.update(id, tag, value ?? null);
      }
    }
    if (previous) for (const id of previous.keys()) if (!next.has(id)) writer.remove(id);
    const packet = writer.finish(semanticVersion);
    if (packet.length === Batch.size) return;
    previous = undefined;
    const sent = ++generation;
    send(packet.slice().buffer);
    if (sent === generation) previous = next;
  };
  return Object.assign(sync, {
    invalidate() {
      generation++;
      previous = undefined;
    },
  });
}
