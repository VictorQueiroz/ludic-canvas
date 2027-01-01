import type { ScrollPath } from './runtime/motion/hosted-scrolls.ts';
import { present } from './present.ts';
import type { HostNode } from './runtime/nodes.ts';
import type { Dim } from './runtime/types.ts';
import { horizontal, maxScroll, viewportOf } from './runtime/scroll-axis.ts';

/** auto uses browser-native scrolling where supported, with canvas fallback. */
export type ScrollMode = 'auto' | 'canvas' | 'native';

/** @internal A root-owned presentation binding. No browser globals cross this contract. */
export interface ScrollDriver {
  setExtent(contentHeight: number, viewportHeight: number): void;
  getOffset(): number;
  setOffset(offset: number): void;
  elasticOffset?(logicalOffset: number): number;
  /** What the host calls this region. */
  readonly region?: number;
}

const nativeCallbacks = new WeakSet<object>();
/** @internal Collection bookkeeping does not claim the native pan gesture. */
export function nativeScrollCallback<T extends (...args: never[]) => unknown>(callback: T): T {
  nativeCallbacks.add(callback);
  return callback;
}
/** @internal */
export const isNativeScrollCallback = (callback: unknown) =>
  typeof callback === 'function' && nativeCallbacks.has(callback);

/** Latest laid-out scroll state of a region, in local CSS pixels (before visual transforms). */
export interface ScrollSnapshot {
  readonly connected: boolean;
  readonly mode: 'canvas' | 'native';
  readonly axis: 'vertical' | 'horizontal';
  /** Along the axis, like `maxOffset`. */
  readonly offset: number;
  readonly viewportWidth: number;
  readonly viewportHeight: number;
  /** The viewport's width unless the region scrolls horizontally. */
  readonly contentWidth: number;
  /** The viewport's height unless the region scrolls vertically. */
  readonly contentHeight: number;
  readonly maxOffset: number;
  /** The region's id on a host that scrolls it natively, as given to the host with its geometry. */
  readonly region?: number;
}

/** Attach to one ScrollArea at a time. Commands take effect in the next application frame. */
export interface ScrollHandle {
  getSnapshot(): ScrollSnapshot;
  /** Synchronous store subscription. Return value removes the listener. */
  subscribe(listener: () => void): () => void;
  /** Finite offset; clamped to the laid-out extent. May be queued before mounting. */
  scrollTo(offset: number): void;
  scrollBy(delta: number): void;
}
/** @internal Only measured windows need extra layout passes. */
export function hasMeasuredWindow(node: HostNode) {
  return !!(node.props.scrollHandle && stores.get(node.props.scrollHandle)?.window);
}
interface MeasuredWindow {
  measure(node: HostNode, offset: number, pending?: number, reveal?: object): { height: number; offset: number };
  publish(node: HostNode): (() => void) | undefined;
}
/** @internal The committed window participates in the root's pre-paint layout loop. */
export function attachWindow(handle: ScrollHandle, window: MeasuredWindow) {
  const store = present(stores.get(handle), 'scroll handle');
  if (store.window) throw new Error('A flow handle can attach to only one VirtualFlow at a time');
  store.window = window;
  return () => {
    store.window = undefined;
  };
}
interface Store {
  window?: MeasuredWindow;
  snapshot: ScrollSnapshot;
  listeners: Set<() => void>;
  frameListeners: Set<() => void>;
  node?: HostNode;
  pending?: number;
  reveal?: object;
  restore?: { from: number; to: number };
}
const stores = new WeakMap<ScrollHandle, Store>();
const empty = (): ScrollSnapshot =>
  Object.freeze({
    connected: false,
    mode: 'canvas',
    axis: 'vertical',
    offset: 0,
    viewportWidth: 0,
    viewportHeight: 0,
    contentWidth: 0,
    contentHeight: 0,
    maxOffset: 0,
  });
const finite = (value: number) => {
  if (!Number.isFinite(value)) throw new Error('Scroll offset must be finite');
};

/** Create an independent scroll store. No active-root singleton or browser listeners. */
export function createScrollHandle(): ScrollHandle {
  const state: Store = { snapshot: empty(), listeners: new Set(), frameListeners: new Set() };
  const handle: ScrollHandle = Object.freeze({
    getSnapshot: () => state.snapshot,
    subscribe(listener: () => void) {
      state.listeners.add(listener);
      return () => {
        state.listeners.delete(listener);
      };
    },
    scrollTo(offset: number) {
      finite(offset);
      state.reveal = undefined;
      state.pending = offset;
      state.restore = undefined;
      state.node?.ctx.wake?.();
    },
    scrollBy(delta: number) {
      finite(delta);
      const offset = scrollTarget(handle) + delta;
      finite(offset);
      state.reveal = undefined;
      state.pending = offset;
      state.node?.ctx.wake?.();
    },
  });
  stores.set(handle, state);
  return handle;
}
function emit(state: Store, node: HostNode) {
  for (const listener of [...state.listeners]) {
    try {
      listener();
    } catch (error) {
      if (node.ctx.onError) node.ctx.onError(error);
      else console.error(error);
    }
  }
}
function spacing(value: Dim | undefined, width: number) {
  if (value === undefined || value === 'auto') return 0;
  const points = typeof value === 'number' ? value : (parseFloat(value) * width) / 100;
  return Number.isFinite(points) ? Math.max(0, points) : 0;
}

// Compatibility estimate for earlier reactors and custom layout adapters
// without margin readback. A shrink-wrapped box can be narrower than the
// space Yoga used, so always prefer the resolved margin when available.
function innerWidth(node: HostNode): number {
  const style = node.props.style;
  const horizontal = style?.paddingX ?? style?.padding;
  const left = style?.paddingLeft ?? horizontal;
  const right = style?.paddingRight ?? horizontal;
  const owner = typeof left === 'string' || typeof right === 'string' ? ownerWidth(node) : 0;
  return Math.max(0, node.box.w - spacing(left, owner) - spacing(right, owner));
}

/** The width a box's percentages refer to. An absolute box measures its parent's padding too. */
function ownerWidth(node: HostNode): number {
  if (!node.parent) return 0;
  return node.props.style?.position === 'absolute' ? node.parent.box.w : innerWidth(node.parent);
}

function displayHidden(node: HostNode) {
  // Yoga zeros an entire display:none subtree, including otherwise fixed
  // margins. A zero-height viewport alone can still have scrollable content.
  if (node.box.h === 0) {
    for (let parent: HostNode | undefined = node; parent; parent = parent.parent)
      if (parent.props.style?.display === 'none') return true;
  }
  return false;
}

function flowExtent(node: HostNode) {
  let bottom = 0;
  let width: number | undefined;
  for (const child of node.children) {
    if (!('box' in child) || child.unmounted) continue;
    const style = child.props.style;
    if (style?.display === 'none') continue;
    const margin = style?.marginBottom ?? style?.marginY ?? style?.margin;
    let edge = child.box.y + child.box.h;
    // Negative margins can overlap siblings, but must not clip the child's own box.
    if (margin !== undefined && margin !== 'auto' && style?.position !== 'absolute' && child.type !== 'line')
      edge +=
        typeof margin === 'number'
          ? spacing(margin, 0)
          : Math.max(0, node.ctx.layout.marginBottom?.(child.yoga) ?? spacing(margin, (width ??= innerWidth(node))));
    bottom = Math.max(bottom, edge);
  }
  return Math.max(0, bottom + node.ctx.layout.paddingBottom(node.yoga));
}

/** The far edge of a horizontal region's content, from resolved boxes and its style's own right-hand spacing. */
function rowExtent(node: HostNode) {
  let right = 0;
  for (const child of node.children) {
    if (!('box' in child) || child.unmounted) continue;
    const style = child.props.style;
    if (style?.display === 'none') continue;
    const inFlow = style?.position !== 'absolute' && child.type !== 'line';
    const margin = inFlow ? (style?.marginRight ?? style?.marginX ?? style?.margin) : undefined;
    right = Math.max(right, child.box.x + child.box.w + spacing(margin, innerWidth(node)));
  }
  const style = node.props.style;
  return right + spacing(style?.paddingRight ?? style?.paddingX ?? style?.padding, ownerWidth(node));
}

/** @internal Publish after layout, before paint. */
export function prepareScroll(node: HostNode, layoutVersion: number) {
  if (node.props.style?.overflow !== 'scroll') return;
  if (node.props.scrollMode !== undefined && !['auto', 'canvas', 'native'].includes(node.props.scrollMode))
    throw new Error('Unknown scrollMode');
  const across = horizontal(node);
  if (across && node.props.scrollMode === 'native') throw new Error('Horizontal scrolling uses the canvas');
  if (across && node.props.scrollContent) throw new Error('scrollContent requires a vertical region');
  if (across) node.scrollDriver = undefined;
  if (node.props.scrollMode === 'native' && !node.ctx.nativeScrollSupported)
    throw new Error('Native scrolling requires a supported browser root');
  const handle = node.props.scrollHandle;
  const state = handle ? stores.get(handle) : undefined;
  if (handle && !state) throw new Error('Use createScrollHandle() to create scroll handles');
  if (state) {
    if (state.node && state.node !== node)
      throw new Error('A scroll handle can attach to only one ScrollArea at a time');
    state.node = node;
  }
  if (displayHidden(node)) {
    // Publish the actual empty viewport without clamping the logical
    // destination or consuming commands until Yoga has a visible range.
    node.hiddenScrollOffset ??= node.scrollDriver?.getOffset() ?? node.scrollY;
    node.scrollY = 0;
    node.contentHeight = 0;
    node.scrollExtentVersion = undefined;
    return;
  }
  const content = node.props.scrollContent;
  if (content) {
    if (!Number.isFinite(content.height) || content.height < 0 || !Number.isFinite(content.origin))
      throw new Error('scrollContent requires a finite nonnegative height and finite origin');
    if (node.props.scrollMode === 'native') throw new Error('scrollContent requires canvas scrolling');
    // Detach before issuing commands: the previous host extent may truncate the logical offset.
    if (node.scrollDriver)
      node.scrollY = Math.max(
        0,
        Math.min(node.scrollDriver.getOffset(), node.scrollSnapshot?.maxOffset ?? maxScroll(node)),
      );
    node.scrollDriver = undefined;
    node.scrollRenderRange = undefined;
  }
  // Resolved margins can change even if a shrink-wrapped box does not.
  // Re-read on calculation, never on a scroll-only frame or command retry.
  const live = state?.window
    ? (node.hiddenScrollOffset ?? node.scrollDriver?.getOffset() ?? node.scrollY)
    : node.scrollY;
  const measured = state?.window?.measure(node, live, state.pending, state.reveal);
  if (measured) {
    node.contentHeight = measured.height;
    if (state?.pending !== undefined) state.pending = measured.offset;
    else if (node.hiddenScrollOffset !== undefined) node.hiddenScrollOffset = measured.offset;
  } else if (content) {
    node.contentHeight = content.height;
    node.scrollExtentVersion = undefined;
  } else if (node.scrollExtentVersion !== layoutVersion) {
    node.contentHeight = across ? rowExtent(node) : flowExtent(node);
    node.scrollExtentVersion = layoutVersion;
  }
  const maxOffset = maxScroll(node);
  // Update the browser's range before commands/anchors, so it cannot clamp to an old extent.
  const viewport = viewportOf(node);
  node.scrollDriver?.setExtent(node.contentHeight, viewport);
  // A shrinking range can move the viewport even when its logical anchor hasn't changed.
  const clamped = live > maxOffset && (node.scrollSnapshot?.maxOffset ?? 0) > maxOffset;
  if (
    measured &&
    state?.pending === undefined &&
    node.hiddenScrollOffset === undefined &&
    (measured.offset !== live || clamped)
  ) {
    // Rebase, don't issue a command: a command would cancel a seek or finger coast.
    node.scrollY = Math.max(0, Math.min(measured.offset, maxOffset));
    if (measured.offset !== live) node.scrollDriver?.setOffset(node.scrollY);
    const shift = (node.scrollDriver?.getOffset() ?? node.scrollY) - live;
    node.flowShift = (node.flowShift ?? 0) + shift;
    if (node.scrollSeek) {
      node.scrollSeek.target += shift;
      if ('running' in node.scrollSeek && node.scrollSeek.running) node.scrollSeek.running.target += shift;
    }
  }
  if (node.hiddenScrollOffset !== undefined) {
    if (state?.pending === undefined) setScrollPosition(node, node.hiddenScrollOffset);
    node.hiddenScrollOffset = undefined;
  }
  if (!node.scrollInitialized && (viewport > 0 || state?.pending !== undefined)) {
    if (state?.pending === undefined && node.props.initialScrollOffset) {
      const offset = node.props.initialScrollOffset(viewport);
      finite(offset);
      setScrollPosition(node, offset);
    }
    node.scrollInitialized = true;
  }
  const restore = state?.restore;
  const pending = state?.pending;
  if (state?.pending !== undefined) {
    setScrollPosition(node, state.pending);
    state.pending = undefined;
    state.reveal = undefined;
  }
  if (node.scrollDriver) node.scrollY = node.scrollDriver.getOffset();
  node.scrollY = Math.max(0, Math.min(node.scrollY, maxOffset));
  if (state && restore) {
    // A subsequent scrollBy is relative to the pending anchor, but only
    // the restored part should offset layout motion.
    const anchored = restore.to === pending ? node.scrollY : Math.max(0, Math.min(restore.to, maxOffset));
    node.anchorShift = (node.anchorShift ?? 0) + (anchored - restore.from);
    state.restore = undefined;
  }
}

// A contact and its subsequent coast share ownership of the scroll route.
// A command on a parent must also stop a child from handing it residual travel.
export function interruptGlide(node: HostNode) {
  const ctx = node.ctx;
  const pending = ctx?.pendingGlide;
  if (pending) {
    if ('node' in pending) {
      for (let n: HostNode | undefined = pending.node; n; n = n.parent) {
        if (n === node) {
          delete ctx.pendingGlide;
          break;
        }
      }
    } else {
      // The host has not returned the initial placement yet, so the contact
      // cannot identify its scroll route until after this interruption.
      (pending.interrupted ??= new Set()).add(node);
    }
  }
  ctx?.touchGlide?.interrupt(node);
}

/**
 * @internal Focus and direct text gestures take ownership even if the target
 * is already visible. Don't write an unchanged offset back to a native host.
 */
export function interruptScrollPath(node: HostNode | undefined) {
  for (let n = node; n; n = n.parent) {
    if (n.props.style?.overflow === 'scroll') {
      n.ctx?.hostedScrolls?.catchUp(n);
      n.scrollSeek = undefined;
      interruptGlide(n);
    }
    if (n.props.modal) break;
  }
}

/** @internal Native editors own these keys even when the caret does not produce an edit event. */
export function editorTakesScroll({
  key,
  ctrlKey,
  metaKey,
  isComposing,
}: Pick<import('./platform/host.ts').HostKeyEvent, 'key' | 'ctrlKey' | 'metaKey' | 'isComposing'>) {
  return (
    isComposing ||
    key.startsWith('Arrow') ||
    key === 'Home' ||
    key === 'End' ||
    key === 'PageUp' ||
    key === 'PageDown' ||
    key === 'Backspace' ||
    key === 'Delete' ||
    key === 'Enter' ||
    ((ctrlKey || metaKey) && key.toLowerCase() === 'a')
  );
}

/** @internal Commands/focus share one writer; gestures are read without echoing scrollTop. */
export function setScrollPosition(node: HostNode, offset: number, contact?: object) {
  if (!contact || node.ctx?.pendingGlide !== contact) interruptGlide(node);
  node.elastic = undefined;
  node.overscrollY = 0;
  node.scrollSeek = undefined;
  node.scrollY = Math.max(0, Math.min(offset, maxScroll(node)));
  node.scrollDriver?.setOffset(node.scrollY);
  node.ctx?.wake?.();
}

/**
 * The rubber band of macOS and iOS scroll views, as WebKit's ScrollingEffectsController (macOS) and Chromium's
 * macOS elastic overscroll draw it for a trackpad:
 *
 * - Fingers pulling past an end stretch the content with growing resistance (the hyperbolic damping AppKit
 *   applies against the viewport's length), and it springs back once the input stops.
 * - Momentum reaching an end bounces: its velocity drives the spring `(stretch + v·t·0.31)·e^(-t·20/1.6)`, and
 *   the rest of that momentum is ignored (WebKit: "Ignore the rest of a momentum scroll, which would
 *   otherwise fight the spring animation").
 *
 * Browsers know a wheel event's phase (fingers, momentum); JavaScript does not, and browsers coalesce events per
 * frame, so single deltas jitter. What is visible instead: a stream (events less than 100 ms apart) that
 * scrolled the content into an end is a flick arriving there, and bounces; the rest of that stream is ignored
 * until it pauses or reverses, whatever its deltas do. A stream that starts at the end is a pull and stretches,
 * until its deltas decay (the fingers lifted and momentum took over), which bounces it too. Either way the
 * content is home within about half a second, never held out while a second of momentum runs down.
 */
export const RUBBER_BAND = {
  /** Finger resistance: a stretch of `extent * (1 - 1 / (overscroll * coefficient / extent + 1))`. */
  coefficient: 0.55,
  /** The spring (kRubberbandStiffness, kRubberbandPeriod, kRubberbandAmplitude). */
  stiffness: 20,
  period: 1.6,
  amplitude: 0.31,
  /** Input pauses longer than this (the fingers lifted, momentum ended) start the spring-back. */
  idleMs: 120,
  /** Events closer than this are one stream (WebKit's scrollVelocityZeroingTimeout). */
  streamGapMs: 100,
  /** Velocity is the stream's deltas over this window (smoothing per-frame coalescing). */
  velocityWindowMs: 60,
  /** A pull whose deltas fall below this share of its strongest, three events running, has been let go. */
  decay: 0.6,
  /** The fastest arrival a bounce takes (px/s): a flick into an end never throws the content further. */
  maxBounceSpeed: 12000,
  /** Below this the stretch is gone (half a device pixel at 2x). */
  restPx: 0.5,
};

/** The visible stretch for `overscroll` pixels of input past an end of a region `extent` pixels long. */
export function stretchFor(overscroll: number, extent: number) {
  const e = Math.max(1, extent);
  return Math.sign(overscroll) * (1 - 1 / ((Math.abs(overscroll) * RUBBER_BAND.coefficient) / e + 1)) * e;
}
/** The input that produced a stretch (stretchFor's inverse). */
export function overscrollFor(stretch: number, extent: number) {
  const e = Math.max(1, extent);
  const s = Math.min(Math.abs(stretch), e * 0.999);
  return (Math.sign(stretch) * e * (1 / (1 - s / e) - 1)) / RUBBER_BAND.coefficient;
}
/** The spring at `t` seconds from a stretch `from` moving at `velocity` px/s (outward when it shares its sign). */
export function springAt(from: number, velocity: number, t: number) {
  const { stiffness, period, amplitude } = RUBBER_BAND;
  return (from + velocity * t * amplitude) * Math.exp((-t * stiffness) / period);
}

/** The rest of a stretched region's spring back. */
export function springPath(node: HostNode, now: number): ScrollPath | undefined {
  const spring = node.elastic?.spring;
  if (!spring) return;
  const { scrollY } = node;
  const { from, velocity } = spring;
  const { stiffness, period, amplitude, restPx } = RUBBER_BAND;
  const began = Math.max(0, now - spring.at);
  const at = (t: number) => springAt(from, velocity, (began + t) / 1000);
  let duration = 0;
  while (Math.abs(at(duration)) >= restPx || began + duration <= 50) duration += 5;
  return {
    duration,
    step: 20,
    at: (t) => scrollY + (t < duration ? at(t) : 0),
    slope: (t) => {
      const fade = Math.exp((-(began + t) / 1000) * (stiffness / period));
      return t < duration ? (velocity * amplitude * fade - (stiffness / period) * at(t)) / 1000 : 0;
    },
  };
}

/** A region's wheel stream and rubber band (HostNode.elastic). */
export interface ElasticState {
  lastInput: number;
  /** The current stream's recent events, [time, delta], for its velocity. */
  recent: [number, number][];
  /** px/s over the stream's last few events, 0 at its start. */
  velocity: number;
  /** The current stream scrolled the content (so reaching an end is an arrival, not a pull). */
  moved: boolean;
  /** A pull's strongest delta and how many events running have been below `decay` of it. */
  peak: number;
  fading: number;
  /** The direction of a stream that bounced: its rest is ignored until it pauses or reverses. */
  momentum: number;
  /** The spring running: from a bounce (with velocity) or a release (from rest). */
  spring?: { at: number; from: number; velocity: number };
}

function track(state: ElasticState, delta: number, now: number) {
  if (now < state.lastInput || now - state.lastInput >= RUBBER_BAND.streamGapMs) {
    state.recent = [];
    state.moved = false;
    state.momentum = 0;
    state.peak = 0;
    state.fading = 0;
  }
  state.lastInput = now;
  state.recent.push([now, delta]);
  let first = present(state.recent[0], 'scroll delta');
  while (state.recent.length > 64 || (state.recent.length > 2 && now - first[0] > RUBBER_BAND.velocityWindowMs)) {
    state.recent.shift();
    first = present(state.recent[0], 'scroll delta');
  }
  const span = now - first[0];
  let sum = 0;
  for (let i = 1; i < state.recent.length; i++) sum += state.recent[i]?.[1] ?? 0;
  state.velocity = span >= 1 ? sum / (span / 1000) : 0;
}

/** Bounce from the current stretch with the stream's velocity, and let the rest of the stream go by. */
function bounce(node: HostNode, state: ElasticState, now: number, direction: number) {
  const speed = Math.sign(state.velocity) === direction ? Math.abs(state.velocity) : 0;
  state.spring = {
    at: now,
    from: node.overscrollY,
    velocity: direction * Math.min(speed, RUBBER_BAND.maxBounceSpeed),
  };
  state.momentum = direction;
}

/**
 * @internal A wheel scroll of `delta` pixels on a canvas-scrolled region at `now` (ms). Elastic input (a
 * trackpad on macOS or iOS) stretches or bounces past the ends and keeps the scroll inside the region;
 * otherwise the offset clamps and an unmoved region lets the wheel go on (to an outer scroller or the page).
 * Returns whether the region took it.
 */
export function wheelScroll(node: HostNode, delta: number, elastic: boolean, now: number): boolean {
  const max = maxScroll(node);
  const extent = viewportOf(node);
  if (!delta || !Number.isFinite(delta)) return false;
  interruptGlide(node);
  node.ctx.hostedScrolls?.catchUp(node);
  if (!elastic || node.ctx.motionPreferences?.reducedMotion || node.scrollDriver || max === 0 || extent <= 0) {
    const before = node.scrollY;
    setScrollPosition(node, before + delta);
    return node.scrollY !== before;
  }
  node.scrollSeek = undefined;
  const state: ElasticState = (node.elastic ??= {
    lastInput: -Infinity,
    recent: [],
    velocity: 0,
    moved: false,
    peak: 0,
    fading: 0,
    momentum: 0,
  });
  track(state, delta, now);
  // The rest of a stream that bounced: ignored, whatever its deltas do, until it pauses or reverses.
  if (state.momentum) {
    if (Math.sign(delta) === state.momentum) return true;
    state.momentum = 0;
  }
  let rest = delta;
  if (node.overscrollY !== 0) {
    const direction = Math.sign(node.overscrollY);
    if (Math.sign(rest) === direction && !state.spring) {
      // A pull: it stretches while the fingers drive it; once its deltas decay, the fingers have let go.
      state.peak = Math.max(state.peak, Math.abs(rest));
      state.fading = Math.abs(rest) < state.peak * RUBBER_BAND.decay ? state.fading + 1 : 0;
      if (state.fading >= 3) {
        bounce(node, state, now, direction);
        return true;
      }
    }
    // New input takes the content from wherever the spring had it; the input first moves the stretch, and
    // only what crosses back scrolls the content.
    state.spring = undefined;
    const input = overscrollFor(node.overscrollY, extent) + rest;
    if (Math.sign(input) === direction) {
      node.overscrollY = stretchFor(input, extent);
      return true;
    }
    node.overscrollY = 0;
    rest = input;
  }
  state.spring = undefined;
  const before = node.scrollY;
  const target = before + rest;
  node.scrollY = Math.max(0, Math.min(max, target));
  if (node.scrollY !== before) state.moved = true;
  if (target < 0 || target > max) {
    const past = target < 0 ? target : target - max;
    node.overscrollY = stretchFor(past, extent);
    if (state.moved) bounce(node, state, now, Math.sign(past));
    else {
      state.peak = Math.abs(rest);
      state.fading = 0;
    }
    return true;
  }
  return node.scrollY !== before || rest !== delta;
}

/** @internal Advance a stretched region's spring; true while it still moves (keep painting). */
export function stepOverscroll(node: HostNode, now: number): boolean {
  const state = node.elastic;
  if (!state || node.overscrollY === 0) return false;
  if (!state.spring) {
    // Fingers still pulling: hold the stretch until the input pauses, then spring back from rest.
    if (now - state.lastInput < RUBBER_BAND.idleMs) return true;
    state.spring = { at: now, from: node.overscrollY, velocity: 0 };
  }
  const t = Math.max(0, now - state.spring.at) / 1000;
  const stretch = springAt(state.spring.from, state.spring.velocity, t);
  if (Math.abs(stretch) < RUBBER_BAND.restPx && (t > 0.05 || state.spring.velocity === 0)) {
    node.overscrollY = 0;
    state.spring = undefined;
    return false;
  }
  node.overscrollY = stretch;
  return true;
}

/** @internal Raster overscan belongs to the owning root, not application list state. */
export function getScrollRenderRange(handle: ScrollHandle) {
  return stores.get(handle)?.node?.scrollRenderRange;
}

/** @internal Claim commands on commit, never from a speculative React render. */
export function attachScroll(node: HostNode) {
  const state = node.props.scrollHandle && stores.get(node.props.scrollHandle);
  // A replacement can commit before its predecessor detaches. Validate
  // competing live owners in prepareScroll, after all mutations finish.
  if (state && !state.node) state.node = node;
}

/** @internal Publish after layout and presentation synchronization, before paint. */
export function updateScroll(node: HostNode, notifications: (() => void)[], publication: 'verify' | 'publish') {
  if (node.props.style?.overflow !== 'scroll') return;
  const maxOffset = maxScroll(node);
  const state = node.props.scrollHandle ? stores.get(node.props.scrollHandle) : undefined;
  const refresh = state?.window?.publish(node);
  if (refresh && publication === 'verify')
    throw new Error('Measured window did not settle within the publication budget');
  if (refresh) notifications.push(refresh);
  const mode = node.scrollDriver ? 'native' : 'canvas';
  const across = horizontal(node);
  const axis = across ? 'horizontal' : 'vertical';
  const range = node.scrollRenderRange;
  const previousRange = node.scrollPublishedRange;
  const prev = node.scrollSnapshot;
  const unchanged =
    prev &&
    prev.mode === mode &&
    prev.axis === axis &&
    previousRange?.start === range?.start &&
    previousRange?.end === range?.end &&
    prev.offset === node.scrollY &&
    prev.viewportWidth === node.box.w &&
    prev.viewportHeight === node.box.h &&
    (across ? prev.contentWidth : prev.contentHeight) === node.contentHeight;
  if (publication === 'verify' && state?.listeners.size && (!unchanged || state.snapshot !== prev))
    throw new Error('Scroll subscriptions did not settle within the publication budget');
  if (unchanged) {
    if (state && state.snapshot !== prev) {
      state.snapshot = prev;
      if (state.listeners.size) notifications.push(() => emit(state, node));
    }
    return;
  }
  const snapshot: ScrollSnapshot = Object.freeze({
    connected: true,
    mode,
    axis,
    offset: node.scrollY,
    viewportWidth: node.box.w,
    viewportHeight: node.box.h,
    contentWidth: across ? node.contentHeight : node.box.w,
    contentHeight: across ? node.box.h : node.contentHeight,
    maxOffset,
    ...(node.scrollDriver?.region === undefined ? {} : { region: node.scrollDriver.region }),
  });
  node.scrollSnapshot = snapshot;
  node.scrollPublishedRange = range;
  if (state) {
    state.snapshot = snapshot;
    if (state.listeners.size) notifications.push(() => emit(state, node));
  }
  if (node.props.onScroll && !node.scrollEventQueued) {
    node.scrollEventQueued = true;
    queueMicrotask(() => {
      node.scrollEventQueued = false;
      if (node.unmounted) return;
      try {
        if (node.scrollSnapshot) node.props.onScroll?.(node.scrollSnapshot);
      } catch (error) {
        if (node.ctx.onError) node.ctx.onError(error);
        else console.error(error);
      }
    });
  }
}
/** @internal Release ownership without retaining the host node in application handles. */
export function detachScroll(handle: ScrollHandle | undefined, node: HostNode) {
  const state = handle && stores.get(handle);
  if (!state || state.node !== node) return;
  state.node = undefined;
  state.restore = undefined;
  state.pending = undefined;
  state.reveal = undefined;
  if (!state.snapshot.connected) return;
  state.snapshot = empty();
  emit(state, node);
}

/** @internal Collection focus settles after painted geometry and mirrors exist. */
export function observeScrollFrames(handle: ScrollHandle, listener: () => void): () => void {
  const state = present(stores.get(handle), 'scroll handle');
  state.frameListeners.add(listener);
  return () => {
    state.frameListeners.delete(listener);
  };
}
// Keep the reveal identity with the pending command, independent of React effect
// reattachment. A later pixel command supersedes it even at the same offset.
export function queueWindowJump(handle: ScrollHandle, offset: number, reveal: object) {
  handle.scrollTo(offset);
  present(stores.get(handle), 'scroll handle').reveal = reveal;
}
/** @internal Include unflushed commands when computing a subsequent reveal. */
export function scrollTarget(handle: ScrollHandle): number {
  const state = stores.get(handle);
  const node = state?.node;
  // A renderer that plays the scroll can be ahead of the last frame.
  const shown = node?.ctx.hostedScrolls?.shown(node);
  return (
    state?.pending ??
    node?.hiddenScrollOffset ??
    (state?.window && node?.scrollDriver?.getOffset()) ??
    (node && shown !== undefined ? Math.max(0, Math.min(maxScroll(node), shown)) : node?.scrollY) ??
    handle.getSnapshot().offset
  );
}
/** @internal */
export function hasPendingScroll(handle: ScrollHandle): boolean {
  const state = stores.get(handle);
  return state?.pending !== undefined && state.node?.hiddenScrollOffset === undefined;
}
/** @internal Called only by the owning application's frame; never starts a loop. */
export function finishScrollFrame(node: HostNode) {
  const state = node.props.scrollHandle && stores.get(node.props.scrollHandle);
  if (state?.node === node)
    for (const listener of [...state.frameListeners]) {
      try {
        listener();
      } catch (error) {
        if (node.ctx.onError) node.ctx.onError(error);
        else console.error(error);
      }
    }
}

/** @internal Compose consecutive unpainted restores, but never override a caller's pending scroll. */
export function scrollAnchorOffset(handle: ScrollHandle) {
  const state = stores.get(handle);
  if (!state) throw new Error('Use createScrollHandle() to create scroll handles');
  if (state.pending !== undefined && state.pending !== state.restore?.to) return;
  return state.pending ?? state.node?.hiddenScrollOffset ?? state.snapshot.offset;
}

/** @internal Only viewport preservation, not user scrolling, offsets row layout changes. */
export function restoreScrollAnchor(handle: ScrollHandle, offset: number) {
  const state = stores.get(handle);
  if (!state) throw new Error('Use createScrollHandle() to create scroll handles');
  finite(offset);
  state.restore = { from: state.snapshot.offset, to: offset };
  state.pending = offset;
  state.node?.ctx.wake?.();
}
