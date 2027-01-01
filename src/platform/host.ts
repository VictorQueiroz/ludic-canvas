import type { PlatformMotion } from '../runtime/types.ts';
import type { Scheduler, Rgba } from './contracts.ts';
import type { NativeTextStyle } from '../text-input.tsx';
import type { HostEvent, HostPointerEvent, HostWheelEvent, PointerSurface } from './pointer.ts';

export interface SemanticNode {
  key: number;
  parent?: number;
  id?: string;
  role: string;
  href?: string;
  level?: number;
  positionInSet?: number;
  setSize?: number;
  label: string;
  x: number;
  y: number;
  width: number;
  height: number;
  clip?: { x: number; y: number; w: number; h: number };
  opacity: number;
  disabled: boolean;
  hidden: boolean;
  tabIndex: number;
  checked?: boolean;
  selected?: boolean;
  expanded?: boolean;
  valueMin?: number;
  valueMax?: number;
  valueNow?: number;
  valueText?: string;
  modal?: boolean;
  editor?: {
    value: string;
    multiline: boolean;
    placeholder?: string;
    readOnly?: boolean;
    maxLength?: number;
    type?: string;
    inputMode?: string;
    autoComplete?: string;
    spellCheck?: boolean;
    dir?: string;
    error?: string;
    textStyle?: NativeTextStyle;
    foreground?: Rgba;
  };
}

export interface HostKeyEvent extends HostEvent {
  key: string;
  code: string;
  repeat: boolean;
  shiftKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  metaKey: boolean;
  isComposing?: boolean;
}

export type PlatformEvent =
  | ({ type: 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel' } & HostPointerEvent)
  | ({ type: 'wheel' } & HostWheelEvent)
  | ({ type: 'keydown' } & HostKeyEvent)
  | { type: 'composition'; text: string; start: number; length: number }
  | { type: 'leave' | 'blur' }
  | { type: 'activate' | 'focus'; key?: number }
  /** Native caret or selection command handled by the editor, not a routed keydown. */
  | { type: 'editorNavigation'; key: number }
  | { type: 'edit'; key: number; value: string; composing: boolean }
  | { type: 'compositionend'; key: number; value: string };

type Defaulted =
  | keyof HostEvent
  | 'shiftKey'
  | 'ctrlKey'
  | 'altKey'
  | 'metaKey'
  | 'deltaX'
  | 'deltaY'
  | 'deltaZ'
  | 'deltaMode'
  | 'repeat'
  | 'pointerId'
  | 'pointerType'
  | 'button'
  | 'buttons';
type Sent<Event> = Event extends unknown
  ? Omit<Event, Defaulted> & Partial<Pick<Event, Extract<keyof Event, Defaulted>>>
  : never;
/** The fields a host sends. The rest take the defaults below. */
export type RawPlatformEvent = Sent<PlatformEvent>;

const eventTypes: ReadonlySet<unknown> = new Set<PlatformEvent['type']>([
  'pointerdown',
  'pointermove',
  'pointerup',
  'pointercancel',
  'wheel',
  'keydown',
  'composition',
  'leave',
  'blur',
  'activate',
  'focus',
  'editorNavigation',
  'edit',
  'compositionend',
]);
// `type` selects the event. Its other fields are the test's own, as they would be a host's.
function isSent(event: object): event is RawPlatformEvent {
  return 'type' in event && eventTypes.has(event.type);
}
function isComplete(event: RawPlatformEvent): event is PlatformEvent & HostEvent {
  return (
    'preventDefault' in event &&
    'stopPropagation' in event &&
    typeof event.preventDefault === 'function' &&
    typeof event.stopPropagation === 'function'
  );
}

/**
 * A platform event as the input router receives it: the fields a host leaves out take their
 * defaults, and `preventDefault()` sets `defaultPrevented`, which the router reads before it
 * traverses focus or activates a control. The native host and the headless host both build their
 * events here.
 */
export function hostEvent(raw: RawPlatformEvent): PlatformEvent & HostEvent {
  const event = {
    defaultPrevented: false,
    shiftKey: false,
    ctrlKey: false,
    altKey: false,
    metaKey: false,
    deltaX: 0,
    deltaY: 0,
    deltaZ: 0,
    deltaMode: 0,
    repeat: false,
    pointerId: 1,
    pointerType: 'mouse',
    button: 0,
    buttons: 0,
    ...raw,
    preventDefault() {
      this.defaultPrevented = true;
    },
    stopPropagation() {},
  };
  return event;
}

/** Native services are root-local. Implementations must keep editor instances stable by key. */
export interface PlatformHost extends PointerSurface {
  /** Last displayed scalar samples, including derived handles. Read only when retiring a bound branch. */
  presentedValues?(): ReadonlyMap<number, number>;
  readonly scheduler: Scheduler;
  size(): { width: number; height: number; scale: number };
  /** Deliver the current settings and later changes for this surface. Return a teardown function. */
  subscribeMotion?(listener: (motion: PlatformMotion) => void): () => void;
  subscribe(handler: (event: PlatformEvent) => void): () => void;
  syncSemantics(nodes: readonly SemanticNode[]): void;
  focus(key: number | undefined): boolean;
  selectEditor(key: number): boolean;
  announce(text: string): void;
  /**
   * The caret of the focused node (`textCaret`), in surface units, or nothing while it has none. A
   * native host puts an input method's candidate window beside it.
   */
  syncTextCaret?(caret: TextCaretRect | undefined): void;
  destroy(): void;
}

export interface TextCaretRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Where the headless host reads the time; performance.now() unless a test supplies its own. */
export interface HeadlessClock {
  now(): number;
}

export interface HeadlessHostOptions {
  /** A test's clock, such as a ManualClock, so frames run at chosen times. */
  clock?: HeadlessClock;
}

/**
 * Test host with real event routing and inspectable semantic output; it does not render pixels.
 * Frames run only when the test calls tick(), at the time it passes or the clock's time.
 */
export function createHeadlessHost(
  initialSize: { width: number; height: number; scale?: number },
  options: HeadlessHostOptions = {},
) {
  const clock: HeadlessClock = options.clock ?? { now: () => performance.now() };
  let size = { ...initialSize, scale: initialSize.scale ?? 1 };
  let handler: ((event: PlatformEvent) => void) | undefined;
  let captured: number | undefined;
  let nextFrame = 0;
  const frames = new Map<number, (now: number) => void>();
  const host: PlatformHost & {
    semantics: readonly SemanticNode[];
    focused?: number;
    destroyed: boolean;
    announcements: string[];
    textCaret?: TextCaretRect;
    /** Delivers an event, given in full or as the fields a host sends; true when the app prevented its default. */
    dispatch(event: PlatformEvent | Record<string, unknown>): boolean;
    activate(id: string): void;
    resize(width: number, height: number, scale?: number): void;
    /** Runs the frames requested so far at `now`, the clock's time by default. */
    tick(now?: number): void;
  } = {
    semantics: [],
    destroyed: false,
    announcements: [],
    scheduler: {
      now: () => clock.now(),
      microtask: (callback) => queueMicrotask(callback),
      requestFrame(callback) {
        const id = ++nextFrame;
        frames.set(id, callback);
        return id;
      },
      cancelFrame: (id) => {
        frames.delete(id);
      },
    },
    size: () => size,
    resize(width, height, scale = size.scale) {
      size = { width, height, scale };
    },
    tick(now = clock.now()) {
      const pending = [...frames.values()];
      frames.clear();
      for (const callback of pending) callback(now);
    },
    subscribe(callback) {
      if (handler || host.destroyed) throw new Error('Host is already owned or destroyed');
      handler = callback;
      return () => {
        handler = undefined;
      };
    },
    dispatch(raw) {
      // Preserve the caller's event object and cancellation hooks for full events.
      if (!isSent(raw)) return false;
      const event = isComplete(raw) ? raw : hostEvent(raw);
      handler?.(event);
      return event.defaultPrevented;
    },
    syncSemantics(nodes) {
      host.semantics = nodes;
    },
    syncTextCaret(caret) {
      if (caret) host.textCaret = caret;
      else delete host.textCaret;
    },
    focus(key) {
      host.focused = key;
      handler?.({ type: 'focus', key });
      return true;
    },
    focusSurface() {
      host.focus(undefined);
    },
    selectEditor(key) {
      return host.focus(key);
    },
    setCursor() {},
    capturePointer(id) {
      captured = id;
    },
    hasPointerCapture: (id) => captured === id,
    releasePointer(id) {
      if (captured === id) captured = undefined;
    },
    announce(text) {
      host.announcements.push(text);
    },
    activate(id) {
      const key = host.semantics.find((node) => node.id === id)?.key;
      if (key !== undefined) handler?.({ type: 'activate', key });
    },
    destroy() {
      handler = undefined;
      frames.clear();
      host.semantics = [];
      host.focused = undefined;
      host.destroyed = true;
      captured = undefined;
    },
  };
  return host;
}
