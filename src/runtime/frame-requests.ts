/** Reports when a root has something new to draw, so an application can leave an unchanged one alone. */
export interface FrameRequests {
  /** Whether the next frame would differ from the last one, or none has been drawn. */
  needed(): boolean;
  /**
   * Ask for a frame after a change the root cannot see, such as new values in a rectangle buffer. In an
   * application that calls `frame()` itself, moving the canvas without resizing it is another.
   */
  request(): void;
  /**
   * Call `listener` whenever a frame becomes needed: now, if one already is; after a change; and at the end of
   * a frame that leaves more to draw. It is called once per frame drawn.
   */
  subscribe(listener: () => void): () => void;
}

export class FrameSignal implements FrameRequests {
  #pending = true;
  #drawing = false;
  #told = false;
  readonly #listeners = new Set<() => void>();
  readonly needed = () => this.#pending;
  readonly request = () => {
    this.#pending = true;
    // A frame may still draw this change itself. Decide when it ends.
    if (!this.#drawing) this.#tell();
  };
  readonly subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    if (this.#pending && !this.#drawing) listener();
    return () => {
      this.#listeners.delete(listener);
    };
  };
  begin() {
    this.#drawing = true;
    this.#pending = this.#told = false;
  }
  end(more: boolean) {
    this.#drawing = false;
    this.#pending ||= more;
    if (this.#pending) this.#tell();
  }
  /** Nothing can be drawn. Whatever makes drawing possible again asks for a frame. */
  suspend() {
    this.#drawing = this.#pending = this.#told = false;
  }
  destroy() {
    this.suspend();
    this.#listeners.clear();
  }
  #tell() {
    if (this.#told) return;
    this.#told = true;
    for (const listener of [...this.#listeners]) listener();
  }
}
