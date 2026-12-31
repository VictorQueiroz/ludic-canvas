import { itemAt } from './items.ts';

export type ItemKey = string | number;

export class ItemIndex<T, K extends ItemKey = ItemKey> {
  readonly items: readonly T[];
  /** Each row's place among the enabled rows, or -1 for a disabled row. */
  readonly positions: Int32Array;
  /** The indexes of the enabled rows, in order. */
  readonly enabled: Int32Array;
  readonly #getKey: (item: T, index: number) => K;
  /** Where the keys looked up so far are, kept for the next items as a place to start looking. */
  readonly #found = new Map<ItemKey, number>();
  /** Where the previous items had the keys looked up in them; holds no reference to those items. */
  readonly #hints: ReadonlyMap<ItemKey, number>;

  readonly #validated?: K[];
  constructor(
    items: readonly T[],
    getKey: (item: T, index: number) => K,
    isDisabled: ((item: T, index: number) => boolean) | undefined,
    allDisabled: boolean,
    previous?: ItemIndex<T, K>,
    validate = false,
  ) {
    this.items = items;
    this.#getKey = getKey;
    this.#hints = previous && !previous.#validated && !validate ? new Map(previous.#found) : new Map();
    if (validate) this.#validated = [];
    const positions = new Int32Array(items.length);
    const enabled = new Int32Array(items.length);
    let count = 0;
    for (let index = 0; index < items.length; index++) {
      const item = itemAt(items, index);
      if (this.#validated) {
        const key = getKey(item, index);
        if (this.#found.has(key)) throw new Error(`Duplicate virtual item key: ${key}`);
        this.#validated.push(key);
        this.#found.set(key, index);
      }
      if (allDisabled || isDisabled?.(item, index)) positions[index] = -1;
      else {
        positions[index] = count;
        enabled[count++] = index;
      }
    }
    this.positions = positions;
    this.enabled = enabled.subarray(0, count);
  }

  get length() {
    return this.items.length;
  }

  key(index: number): K {
    return this.#validated?.[index] ?? this.#getKey(itemAt(this.items, index), index);
  }

  /** Keep the position of a pointer or focus target before publishing its key to the list. */
  track(index: number): K {
    const key = this.key(index);
    if (!this.#validated) this.#remember(key, index);
    return key;
  }

  isEnabled(index: number | undefined): index is number {
    return index !== undefined && (this.positions[index] ?? -1) >= 0;
  }

  /** The first enabled row at or after `index`, or the last enabled row. */
  enabledFrom(index: number): number | undefined {
    const enabled = this.enabled;
    if (!enabled.length) return undefined;
    let low = 0,
      high = enabled.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if ((enabled[middle] ?? Infinity) < index) low = middle + 1;
      else high = middle;
    }
    return enabled[Math.min(low, enabled.length - 1)];
  }

  /**
   * The index of `key`. The search starts where the key was in these items or the previous ones
   * (or at `hint`) and widens from there, so a key that stayed put or moved a little costs little.
   */
  indexOf(key: ItemKey | undefined, hint?: number): number | undefined {
    if (key === undefined) return undefined;
    const known = this.#found.get(key);
    if (known !== undefined) return known < 0 ? undefined : known;
    if (this.#validated) return undefined;
    const start = hint ?? this.#hints.get(key) ?? 0;
    const count = this.items.length;
    const origin = Math.max(0, Math.min(count - 1, start));
    for (let distance = 0; distance < count; distance++) {
      const after = origin + distance,
        before = origin - distance - 1;
      if (after >= count && before < 0) break;
      if (after < count && this.#getKey(itemAt(this.items, after), after) === key) return this.#remember(key, after);
      if (before >= 0 && this.#getKey(itemAt(this.items, before), before) === key) return this.#remember(key, before);
    }
    this.#remember(key, -1);
    return undefined;
  }

  #remember(key: ItemKey, index: number) {
    // Only the few keys a list follows are looked up; this bound keeps a stray caller from growing it.
    // Keep recent targets: a pointer down can publish before focus leaves the previous row.
    this.#found.delete(key);
    if (this.#found.size >= 64) {
      const oldest = this.#found.keys().next();
      if (!oldest.done) this.#found.delete(oldest.value);
    }
    this.#found.set(key, index);
    return index;
  }
}
