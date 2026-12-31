import { settledTween, type Tween } from './channel.ts';

// Plain boxes still need resting targets for transitions added on a later render.
// Share each prefix of the painter's scalar writes. Other orders simply fall back
// to a private map. A settled channel has no running clock.
const resting = new Map<string, Tween>();
const empty = new Map<string, Tween>();
const prefixes = [empty];
for (const key of ['opacity', 'translateX', 'translateY', 'scale', 'borderRadius']) {
  const tween = settledTween([key === 'opacity' || key === 'scale' ? 1 : 0], 0);
  Object.freeze(tween.to);
  resting.set(key, Object.freeze(tween));
  prefixes.push(new Map(resting));
}

export class TweenStore {
  private shared: ReadonlyMap<string, Tween> = empty;
  private owned?: Map<string, Tween>;

  copy() {
    const copy = new TweenStore();
    copy.shared = this.shared;
    if (this.owned) copy.owned = new Map(this.owned);
    return copy;
  }
  get(key: string) {
    return (this.owned ?? this.shared).get(key);
  }
  has(key: string) {
    return (this.owned ?? this.shared).has(key);
  }
  keys() {
    return (this.owned ?? this.shared).keys();
  }
  values() {
    return (this.owned ?? this.shared).values();
  }
  [Symbol.iterator]() {
    return (this.owned ?? this.shared)[Symbol.iterator]();
  }
  set(key: string, tween: Tween) {
    if (!this.owned && !tween.spec && tween.from === tween.to && tween.to.length === 1) {
      const next = prefixes[this.shared.size + 1];
      if (next && !this.shared.has(key) && Object.is(next.get(key)?.to[0], tween.to[0])) {
        this.shared = next;
        return;
      }
    }
    (this.owned ??= new Map(this.shared)).set(key, tween);
  }
  delete(key: string) {
    if (this.has(key)) (this.owned ??= new Map(this.shared)).delete(key);
  }
  clear() {
    if (this.owned) this.owned.clear();
    else this.shared = empty;
  }
}
