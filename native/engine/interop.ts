import { Mutations } from '../../src/runtime/engine/mutations.ts';
import { Batch, Kind, Record, version } from '../../src/runtime/engine/wire.ts';

export function interop(exports: WebAssembly.Exports) {
  const { fixture, verify_fixture, memory } = exports;
  if (typeof fixture !== 'function' || typeof verify_fixture !== 'function' || !(memory instanceof WebAssembly.Memory))
    throw new Error('Missing contract');
  const writer = new Mutations();
  writer.create(1, 'text');
  writer.create(2, 'view');
  writer.insert(1, 0);
  writer.insert(2, 0);
  writer.insert(2, 0, 1);
  writer.text(1, 'λ😀');
  writer.update(1, 1, '');
  writer.resource(2, 2, 7);
  writer.update(1, 3, '');
  writer.update(1, 3, null);
  const expected = writer.finish();
  const offset = fixture() >>> 0;
  const bytes = new Uint8Array(memory.buffer, offset, expected.byteLength);
  const view = new DataView(memory.buffer, offset, bytes.length);
  if (
    Batch.version(view, 0) !== version ||
    Batch.count(view, 0) !== 10 ||
    Batch.bytes(view, 0) !== bytes.length ||
    Record.kind(view, Batch.size) !== Kind.Create ||
    !bytes.every((b, i) => b === expected[i])
  )
    throw new Error('C++ writer mismatch');
  bytes.set(expected);
  bytes[0] = 0;
  if (verify_fixture()) throw new Error('Accepted incompatible version');
  new Uint8Array(memory.buffer, offset, expected.byteLength).set(expected);
  if (!verify_fixture()) throw new Error('TypeScript writer mismatch');
  return expected.length;
}
