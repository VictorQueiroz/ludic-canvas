// A layout backend for tests that places nodes where their styles say, without Yoga: `left` and
// `top` from the parent's corner, `width` and `height` in points or percent of the parent, and
// the parent's size when a dimension is not given. Flexbox, padding and text measurement are not
// modelled; motion tests lay out boxes explicitly and read what the painter does with them.
import { Edge, LengthProp, Unit } from '../../src/wasm/abi.ts';
import type { LayoutBackend, MeasureFn } from '../../src/platform/contracts.ts';

interface Length {
  value: number;
  unit: number;
}

interface Node {
  parent?: Node;
  children: Node[];
  width?: Length;
  height?: Length;
  left?: Length;
  top?: Length;
  box: [x: number, y: number, w: number, h: number];
}

const resolve = (length: Length | undefined, whole: number, fallback: number) => {
  if (!length) return fallback;
  if (length.unit === Unit.Point) return length.value;
  if (length.unit === Unit.Percent) return (length.value / 100) * whole;
  return fallback;
};

export class FixedLayout implements LayoutBackend {
  readonly canReuseLayout = true;
  readonly #nodes = new Map<number, Node>();
  #next = 0;
  #disposed = false;

  #node(id: number) {
    const node = this.#nodes.get(id);
    if (!node || this.#disposed) throw new Error(`Unknown layout node ${id}`);
    return node;
  }
  dispose() {
    this.#disposed = true;
    this.#nodes.clear();
  }
  setPointScale() {}
  create() {
    if (this.#disposed) throw new Error('Layout disposed');
    const id = ++this.#next;
    this.#nodes.set(id, { children: [], box: [0, 0, 0, 0] });
    return id;
  }
  free(id: number) {
    const node = this.#node(id);
    if (node.parent) node.parent.children = node.parent.children.filter((child) => child !== node);
    for (const child of node.children) child.parent = undefined;
    this.#nodes.delete(id);
  }
  insert(parent: number, child: number, index: number) {
    const p = this.#node(parent);
    const c = this.#node(child);
    for (let current: Node | undefined = p; current; current = current.parent)
      if (current === c) throw new Error('Layout cycle');
    if (c.parent) c.parent.children = c.parent.children.filter((node) => node !== c);
    c.parent = p;
    p.children.splice(index, 0, c);
  }
  remove(parent: number, child: number) {
    const p = this.#node(parent);
    const c = this.#node(child);
    if (c.parent !== p) throw new Error('Not a child');
    p.children = p.children.filter((node) => node !== c);
    c.parent = undefined;
  }
  childCount(id: number) {
    return this.#node(id).children.length;
  }
  setMeasure(_node: number, fn: MeasureFn | undefined) {
    return fn ? 1 : 0;
  }
  releaseMeasure() {}
  markDirty() {}
  setEnum() {}
  setNumber() {}
  setLength(id: number, prop: number, slot: number, value: number, unit: number) {
    const node = this.#node(id);
    const length = unit === Unit.Undefined || unit === Unit.Auto ? undefined : { value, unit };
    if (prop === LengthProp.Width) node.width = length;
    else if (prop === LengthProp.Height) node.height = length;
    else if (prop === LengthProp.Position && slot === Edge.Left) node.left = length;
    else if (prop === LengthProp.Position && slot === Edge.Top) node.top = length;
  }
  calculate(root: number, width: number, height: number) {
    const place = (node: Node, x: number, y: number, w: number, h: number) => {
      node.box = [x, y, w, h];
      for (const child of node.children)
        place(
          child,
          resolve(child.left, w, 0),
          resolve(child.top, h, 0),
          resolve(child.width, w, w),
          resolve(child.height, h, h),
        );
    };
    const node = this.#node(root);
    place(node, 0, 0, resolve(node.width, width, width), resolve(node.height, height, height));
  }
  paddingBottom() {
    return 0;
  }
  hasNewLayout() {
    return true;
  }
  readLayouts(nodes: Uint32Array, boxes: Float32Array) {
    nodes.forEach((id, i) => boxes.set(this.#node(id).box, i * 4));
  }
  readChangedLayouts(nodes: Uint32Array, boxes: Float32Array, moved: Uint32Array) {
    let count = 0;
    nodes.forEach((id, i) => {
      const box = this.#node(id).box;
      if (box.every((value, side) => Math.fround(value) === boxes[i * 4 + side])) return;
      boxes.set(box, i * 4);
      moved[count++] = i;
    });
    return count;
  }
}
