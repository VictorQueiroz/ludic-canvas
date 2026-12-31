import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { ScrollAreaProps } from './controls.tsx';
import { View } from './primitives.ts';
import type { HostNode } from './runtime/nodes.ts';
import { attachWindow, createScrollHandle, queueWindowJump, scrollTarget, type ScrollHandle } from './scroll.ts';
import { Heights } from './virtual/heights.ts';
import { itemAt } from './virtual/items.ts';
import type { VirtualItemKey, ScrollAlignment } from './virtual-list.tsx';

export interface VirtualFlowHandle {
  readonly scroll: ScrollHandle;
  /** Queue a measured reveal. False for unavailable targets or without a positive viewport. */
  scrollToIndex(index: number, align?: ScrollAlignment): boolean;
  scrollToKey(key: VirtualItemKey, align?: ScrollAlignment): boolean;
}
export interface VirtualFlowProps<T> extends Omit<
  ScrollAreaProps,
  'children' | 'scrollHandle' | 'scrollContent' | 'scrollAxis' | 'multiSelectable'
> {
  items: readonly T[];
  getItemKey(item: T, index: number): VirtualItemKey;
  renderItem(item: T, index: number): ReactNode;
  /** Positive CSS pixels used until Yoga measures the row. */
  estimateItemHeight: number | ((item: T, index: number) => number);
  gap?: number;
  contentPadding?: number;
  /** Extra CSS pixels on each side, in addition to native raster overscan. Defaults to one viewport. */
  overscan?: number;
  initialIndex?: number;
  /** Defaults to start. initialIndex takes precedence over initialScrollOffset. */
  initialAlignment?: ScrollAlignment;
  handle?: VirtualFlowHandle;
}
type Controller = Omit<VirtualFlowHandle, 'scroll'>;
const owners = new WeakMap<VirtualFlowHandle, { current?: Controller }>();
/** Create one independent handle per reading list. */
export function createVirtualFlowHandle(): VirtualFlowHandle {
  const owner: { current?: Controller } = {};
  const handle: VirtualFlowHandle = {
    scroll: createScrollHandle(),
    scrollToIndex: (i, a) => owner.current?.scrollToIndex(i, a) ?? false,
    scrollToKey: (k, a) => owner.current?.scrollToKey(k, a) ?? false,
  };
  owners.set(handle, owner);
  return Object.freeze(handle);
}
function held(node: HostNode): boolean {
  return (
    node.focused ||
    node.pressed ||
    !!node.pointerHeld ||
    node.children.some((c) => 'box' in c && !c.unmounted && held(c))
  );
}
interface Jump {
  key: VirtualItemKey;
  align: ScrollAlignment;
  from: number;
  handle: VirtualFlowHandle;
}
interface Geometry {
  index: Heights;
  width: number;
  scale: number;
  padding: number;
}

/** A vertical reading list. Yoga measures mounted rows; controls inside them own their own interactions. */
export function VirtualFlow<T>({
  items,
  getItemKey,
  renderItem,
  estimateItemHeight,
  gap = 0,
  contentPadding = 0,
  overscan,
  initialIndex,
  initialAlignment = 'start',
  initialScrollOffset,
  handle: supplied,
  style,
  ...props
}: VirtualFlowProps<T>) {
  const [owned] = useState(createVirtualFlowHandle);
  const handle = supplied ?? owned;
  const owner = owners.get(handle);
  if (!owner) throw new Error('Use createVirtualFlowHandle() to create flow handles');
  if (overscan !== undefined && (!Number.isFinite(overscan) || overscan < 0)) throw new Error('Invalid flow overscan');
  const { scroll } = handle;
  const previous = useRef<Geometry | undefined>(undefined);
  const probe = useRef(1);
  const jump = useRef<Jump | undefined>(undefined);
  const index = useMemo(
    () =>
      new Heights(
        items.map(getItemKey),
        items.map((item, i) =>
          typeof estimateItemHeight === 'number' ? estimateItemHeight : estimateItemHeight(item, i),
        ),
        gap,
        contentPadding,
        previous.current?.index,
      ),
    [items, getItemKey, estimateItemHeight, gap, contentPadding],
  );
  // Keep surviving mounted keys through a data commit. The pre-paint pass computes
  // their new window from the live (possibly browser-owned) offset, not a snapshot.
  const [mounted, setMounted] = useState<VirtualItemKey[]>([]);
  function request(i: number, align: ScrollAlignment, viewport: number, from: number, queue = false) {
    const key = itemAt(index.keys, i);
    const requested = index.align(i, viewport, from, align);
    jump.current = { key, align, from, handle };
    if (queue) queueWindowJump(scroll, requested, jump.current);
    return requested;
  }
  useLayoutEffect(() => {
    if (jump.current?.handle !== handle) jump.current = undefined;
    const detach = attachWindow(scroll, {
      measure(node, offset, pending, reveal) {
        if (pending !== undefined && reveal !== jump.current) jump.current = undefined;
        const prior = previous.current;
        const anchor = prior?.index.anchor(offset, index);
        const width = node.box.w,
          scale = node.ctx.textScale;
        if (prior && (width !== prior.width || scale !== prior.scale || contentPadding !== prior.padding))
          index.invalidate();
        previous.current = { index, width, scale, padding: contentPadding };
        for (const row of node.children) {
          if (!('box' in row) || row.unmounted || !row.props.positionInSet) continue;
          index.measure(row.props.positionInSet - 1, row.box.h);
        }
        const target = jump.current;
        const i = target && index.positions.get(target.key);
        let next = pending ?? offset;
        if (target && i !== undefined && node.box.h > 0) next = index.align(i, node.box.h, target.from, target.align);
        else if (anchor && pending === undefined) next = index.top(anchor.index) + anchor.within;
        return { height: index.total, offset: next };
      },
      publish(node) {
        const viewport = node.box.h;
        const extra = overscan ?? viewport;
        const raster = node.scrollRenderRange;
        const indices = new Set<number>();
        if (viewport > 0) {
          let { start, end } = index.range(
            (raster?.start ?? node.scrollY) - extra,
            (raster?.end ?? node.scrollY + viewport) + extra,
          );
          // If many short rows replace large estimates, grow the probe geometrically
          // rather than discovering just one more row per layout. Trim once measured.
          const batch = probe.current;
          if (start < end) {
            if (!index.measured.has(itemAt(index.keys, start))) start = Math.max(0, start - batch + 1);
            if (!index.measured.has(itemAt(index.keys, end - 1))) end = Math.min(items.length, end + batch - 1);
          }
          // Conversely a tiny estimate should not mount the whole dataset to learn
          // that only a few rows fit.
          const pivot = index.first(node.scrollY);
          const limit = Math.max(64, batch * 2, mounted.length * 2);
          start = Math.max(start, pivot - limit);
          end = Math.min(end, pivot + limit);
          for (let i = start; i < end; i++) indices.add(i);
          const target = jump.current && index.positions.get(jump.current.key);
          if (target !== undefined) indices.add(target);
        }
        let moved = false;
        for (const row of node.children) {
          if (!('box' in row) || row.unmounted || !row.props.positionInSet) continue;
          const i = row.props.positionInSet - 1;
          if (held(row)) indices.add(i);
          if (row.props.style?.translateY !== index.top(i)) moved = true;
        }
        const keys = [...indices].sort((a, b) => a - b).map((i) => itemAt(index.keys, i));
        if (moved || keys.length !== mounted.length || keys.some((key, i) => key !== mounted[i]))
          return () => {
            probe.current *= 2;
            setMounted(keys);
          };
        probe.current = 1;
        if (viewport > 0) jump.current = undefined;
      },
    });
    owner.current = {
      scrollToIndex(i, align = 'auto') {
        const state = scroll.getSnapshot();
        if (!state.connected || state.viewportHeight <= 0 || !Number.isSafeInteger(i) || i < 0 || i >= items.length)
          return false;
        request(i, align, state.viewportHeight, scrollTarget(scroll), true);
        return true;
      },
      scrollToKey(key, align) {
        const i = index.positions.get(key);
        return i !== undefined && this.scrollToIndex(i, align);
      },
    };
    return () => {
      detach();
      owner.current = undefined;
    };
  });
  return (
    <View
      {...props}
      role="list"
      scrollHandle={scroll}
      initialScrollOffset={
        initialIndex === undefined
          ? initialScrollOffset
          : (height) =>
              Number.isSafeInteger(initialIndex) && initialIndex >= 0 && initialIndex < items.length
                ? request(initialIndex, initialAlignment, height, 0)
                : 0
      }
      style={{
        ...style,
        padding: 0,
        paddingX: 0,
        paddingY: 0,
        paddingLeft: 0,
        paddingRight: 0,
        paddingTop: 0,
        paddingBottom: 0,
        gap: 0,
        rowGap: 0,
        columnGap: 0,
        flexDirection: 'column',
        overflow: 'scroll',
      }}
    >
      {mounted.map((key) => {
        const i = index.positions.get(key);
        if (i === undefined) return null;
        return (
          <View
            key={typeof key + ':' + key}
            role="listitem"
            positionInSet={i + 1}
            setSize={items.length}
            style={{
              position: 'absolute',
              top: 0,
              // Keep large offsets out of Yoga’s single-precision coordinates.
              translateY: index.top(i),
              left: contentPadding,
              right: contentPadding,
              flexShrink: 0,
            }}
          >
            {renderItem(itemAt(items, i), i)}
          </View>
        );
      })}
    </View>
  );
}
