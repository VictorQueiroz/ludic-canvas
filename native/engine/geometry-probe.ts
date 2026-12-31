import { openEngine } from './adapter.ts';
import { Mutations } from '../../src/runtime/engine/mutations.ts';
import { Batch, Box, Geometry, State, Style } from '../../src/runtime/engine/wire.ts';

type Row = { generation: number; parent: number; x: number; y: number; width: number; height: number };

function apply(rows: Map<number, Row>, data: DataView) {
  for (let at = Geometry.size; at < data.byteLength; at += Box.size) {
    const id = Box.id(data, at);
    if (Box.removed(data, at)) rows.delete(id);
    else
      rows.set(id, {
        generation: Box.generation(data, at),
        parent: Box.parent(data, at),
        x: Box.x(data, at),
        y: Box.y(data, at),
        width: Box.width(data, at),
        height: Box.height(data, at),
      });
  }
}

export function geometryProbe(module: WebAssembly.Module) {
  const delta = openEngine(module, 1, 36),
    full = openEngine(module, 1, 36);
  if (!delta || !full) throw new Error('Geometry unavailable');
  const model = new Mutations();
  const rows = new Map<number, Row>();
  const results: { sent: number; received: number; changed: number; passes: number }[] = [];
  function compare() {
    const bytes = model.finish();
    if (bytes.length > Batch.size) {
      delta!.commit(bytes);
      full!.commit(bytes);
    }
    const changes = delta!.geometry(400, 300, 2);
    results.push({
      sent: bytes.length > Batch.size ? bytes.length : 0,
      received: changes.byteLength,
      changed: Geometry.count(changes, 0),
      passes: Geometry.passes(changes, 0),
    });
    apply(rows, changes);
    const reference = new Map<number, Row>();
    apply(reference, full!.geometry(400, 300, 2, true));
    if (rows.size !== reference.size) throw new Error('Missing rows');
    for (const [id, box] of reference) {
      const row = rows.get(id);
      if (!row || (Object.keys(box) as (keyof Row)[]).some((key) => box[key] !== row[key]))
        throw new Error('Geometry mismatch ' + id);
    }
    model.reset();
  }
  try {
    for (let i = 1; i <= 512; i++) {
      model.create(i, 'view');
      model.insert(i, 0);
      model.update(i, Style.position, 'absolute');
      model.update(i, Style.top, i * 10);
      model.update(i, Style.width, 100);
      model.update(i, Style.height, 10);
    }
    compare();
    compare();
    model.update(1, Style.opacity, 0.7);
    compare();
    model.update(2, Style.width, 80);
    compare();
    const original = rows.get(2)!.generation;
    model.insert(2, 1);
    compare();
    model.remove(2);
    compare();
    model.create(2, 'text');
    model.insert(2, 1);
    model.text(2, 'new');
    model.update(2, State.measuredWidth, 23);
    model.update(2, State.measuredHeight, 8);
    compare();
    if (rows.get(2)?.generation === original) throw new Error('Stale generation');
    model.update(2, State.measuredHeight, 11);
    compare();
    model.remove(1);
    compare();
    return results;
  } finally {
    delta.dispose();
    full.dispose();
  }
}
