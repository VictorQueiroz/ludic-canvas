export interface Extent {
  width: number;
  height: number;
  scale: number;
  revision: number;
}

function matches(a: Extent | undefined, b: Extent) {
  return a?.revision === b.revision && a.width === b.width && a.height === b.height && a.scale === b.scale;
}

// Requested, applied and drawn are distinct even when pixel counts agree.
// A draw acknowledgement is not a display timestamp.
export class SurfaceSync {
  #requested?: Extent;
  #applied?: Extent;
  #committed?: Extent;
  request(width: number, height: number, scale: number): Extent {
    return (this.#requested = { width, height, scale, revision: (this.#requested?.revision ?? 0) + 1 });
  }
  apply(extent: Extent) {
    if (!matches(this.#requested, extent)) return false;
    this.#applied = extent;
    return true;
  }
  commit(extent: Extent) {
    if (!matches(this.#requested, extent) || !matches(this.#applied, extent) || matches(this.#committed, extent))
      return false;
    this.#committed = extent;
    return true;
  }
  get current() {
    return this.#committed;
  }
  reset() {
    this.#applied = this.#committed = undefined;
  }
}
