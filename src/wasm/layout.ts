// Adapter: Yoga (compiled into lc_layout.wasm by our own toolchain) behind a
// small object API. Nodes are opaque 32-bit handles; text measurement calls
// back into JavaScript through the `lcl_measure` import.

import { LAYOUT_ABI_VERSION, MeasureMode } from './abi.ts';
import { present } from '../present.ts';
import { throwIfAborted } from '../resources.ts';
import type { ImportsOf, layoutImports } from './imports.ts';
import { hasLayoutExports, type LayoutExports } from './layout-exports.ts';
import { compile, start } from './load.ts';

const levels = ['debug', 'info', 'warn', 'error'] as const;

const mismatch = () =>
  new Error(`lc_layout ABI mismatch: expected ${LAYOUT_ABI_VERSION}; use the layout module shipped with this package`);
/** Applications can name a module of their own, so this says what is wrong with it. */
function matches(exports: WebAssembly.Exports): exports is WebAssembly.Exports & LayoutExports {
  if (!hasLayoutExports(exports)) throw mismatch();
  return true;
}

export type MeasureFn = (width: number, widthMode: number, height: number, heightMode: number) => [number, number];

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

export class YogaLayout {
  readonly canReuseLayout = true;
  readonly #x: LayoutExports;
  readonly #measurers = new Map<number, MeasureFn>();
  #nextMeasureId = 1;
  #scratch = { ptr: 0, capacity: 0 };

  private constructor(x: LayoutExports) {
    if (x.lcl_abi_version() !== LAYOUT_ABI_VERSION) throw mismatch();
    this.#x = x;
  }

  static async load(
    source: string | ArrayBuffer | Uint8Array | WebAssembly.Module,
    options: { signal?: AbortSignal; maxBytes?: number } = {},
  ): Promise<YogaLayout> {
    let self: YogaLayout | undefined;
    let memory: WebAssembly.Memory | undefined;
    const env: ImportsOf<typeof layoutImports>['env'] = {
      lc_log(level: number, at: number, length: number) {
        const { buffer } = present(memory, 'layout memory');
        console[levels[level] ?? 'log'](
          `[layout.wasm] ${new TextDecoder().decode(new Uint8Array(buffer, at, length))}`,
        );
      },
      lcl_measure(ctx: number, w: number, wm: number, h: number, hm: number) {
        present(self, 'loaded layout module').#measure(ctx, w, wm, h, hm);
      },
    };
    const module =
      source instanceof WebAssembly.Module ? source : await compile(source, { ...options, label: 'Layout module' });
    const exports = await start(module, { env }, matches, (loaded) => {
      // Cancelled while it was instantiated: nothing of the module has run yet.
      throwIfAborted(options.signal);
      ({ memory } = loaded);
    });
    throwIfAborted(options.signal);
    self = new YogaLayout(exports);
    return self;
  }

  #measure(ctx: number, w: number, wm: number, h: number, hm: number) {
    const fn = this.#measurers.get(ctx);
    const [mw, mh] = fn
      ? fn(wm === MeasureMode.Undefined ? Infinity : w, wm, hm === MeasureMode.Undefined ? Infinity : h, hm)
      : [0, 0];
    const slot = new Float32Array(this.#x.memory.buffer, this.#x.lcl_measure_slot(), 2);
    slot[0] = mw;
    slot[1] = mh;
  }

  dispose() {
    if (this.#scratch.ptr) this.#x.lcl_free(this.#scratch.ptr);
    this.#scratch = { ptr: 0, capacity: 0 };
    this.#measurers.clear();
  }

  setPointScale(scale: number) {
    this.#x.lcl_set_point_scale(scale);
  }
  create(): number {
    return this.#x.lcl_node_new();
  }
  free(node: number) {
    this.#x.lcl_node_free(node);
  }
  insert(parent: number, child: number, index: number) {
    this.#x.lcl_insert_child(parent, child, index);
  }
  remove(parent: number, child: number) {
    this.#x.lcl_remove_child(parent, child);
  }
  childCount(node: number) {
    return this.#x.lcl_child_count(node);
  }

  /** Turns a leaf into a host-measured node (text). Returns the measurer id. */
  setMeasure(node: number, fn: MeasureFn | undefined): number {
    if (!fn) {
      this.#x.lcl_set_measured(node, 0);
      return 0;
    }
    const id = this.#nextMeasureId++;
    this.#measurers.set(id, fn);
    this.#x.lcl_set_measured(node, id);
    return id;
  }
  releaseMeasure(id: number) {
    this.#measurers.delete(id);
  }
  markDirty(node: number) {
    this.#x.lcl_mark_dirty(node);
  }

  setEnum(node: number, prop: number, value: number) {
    this.#x.lcl_set_enum(node, prop, value);
  }
  setNumber(node: number, prop: number, value: number) {
    this.#x.lcl_set_number(node, prop, value);
  }
  setLength(node: number, prop: number, slot: number, value: number, unit: number) {
    this.#x.lcl_set_length(node, prop, slot, value, unit);
  }

  calculate(root: number, width: number, height: number) {
    this.#x.lcl_calculate(root, width, height);
  }
  hasNewLayout(node: number) {
    return this.#x.lcl_has_new_layout(node) === 1;
  }
  paddingBottom(node: number) {
    return this.#x.lcl_padding_bottom(node);
  }

  marginBottom(node: number) {
    return this.#x.lcl_margin_bottom?.(node);
  }

  /** Reads [left, top, width, height] for many nodes in one boundary crossing. */
  readLayouts(nodes: Uint32Array, out: Float32Array) {
    out.set(this.#read(nodes));
  }

  readChangedLayouts(nodes: Uint32Array, out: Float32Array, moved: Uint32Array) {
    const values = this.#read(nodes);
    let count = 0;
    for (let i = 0; i < nodes.length; i++) {
      const j = 4 * i;
      if (
        out[j] !== values[j] ||
        out[j + 1] !== values[j + 1] ||
        out[j + 2] !== values[j + 2] ||
        out[j + 3] !== values[j + 3]
      )
        moved[count++] = i;
    }
    out.set(values);
    return count;
  }

  #read(nodes: Uint32Array) {
    const needed = nodes.length * 4 + nodes.length * 16;
    if (this.#scratch.capacity < needed) {
      if (this.#scratch.ptr) this.#x.lcl_free(this.#scratch.ptr);
      this.#scratch = { ptr: this.#x.lcl_alloc(needed * 2), capacity: needed * 2 };
    }
    const handles = this.#scratch.ptr;
    const results = handles + nodes.length * 4;
    new Uint32Array(this.#x.memory.buffer, handles, nodes.length).set(nodes);
    this.#x.lcl_read_layouts(handles, nodes.length, results);
    return new Float32Array(this.#x.memory.buffer, results, nodes.length * 4);
  }
}
