import type { DrawFrame } from '../../platform/commands.ts';
import type { TextureResource } from '../../platform/contracts.ts';
import { DRAW_COMMAND_STRIDE as stride } from '../../platform/draw-ops.ts';
import { RetainedLayerDecoder } from '../../platform/layer-decoder.ts';
import { Draw, Range, version } from './wire.ts';

const commandBytes = stride * 4;
const word = (n: number) => Number.isInteger(n) && n >= 0 && n <= 0xffffffff;
type Recording = { serial: number; epoch: number; frame: DrawFrame; tokens: number[] };
type Run = { reference: boolean; start: number; count: number };

function compatible(a: Recording, b: Recording) {
  return (
    a.epoch === b.epoch &&
    a.frame.version === b.frame.version &&
    a.frame.width === b.frame.width &&
    a.frame.height === b.frame.height &&
    a.frame.physicalWidth === b.frame.physicalWidth &&
    a.frame.physicalHeight === b.frame.physicalHeight &&
    a.tokens.length === b.tokens.length &&
    a.tokens.every((token, i) => token === b.tokens[i] && a.frame.resources[i] === b.frame.resources[i])
  );
}

function ranges(frame: DrawFrame, prior?: DrawFrame) {
  const before = prior?.commands;
  const list: Run[] = [];
  const data = frame.commands;
  let changed = 0;
  for (let at = 0; at < data.length; at += stride) {
    let same = !!before && at < before.length;
    for (let i = 0; same && i < stride; i++) same = Object.is(data[at + i], before?.[at + i]);
    if (!same) ++changed;
    const tail = list.at(-1);
    if (tail?.reference === same) ++tail.count;
    else list.push({ reference: same, start: at / stride, count: 1 });
  }
  return { list, changed };
}

function encode(root: number, next: Recording, previous?: Recording) {
  const { frame, tokens, epoch, serial } = next;
  const base = previous && compatible(previous, next) ? previous : undefined;
  const { list, changed } = ranges(frame, base?.frame);
  const length = Draw.size + tokens.length * 4 + Range.size * list.length + changed * commandBytes;
  if (!word(length)) throw new RangeError('Draw packet overflow');
  const bytes = new Uint8Array(length);
  const view = new DataView(bytes.buffer);
  const bits = new DataView(bytes.buffer, 0, 8);
  bits.setFloat64(0, frame.time, true);
  const low = bits.getUint32(0, true),
    high = bits.getUint32(4, true);
  bits.setFloat32(0, frame.width, true);
  bits.setFloat32(4, frame.height, true);
  Draw.write(
    view,
    0,
    version,
    length,
    root,
    serial,
    changed === frame.commands.length / stride ? 0 : (base?.serial ?? 0),
    frame.version,
    epoch,
    bits.getUint32(0, true),
    bits.getUint32(4, true),
    frame.physicalWidth,
    frame.physicalHeight,
    low,
    high,
    tokens.length,
    frame.commands.length / stride,
    list.length,
  );
  let cursor = Draw.size;
  for (const token of tokens) {
    view.setUint32(cursor, token, true);
    cursor += 4;
  }
  for (const run of list) {
    Range.write(view, cursor, Number(run.reference), run.start, run.count);
    cursor += Range.size;
    if (!run.reference) {
      for (let i = run.start * stride; i < (run.start + run.count) * stride; ++i) {
        view.setFloat32(cursor, frame.commands[i] ?? 0, true);
        cursor += 4;
      }
    }
  }
  return bytes;
}

export function validateVisual(input: DrawFrame, epoch: number) {
  if (input.animations?.length || input.bindings?.length || input.timelines?.length)
    throw new Error('Ordered transactions require a separate delivery path');
  if (!word(epoch)) throw new Error('Invalid recording generation');
  if (
    !word(input.physicalWidth) ||
    !word(input.physicalHeight) ||
    !Number.isFinite(input.time) ||
    !Number.isFinite(Math.fround(input.width)) ||
    !Number.isFinite(Math.fround(input.height)) ||
    input.width < 0 ||
    input.height < 0
  )
    throw new Error('Invalid display size or clock');
}

// Local LayerReuse records follow every produced frame. Transport ranges,
// by contrast, can only refer to an acknowledged complete recording.
export class RangeWriter {
  readonly #expand = new RetainedLayerDecoder();
  readonly #root: number;
  #accepted?: Recording;
  #pending?: Recording;
  #serial = 0;
  constructor(root: number) {
    if (!root || !word(root)) throw new Error('Invalid recording owner');
    this.#root = root;
  }
  // A renderer may close a partial recording in finally. Never turn that
  // into a visual packet unless the enclosing paint actually returned.
  record(paint: () => DrawFrame, epoch: number, resources: ReadonlyMap<TextureResource, number>) {
    try {
      return this.stage(paint(), epoch, resources);
    } catch (error) {
      this.recover();
      throw error;
    }
  }
  stage(input: DrawFrame, epoch: number, resources: ReadonlyMap<TextureResource, number>) {
    validateVisual(input, epoch);
    if (!word(this.#serial + 1)) throw new Error('Exhausted recording generations');
    const frame = this.#expand.decode(input);
    const tokens = frame.resources.map((resource) => {
      const token = resources.get(resource);
      if (!token || !word(token)) throw new Error('Unregistered resource');
      return token;
    });
    if (new Set(tokens).size !== tokens.length) throw new Error('Ambiguous resource');
    const next = { serial: ++this.#serial, epoch, frame, tokens };
    const bytes = encode(this.#root, next, this.#accepted);
    this.#pending = next;
    return bytes;
  }
  acknowledge(serial: number) {
    if (this.#pending?.serial !== serial) return false;
    this.#accepted = this.#pending;
    this.#pending = undefined;
    return true;
  }
  recover() {
    this.#pending = this.#accepted = undefined;
    this.#expand.clear();
  }
}

function invalid(): never {
  throw new Error('Invalid or stale recording');
}
function decode(
  bytes: Uint8Array,
  root: number,
  after: number,
  resources: ReadonlyMap<number, TextureResource>,
  prior?: Recording,
): Recording {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  if (
    bytes.length < Draw.size ||
    Draw.version(view, 0) !== version ||
    Draw.bytes(view, 0) !== bytes.length ||
    Draw.root(view, 0) !== root
  )
    return invalid();
  const serial = Draw.serial(view, 0),
    base = Draw.base(view, 0),
    epoch = Draw.epoch(view, 0),
    format = Draw.format(view, 0);
  if (serial <= after || (format !== 1 && format !== 2) || (base && base !== prior?.serial)) return invalid();
  // Only a packet with a base reads the acknowledged recording.
  const retained = base ? prior : undefined;
  const count = Draw.commands(view, 0),
    slots = Draw.resources(view, 0);
  if (
    slots * 4 > bytes.length - Draw.size ||
    count * commandBytes > bytes.length + (retained?.frame.commands.byteLength ?? 0)
  )
    return invalid();
  const tokens: number[] = [],
    textures: TextureResource[] = [];
  let cursor = Draw.size;
  for (let i = 0; i < slots; i++) {
    const token = view.getUint32(cursor, true);
    cursor += 4;
    const resource = resources.get(token);
    if (!token || !resource) return invalid();
    tokens.push(token);
    textures.push(resource);
  }
  const bits = new DataView(new ArrayBuffer(8));
  bits.setUint32(0, Draw.timeLow(view, 0), true);
  bits.setUint32(4, Draw.timeHigh(view, 0), true);
  const time = bits.getFloat64(0, true);
  const commands = new Float32Array(count * stride);
  const frame: DrawFrame = {
    version: format,
    time,
    width: Draw.width(view, 0),
    height: Draw.height(view, 0),
    physicalWidth: Draw.physicalWidth(view, 0),
    physicalHeight: Draw.physicalHeight(view, 0),
    commands,
    resources: textures,
  };
  const next = { serial, epoch, frame, tokens };
  if (
    !Number.isFinite(time) ||
    !Number.isFinite(frame.width) ||
    !Number.isFinite(frame.height) ||
    frame.width < 0 ||
    frame.height < 0 ||
    (retained && !compatible(retained, next))
  )
    return invalid();
  let written = 0;
  for (let i = 0; i < Draw.runs(view, 0); i++) {
    if (cursor + Range.size > bytes.length) return invalid();
    const reference = Range.reference(view, cursor),
      start = Range.start(view, cursor),
      length = Range.count(view, cursor);
    cursor += Range.size;
    if (reference > 1 || !length || start !== written || length > count - written) return invalid();
    if (reference) {
      if (!retained || (start + length) * stride > retained.frame.commands.length) return invalid();
      commands.set(retained.frame.commands.subarray(start * stride, (start + length) * stride), written * stride);
    } else {
      if (length * commandBytes > bytes.length - cursor) return invalid();
      for (let j = written * stride; j < (written + length) * stride; j++) {
        commands[j] = view.getFloat32(cursor, true);
        cursor += 4;
      }
    }
    written += length;
  }
  if (cursor !== bytes.length || written !== count) return invalid();
  next.frame = new RetainedLayerDecoder().decode(frame);
  return next;
}

export class RangeReader {
  readonly #root: number;
  #prior?: Recording;
  #after = 0;
  #busy = false;
  #generation = 0;
  constructor(root: number) {
    if (!root || !word(root)) throw new Error('Invalid recording owner');
    this.#root = root;
  }
  accept(bytes: Uint8Array, resources: ReadonlyMap<number, TextureResource>, present: (frame: DrawFrame) => void) {
    if (this.#busy) return invalid();
    this.#busy = true;
    const generation = this.#generation;
    try {
      const next = decode(bytes, this.#root, this.#after, resources, this.#prior);
      const { frame } = next;
      present({ ...frame, commands: frame.commands.slice(), resources: [...frame.resources] });
      if (generation !== this.#generation) return invalid();
      this.#after = next.serial;
      this.#prior = next;
      return next.serial;
    } catch (error) {
      this.#prior = undefined;
      throw error;
    } finally {
      this.#busy = false;
    }
  }
  clear() {
    ++this.#generation;
    this.#prior = undefined;
  }
}
