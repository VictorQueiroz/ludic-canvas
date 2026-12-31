import type { LayoutBackend } from '../platform/contracts.ts';
import type { HostNode } from './nodes.ts';

/** Root-local scratch; a layout handle can be reused after a node unmounts. */
export class LayoutReadback {
  #previous: readonly HostNode[] = [];
  #handles = new Uint32Array(256);
  #boxes = new Float32Array(1024);
  #moved = new Uint32Array(256);

  clear() {
    this.#previous = [];
  }

  update(
    layout: Pick<LayoutBackend, 'readLayouts' | 'readChangedLayouts'>,
    nodes: readonly HostNode[],
    changed: Set<HostNode>,
  ) {
    if (nodes.length > this.#handles.length) {
      this.#handles = new Uint32Array(nodes.length * 2);
      this.#boxes = new Float32Array(nodes.length * 8);
      this.#moved = new Uint32Array(nodes.length * 2);
    }
    let stable = this.#previous.length === nodes.length;
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      if (!n) continue;
      if (this.#previous[i] !== n || this.#handles[i] !== n.yoga) stable = false;
      this.#handles[i] = n.yoga;
    }
    // A failed read may have partially overwritten the scratch buffer.
    this.clear();
    const handles = this.#handles.subarray(0, nodes.length);
    const boxes = this.#boxes.subarray(0, nodes.length * 4);
    const count = stable ? layout.readChangedLayouts?.(handles, boxes, this.#moved) : undefined;
    if (count === undefined) layout.readLayouts(handles, boxes);
    for (let row = 0; row < (count ?? nodes.length); row++) {
      const i = count === undefined ? row : (this.#moved[row] ?? 0);
      const n = nodes[i];
      if (!n) continue;
      const x = boxes[i * 4] ?? 0,
        y = boxes[i * 4 + 1] ?? 0,
        w = boxes[i * 4 + 2] ?? 0,
        h = boxes[i * 4 + 3] ?? 0;
      if (n.box.x === x && n.box.y === y && n.box.w === w && n.box.h === h) continue;
      if (n.props.onLayout) changed.add(n);
      n.repaint();
      n.box.x = x;
      n.box.y = y;
      n.box.w = w;
      n.box.h = h;
    }
    this.#previous = nodes;
  }
}
