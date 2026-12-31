import { rowExit, rowSpacer } from './virtual/row-motion.ts';
import { itemAt } from './virtual/items.ts';
import { ItemIndex } from './virtual/keys.ts';
import { useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { ScrollAreaProps } from './controls.tsx';
import { useUIRoot } from './context.ts';
import { View } from './primitives.ts';
import {
  createScrollHandle,
  restoreScrollAnchor,
  observeScrollFrames,
  scrollAnchorOffset,
  scrollTarget,
  getScrollRenderRange,
  nativeScrollCallback,
  type ScrollHandle,
} from './scroll.ts';
import { fixedRange, offsetForIndex, type ScrollAlignment } from './virtual/range.ts';
import type { CommonProps, Interactive, UIKeyEvent, ViewStyle } from './runtime/types.ts';

export type VirtualItemKey = string | number;
export type { ScrollAlignment } from './virtual/range.ts';
/** An imperative collection handle; all operations use the owning root's application frames. */
export interface VirtualListHandle {
  readonly scroll: ScrollHandle;
  /** False before layout, after unmount or for an invalid index. */
  scrollToIndex(index: number, align?: ScrollAlignment): boolean;
  /** Scroll, mount and focus. Resolves after a frame, or false on cancellation/unavailable targets. */
  focusIndex(index: number): Promise<boolean>;
  focusKey(key: VirtualItemKey): Promise<boolean>;
}
export interface VirtualItemState {
  /** The list's current tab stop, even while another control has focus. */
  active: boolean;
  /** True only while this row holds keyboard focus. */
  focused: boolean;
  selected: boolean;
  disabled: boolean;
}
interface Controller {
  scrollToIndex(index: number, align?: ScrollAlignment): boolean;
  focusIndex(index: number): Promise<boolean>;
  focusKey(key: VirtualItemKey): Promise<boolean>;
}
interface Interaction {
  active?: string;
  focused?: string;
  pointer?: string;
  pending?: string;
}
interface CollectionStore {
  current?: Controller;
  snapshot: Interaction;
  subscribe(listener: () => void): () => void;
  getSnapshot(): Interaction;
  listeners: Set<() => void>;
  pending?: { key: string; resolve: (focused: boolean) => void };
}
const controllers = new WeakMap<VirtualListHandle, CollectionStore>();
/** Keyboard moves have no caller to await them. An unavailable row resolves false; only a defect rejects. */
const reportFocus = (error: unknown) => console.error('[ludic-canvas] virtual list focus failed', error);
const keyString = (key: VirtualItemKey) => `${typeof key}:${key}`;
function publish(store: CollectionStore, next: Interaction) {
  if (
    store.snapshot.active === next.active &&
    store.snapshot.focused === next.focused &&
    store.snapshot.pointer === next.pointer &&
    store.snapshot.pending === next.pending
  )
    return;
  store.snapshot = Object.freeze(next);
  for (const listener of [...store.listeners]) listener();
}
function complete(store: CollectionStore, result: boolean) {
  const pending = store.pending;
  store.pending = undefined;
  publish(store, { ...store.snapshot, pending: undefined });
  pending?.resolve(result);
}
/** Create one independent handle per collection. Does not retain items or a root after unmount. */
export function createVirtualListHandle(): VirtualListHandle {
  const listeners = new Set<() => void>();
  const store: CollectionStore = {
    snapshot: Object.freeze({}),
    listeners,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => store.snapshot,
  };
  const handle: VirtualListHandle = Object.freeze({
    scroll: createScrollHandle(),
    scrollToIndex: (index: number, align?: ScrollAlignment) => store.current?.scrollToIndex(index, align) ?? false,
    focusIndex: (index: number) => store.current?.focusIndex(index) ?? Promise.resolve(false),
    focusKey: (key: VirtualItemKey) => store.current?.focusKey(key) ?? Promise.resolve(false),
  });
  controllers.set(handle, store);
  return handle;
}
/** Fixed-height listbox with application-owned selection. Row contents are visual; put independent controls outside options. */
export interface VirtualListProps<T> extends Omit<
  ScrollAreaProps,
  'children' | 'scrollHandle' | 'scrollContent' | 'multiSelectable'
> {
  items: readonly T[];
  getItemKey(item: T, index: number): VirtualItemKey;
  getItemLabel(item: T, index: number): string;
  /** Entry, removal and layout motion for a mounted row, keyed by getItemKey. */
  getItemTransition?: (item: T, index: number) => Pick<CommonProps, 'enter' | 'exit' | 'move'> | undefined;
  renderItem(item: T, index: number, state: VirtualItemState): ReactNode;
  itemHeight: number;
  gap?: number;
  /** Uniform inset in CSS pixels. Use this instead of style.padding. */
  contentPadding?: number;
  /** Extra rows on each side. Default: 2, in addition to any native raster overscan. Interaction targets may retain three more rows. */
  overscan?: number;
  /** Retain the mounted window until the viewport leaves the overscan. */
  retainWindow?: boolean;
  /** Lazy lookup requires unique stable keys and skips collection-wide duplicate validation. */
  keyLookup?: 'validated' | 'lazy';
  rowStyle?: ViewStyle | ((item: T, index: number, state: VirtualItemState) => ViewStyle);
  rowHoverStyle?: Interactive['hoverStyle'];
  rowPressStyle?: Interactive['pressStyle'];
  /** Application-owned selection; focus/navigation does not select automatically. */
  selectedKey?: VirtualItemKey;
  /** Mark multiple options selected. selectedKey still controls the initial tab stop. */
  isItemSelected?: (item: T, index: number) => boolean;
  /** Return true to consume a key before list navigation and typeahead. */
  onItemKeyDown?: (event: UIKeyEvent, item: T, index: number) => boolean;
  isItemDisabled?: (item: T, index: number) => boolean;
  onItemPress?: (item: T, index: number) => void;
  handle?: VirtualListHandle;
}
const zeroPadding = {
  padding: 0,
  paddingX: 0,
  paddingY: 0,
  paddingTop: 0,
  paddingBottom: 0,
  paddingLeft: 0,
  paddingRight: 0,
  gap: 0,
  rowGap: 0,
  columnGap: 0,
} as const;

/** Render a bounded window with logical keyboard/gamepad navigation and stable-key focus. */
export function VirtualList<T>({
  items,
  getItemKey,
  getItemLabel,
  getItemTransition,
  renderItem,
  itemHeight,
  gap = 0,
  contentPadding = 0,
  overscan = 2,
  retainWindow = false,
  keyLookup = 'validated',
  rowStyle,
  rowHoverStyle,
  rowPressStyle,
  selectedKey,
  isItemSelected,
  onItemKeyDown,
  isItemDisabled,
  onItemPress,
  handle: suppliedHandle,
  style,
  ...props
}: VirtualListProps<T>) {
  const root = useUIRoot();
  const [ownedHandle] = useState(createVirtualListHandle);
  const handle = suppliedHandle ?? ownedHandle;
  const store = controllers.get(handle);
  if (!store) throw new Error('Use createVirtualListHandle() to create collection handles');
  const prefix = useId();
  const id = (key: string) => `${prefix}-${key}`;
  const prior = useRef<ItemIndex<T, string> | undefined>(undefined);
  const metadata = useMemo(
    () =>
      new ItemIndex(
        items,
        (item, index) => {
          const key = getItemKey(item, index);
          if (
            (typeof key !== 'string' && typeof key !== 'number') ||
            (typeof key === 'number' && !Number.isFinite(key))
          )
            throw new Error('Item keys must be strings or finite numbers');
          return keyString(key);
        },
        isItemDisabled,
        !!props.disabled,
        prior.current,
        keyLookup !== 'lazy',
      ),
    [items, getItemKey, isItemDisabled, props.disabled, keyLookup],
  );
  useLayoutEffect(() => {
    prior.current = metadata;
  }, [metadata]);
  const interaction = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const selection = selectedKey === undefined ? undefined : keyString(selectedKey);
  const data = { metadata, items, itemHeight, gap, padding: contentPadding, getItemLabel, selection };
  const committed = useRef(data);
  const activeIndex = interaction.active === undefined ? undefined : metadata.indexOf(interaction.active);
  const initialIndex = selection === undefined ? undefined : metadata.indexOf(selection);
  const tabIndex =
    activeIndex !== undefined && metadata.isEnabled(activeIndex)
      ? activeIndex
      : initialIndex !== undefined && metadata.isEnabled(initialIndex)
        ? initialIndex
        : metadata.enabled[0];
  const active = tabIndex === undefined ? undefined : metadata.track(tabIndex);
  const getRange = useMemo(() => {
    let previousViewport = -1;
    let previous: (ReturnType<typeof fixedRange> & { hasViewport: boolean }) | undefined;
    return () => {
      const snapshot = handle.scroll.getSnapshot();
      const raster = getScrollRenderRange(handle.scroll);
      const viewport = raster ? raster.end - raster.start : snapshot.viewportHeight;
      const options = {
        count: items.length,
        itemHeight,
        gap,
        padding: contentPadding,
        viewport,
        offset: raster ? raster.start : snapshot.offset,
        overscan,
      };
      const hasViewport = snapshot.viewportHeight > 0;
      if (retainWindow && previous && viewport === previousViewport && hasViewport === previous.hasViewport) {
        const visible = fixedRange({ ...options, overscan: 0 });
        if (previous.start <= visible.start && previous.end >= visible.end) return previous;
      }
      const next = { ...fixedRange(options), hasViewport };
      previousViewport = viewport;
      if (
        previous &&
        previous.start === next.start &&
        previous.end === next.end &&
        previous.totalHeight === next.totalHeight &&
        previous.hasViewport === hasViewport
      )
        return previous;
      return (previous = next);
    };
  }, [handle, items.length, itemHeight, gap, contentPadding, overscan, retainWindow]);
  const range = useSyncExternalStore(handle.scroll.subscribe, getRange);

  useLayoutEffect(() => {
    const previous = committed.current;
    committed.current = data;
    const state = handle.scroll.getSnapshot();
    if (store.pending) {
      const index = metadata.indexOf(store.pending.key);
      if (index === undefined || !metadata.isEnabled(index)) complete(store, false);
    }
    const anchor = scrollAnchorOffset(handle.scroll);
    // Preserve a surviving viewport anchor across item and row-geometry changes.
    if (
      state.connected &&
      !store.pending &&
      anchor !== undefined &&
      previous.metadata.length &&
      (previous.metadata !== metadata ||
        previous.itemHeight !== itemHeight ||
        previous.gap !== gap ||
        previous.padding !== contentPadding)
    ) {
      const oldIndex = Math.max(
        0,
        Math.min(
          previous.metadata.length - 1,
          Math.floor((anchor - previous.padding) / (previous.itemHeight + previous.gap)),
        ),
      );
      for (const oldAnchor of [oldIndex, oldIndex + 1, oldIndex - 1]) {
        if (oldAnchor < 0 || oldAnchor >= previous.metadata.length) continue;
        const newAnchor = metadata.indexOf(previous.metadata.key(oldAnchor), oldAnchor);
        if (newAnchor === undefined) continue;
        if (
          oldAnchor === newAnchor &&
          previous.itemHeight === itemHeight &&
          previous.gap === gap &&
          previous.padding === contentPadding
        )
          break;
        const within = anchor - previous.padding - oldAnchor * (previous.itemHeight + previous.gap);
        restoreScrollAnchor(
          handle.scroll,
          contentPadding + newAnchor * (itemHeight + gap) + Math.min(within, itemHeight + gap),
        );
        break;
      }
    }
    // An empty viewport unmounts even the pinned row without firing blur.
    if (!range.hasViewport && store.snapshot.focused !== undefined)
      publish(store, { ...store.snapshot, focused: undefined });
    let next = store.snapshot.active;
    const oldIndex = next === undefined ? undefined : previous.metadata.indexOf(next);
    const newIndex = next === undefined ? undefined : metadata.indexOf(next);
    const unavailable = next !== undefined && (newIndex === undefined || !metadata.isEnabled(newIndex));
    if (next === undefined || unavailable) {
      const selected = selection === undefined ? undefined : metadata.indexOf(selection);
      const replacement =
        !unavailable && selected !== undefined && metadata.isEnabled(selected)
          ? selected
          : metadata.enabledFrom(oldIndex ?? 0);
      next = replacement === undefined ? undefined : metadata.track(replacement);
      // A destroyed row cannot deliver blur. The replacement receives focus
      // only when its host focus event arrives, never when it becomes active.
      const wasFocused = store.snapshot.focused !== undefined;
      publish(store, { ...store.snapshot, active: next, focused: undefined });
      if (unavailable && wasFocused && next !== undefined && !store.pending) {
        store.pending = { key: next, resolve: () => {} };
        publish(store, { ...store.snapshot, pending: next });
      }
    }
    if (store.pending) {
      const index = metadata.indexOf(store.pending.key);
      if (index === undefined || !metadata.isEnabled(index)) complete(store, false);
      else store.current?.scrollToIndex(index);
    }
    const pointerIndex = store.snapshot.pointer === undefined ? undefined : metadata.indexOf(store.snapshot.pointer);
    if (store.snapshot.pointer && (pointerIndex === undefined || !metadata.isEnabled(pointerIndex)))
      publish(store, { ...store.snapshot, pointer: undefined });
  });

  useLayoutEffect(() => {
    if (store.current) throw new Error('A collection handle can attach to only one VirtualList at a time');
    const current: Controller = {
      scrollToIndex(index, align) {
        const state = handle.scroll.getSnapshot(),
          data = committed.current;
        if (
          !state.connected ||
          state.viewportHeight <= 0 ||
          !Number.isSafeInteger(index) ||
          index < 0 ||
          index >= data.items.length
        )
          return false;
        handle.scroll.scrollTo(
          offsetForIndex({
            count: data.items.length,
            itemHeight: data.itemHeight,
            gap: data.gap,
            padding: data.padding,
            viewport: state.viewportHeight,
            offset: scrollTarget(handle.scroll),
            index,
            align,
          }),
        );
        return true;
      },
      focusIndex(index) {
        const data = committed.current;
        if (!data.metadata.isEnabled(index) || !current.scrollToIndex(index)) return Promise.resolve(false);
        complete(store, false);
        const key = data.metadata.track(index);
        const promise = new Promise<boolean>((resolve) => {
          store.pending = { key, resolve };
        });
        publish(store, { ...store.snapshot, pending: key });
        return promise;
      },
      focusKey(key) {
        const index = committed.current.metadata.indexOf(keyString(key));
        return index === undefined ? Promise.resolve(false) : current.focusIndex(index);
      },
    };
    store.current = current;
    const stop = observeScrollFrames(handle.scroll, () => {
      if (!store.pending) return;
      const index = committed.current.metadata.indexOf(store.pending.key);
      const target = `${prefix}-${store.pending.key}`;
      const available = index !== undefined && committed.current.metadata.isEnabled(index);
      const focused = available && root.focus(target);
      // This promise settles now, so the root must not retry a failed row request later.
      if (available && !focused) root.cancelFocus?.(target);
      complete(store, focused);
    });
    return () => {
      stop();
      complete(store, false);
      if (store.current === current) store.current = undefined;
      publish(store, {});
    };
  }, [store, handle, root, prefix]);

  const move = (from: number, delta: number) => {
    const position = metadata.positions[from];
    if (position === undefined || position < 0) return false;
    const target = metadata.enabled[Math.max(0, Math.min(metadata.enabled.length - 1, position + delta))];
    if (target === undefined || target === from) return false;
    handle.focusIndex(target).catch(reportFocus);
    return true;
  };
  const typing = useRef({ text: '', at: 0 });
  const keyboard = (event: UIKeyEvent, index: number) => {
    if (onItemKeyDown?.(event, itemAt(items, index), index)) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    const page = Math.max(1, Math.floor(handle.scroll.getSnapshot().viewportHeight / (itemHeight + gap)));
    const delta =
      event.key === 'ArrowDown'
        ? 1
        : event.key === 'ArrowUp'
          ? -1
          : event.key === 'PageDown'
            ? page
            : event.key === 'PageUp'
              ? -page
              : undefined;
    if (delta !== undefined || event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      event.stopPropagation();
      if (delta !== undefined) move(index, delta);
      else {
        const target = event.key === 'Home' ? metadata.enabled[0] : metadata.enabled.at(-1);
        if (target !== undefined) handle.focusIndex(target).catch(reportFocus);
      }
    } else if (event.key.length === 1 && event.key !== ' ' && !event.ctrlKey && !event.metaKey && !event.altKey) {
      const now = performance.now(),
        character = event.key.normalize('NFKC').toLocaleLowerCase();
      typing.current.text = now - typing.current.at < 600 ? (typing.current.text + character).slice(-64) : character;
      typing.current.at = now;
      const query = [...typing.current.text].every((letter) => letter === character) ? character : typing.current.text;
      const position = metadata.positions[index] ?? -1;
      for (let step = 1; step <= metadata.enabled.length; step++) {
        const next = metadata.enabled[(position + step) % metadata.enabled.length];
        if (next === undefined) continue;
        if (getItemLabel(itemAt(items, next), next).normalize('NFKC').toLocaleLowerCase().startsWith(query)) {
          event.preventDefault();
          event.stopPropagation();
          handle.focusIndex(next).catch(reportFocus);
          break;
        }
      }
    }
  };
  const indices = new Set<number>();
  for (let index = range.start; index < range.end; index++) indices.add(index);
  for (const key of range.hasViewport ? [active, interaction.pointer, interaction.pending] : []) {
    const index = key === undefined ? undefined : metadata.indexOf(key);
    if (index !== undefined) indices.add(index);
  }
  const mountedKeys = new Set<string>();
  const rows = [...indices]
    .sort((a, b) => a - b)
    .map((index) => {
      const item = itemAt(items, index),
        key = metadata.key(index),
        label = getItemLabel(item, index);
      if (mountedKeys.has(key)) throw new Error(`Duplicate virtual item key: ${key}`);
      mountedKeys.add(key);
      if (typeof label !== 'string' || !label.trim())
        throw new Error('Virtual items require nonempty accessible labels');
      const state: VirtualItemState = {
        active: key === active,
        focused: key === active && key === interaction.focused,
        selected: isItemSelected ? isItemSelected(item, index) : key === selection,
        disabled: !metadata.isEnabled(index),
      };
      const transition = getItemTransition?.(item, index);
      return (
        <View
          key={key}
          enter={transition?.enter}
          exit={
            transition?.exit &&
            rowExit(transition.exit, () => committed.current.metadata.indexOf(key, index) !== undefined)
          }
          move={transition?.move}
          id={id(key)}
          focusable
          role="option"
          label={label}
          selected={state.selected}
          disabled={state.disabled}
          tabIndex={state.active ? 0 : -1}
          positionInSet={index + 1}
          setSize={items.length}
          hoverStyle={rowHoverStyle}
          pressStyle={rowPressStyle}
          onFocus={() => {
            metadata.track(index);
            publish(store, { ...store.snapshot, active: key, focused: key });
          }}
          onBlur={() => {
            if (store.snapshot.focused === key) publish(store, { ...store.snapshot, focused: undefined });
          }}
          onNavigate={(direction) =>
            direction === 'up' ? move(index, -1) : direction === 'down' ? move(index, 1) : false
          }
          onKeyDown={(event) => keyboard(event, index)}
          onPointerDown={nativeScrollCallback(() => {
            metadata.track(index);
            publish(store, { ...store.snapshot, pointer: key });
            root.focus(id(key));
          })}
          onPointerUp={nativeScrollCallback(() => publish(store, { ...store.snapshot, pointer: undefined }))}
          onPointerCancel={nativeScrollCallback(() => publish(store, { ...store.snapshot, pointer: undefined }))}
          onPress={() => {
            root.focus(id(key));
            onItemPress?.(item, index);
          }}
          style={{
            ...(typeof rowStyle === 'function' ? rowStyle(item, index, state) : rowStyle),
            position: 'absolute',
            left: contentPadding,
            right: contentPadding,
            top: contentPadding + index * (itemHeight + gap),
            height: itemHeight,
            minHeight: itemHeight,
            maxHeight: itemHeight,
            width: undefined,
            minWidth: 0,
            maxWidth: undefined,
            margin: 0,
            marginX: 0,
            marginY: 0,
            marginTop: 0,
            marginBottom: 0,
            marginLeft: 0,
            marginRight: 0,
            flexShrink: 0,
          }}
        >
          {renderItem(item, index, state)}
        </View>
      );
    });
  return (
    <View
      {...props}
      role="listbox"
      multiSelectable={Boolean(isItemSelected)}
      orientation="vertical"
      scrollHandle={handle.scroll}
      style={{ ...style, ...zeroPadding, flexDirection: 'column', overflow: 'scroll' }}
    >
      <View style={rowSpacer(range.totalHeight)}>{rows}</View>
    </View>
  );
}
