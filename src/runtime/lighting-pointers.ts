type Sample = { owner: HTMLElement; active: boolean; position: [number, number] };

/** Paint samples only. A primary touch, pen and mouse can coexist. Preserve
 * passive hover while a gesture owns the light, even across different DOM
 * surfaces, without handing control events to the canvas router. */
export class LightingPointers {
  readonly #samples = new Map<number, Sample>();
  get position() {
    let latest: Sample | undefined;
    for (const sample of this.#samples.values()) {
      if (sample.active || !latest?.active) latest = sample;
    }
    return latest?.position;
  }
  update(owner: HTMLElement, event: PointerEvent, position: [number, number]) {
    if (!event.isPrimary) return;
    const { pointerId: id, pointerType, type } = event;
    const active = type === 'pointerdown' || (type !== 'pointerup' && event.buttons !== 0);
    if (!active && pointerType === 'touch') {
      this.release(owner, event);
      return;
    }
    this.#samples.delete(id);
    this.#samples.set(id, { owner, active, position });
  }
  release(owner: HTMLElement, event: PointerEvent) {
    const sample = this.#samples.get(event.pointerId);
    // A normal mouse release is followed by lost capture, not necessarily leave.
    if (sample?.owner === owner && (event.type !== 'lostpointercapture' || sample.active))
      this.#samples.delete(event.pointerId);
  }
  cancelActive(owner: HTMLElement, id: number) {
    const sample = this.#samples.get(id);
    if (sample?.owner === owner && sample.active) this.#samples.delete(id);
  }
  forget(owner: HTMLElement) {
    for (const [id, sample] of this.#samples) if (sample.owner === owner) this.#samples.delete(id);
  }
  clear() {
    this.#samples.clear();
  }
}
