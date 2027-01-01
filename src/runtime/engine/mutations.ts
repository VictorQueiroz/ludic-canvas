import { Batch, Host, Kind, Record, Value, version } from './wire.ts';

const check = (n: number, min = 1) => {
  if (!Number.isInteger(n) || n < min || n > 0xffffffff) throw new RangeError('Invalid mutation field');
  return n;
};

// One writer per root. The view returned by finish is borrowed until reset.
export class Mutations {
  #view = new DataView(new ArrayBuffer(256));
  #at = Batch.size;
  #count = 0;

  #record(kind: number, id: number, key = 0, value = 0, extra = 0) {
    check(id);
    check(key, 0);
    check(value, 0);
    const bytes = Record.size + extra;
    const end = check(this.#at + bytes);
    if (end > this.#view.byteLength) {
      const next = new Uint8Array(Math.max(end, this.#view.byteLength * 2));
      next.set(new Uint8Array(this.#view.buffer, 0, this.#at));
      this.#view = new DataView(next.buffer);
    }
    Record.write(this.#view, this.#at, bytes, kind, id, key, value);
    this.#at = end;
    ++this.#count;
    return end - extra;
  }
  resetSemantics() {
    this.#record(Kind.SemanticReset, 1);
  }
  create(id: number, type: keyof typeof Host) {
    this.#record(Kind.Create, id, Host[type]);
  }
  insert(id: number, parent: number, before = 0) {
    this.#record(Kind.Insert, id, parent, before);
  }
  remove(id: number) {
    this.#record(Kind.Remove, id);
  }
  resource(id: number, key: number, handle: number | null) {
    this.#record(Kind.Resource, id, check(key), handle === null ? 0 : check(handle));
  }
  text(id: number, text: string) {
    this.#string(Kind.Text, id, 0, text);
  }
  #string(kind: number, id: number, key: number, text: string) {
    const start = this.#record(kind, id, key, Value.String, text.length * 2);
    for (let i = 0; i < text.length; i++) this.#view.setUint16(start + i * 2, text.charCodeAt(i), true);
  }
  update(id: number, key: number, value: string | boolean | number | null) {
    check(key);
    if (value === null) this.#record(Kind.Update, id, key, Value.Clear);
    else if (typeof value === 'string') this.#string(Kind.Update, id, key, value);
    else if (typeof value === 'boolean') {
      const start = this.#record(Kind.Update, id, key, Value.Boolean, 1);
      this.#view.setUint8(start, Number(value));
    } else {
      if (!Number.isFinite(value)) throw new RangeError('Non-finite mutation');
      const start = this.#record(Kind.Update, id, key, Value.Number, 8);
      this.#view.setFloat64(start, value, true);
    }
  }
  finish(protocol = version) {
    Batch.write(this.#view, 0, protocol, this.#at, this.#count);
    return new Uint8Array(this.#view.buffer, 0, this.#at);
  }
  reset() {
    this.#at = Batch.size;
    this.#count = 0;
  }
}
