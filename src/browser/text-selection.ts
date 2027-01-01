import { present } from '../present.ts';
import { hitLine } from './text-hit.ts';
import type { LightingPointers } from '../runtime/lighting-pointers.ts';
import type { TextSelectionOptions } from '../root.ts';
import type { TextSelectionLayout } from '../gfx/font.ts';
import { HostNode } from '../runtime/nodes.ts';
import type { Placement } from '../runtime/input.ts';
import { horizontal, viewportOf } from '../runtime/scroll-axis.ts';
import type { NativeScrollManager } from './native-scroll.ts';
import type { Painter } from '../runtime/paint.ts';
import { inside } from '../platform/pointer.ts';
import { interruptScrollPath, isNativeScrollCallback, setScrollPosition } from '../scroll.ts';

interface Run {
  node: HostNode;
  layout: TextSelectionLayout;
  scale: number;
}
interface Position {
  node: HostNode;
  offset: number;
  hit?: number;
}
const gripSize = 22;
const touchSlop = 10;
const settleMs = 300;
type Unit = 'character' | 'word' | 'paragraph';

/** Browser clipboard/gesture bridge. Geometry and highlight painting remain in the renderer. */
export class TextSelectionManager {
  readonly canvas: HTMLCanvasElement;
  readonly container: HTMLElement;
  readonly painter: Painter;
  readonly trackTooltip: (x: number, y: number, press: boolean) => void;
  readonly accepts: (node: HostNode, x: number, y: number) => boolean;
  readonly activity: () => void;
  readonly #events = new AbortController();
  readonly #proxy: HTMLSpanElement;
  #runs: Run[] = [];
  #hits = new Map<HostNode, Run>();
  #anchor?: Position;
  #focus?: Position;
  #drag?: { id: number; x: number; y: number; seed: readonly [Position, Position]; unit: Unit };
  #made?: { seed: readonly [Position, Position]; unit: Unit };
  #click = { time: 0, x: 0, y: 0, count: 0 };
  #marked = new Set<HostNode>();
  #text = '';
  readonly #graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  // Chromium and desktop Safari select the following word from the trailing caret of a space.
  readonly #nextWord =
    /(Chrome|Chromium|Edg)\//.test(navigator.userAgent) ||
    (/Macintosh.*AppleWebKit.*Version\/.*Safari\//.test(navigator.userAgent) && !/Mobile\//.test(navigator.userAgent));
  #lastFrame = 0;
  #enabled = true;
  readonly #allowed: boolean;
  readonly #style: TextSelectionOptions;
  #modal?: HostNode;
  #longPress?: ReturnType<typeof setTimeout>;
  #touch?: {
    id: number;
    x: number;
    y: number;
    node?: HostNode;
    text?: string;
    menuOpen?: boolean;
    onSelection?: () => void;
  };
  #handles: { handle: HTMLButtonElement; x: number; y: number; left: number; top: number }[] = [];
  readonly #native?: NativeScrollManager;
  readonly #handleDrags = new Map<number, { handle: HTMLButtonElement; dx: number; dy: number }>();
  readonly #lighting: LightingPointers;
  #menu?: HTMLDivElement;
  #context?: { x: number; y: number; node: HostNode; text: string };
  #settle?: ReturnType<typeof setTimeout>;
  #followSelection = false;

  readonly #placement: (node: HostNode) => Placement;
  constructor(
    canvas: HTMLCanvasElement,
    container: HTMLElement,
    painter: Painter,
    trackTooltip: (x: number, y: number, press: boolean) => void,
    accepts: (node: HostNode, x: number, y: number) => boolean,
    activity: () => void,
    lighting: LightingPointers,
    config?: boolean | TextSelectionOptions,
    native?: NativeScrollManager,
    placement: (node: HostNode) => Placement = (node) => node,
  ) {
    this.#placement = placement;
    this.#allowed = this.#enabled = config !== false;
    this.#style = typeof config === 'object' ? { ...config } : {};
    this.canvas = canvas;
    this.container = container;
    this.painter = painter;
    this.trackTooltip = trackTooltip;
    this.accepts = accepts;
    this.activity = activity;
    this.#lighting = lighting;
    this.#native = native;
    // Keep the browser callout off the drawing surface, not the clipboard
    // proxy or native editors. Restore the host's inline rules on teardown.
    if (this.#allowed)
      for (const key of ['user-select', '-webkit-user-select', '-webkit-touch-callout']) {
        const value = canvas.style.getPropertyValue(key);
        const priority = canvas.style.getPropertyPriority(key);
        if (value === 'none') continue;
        canvas.style.setProperty(key, 'none');
        this.#events.signal.addEventListener(
          'abort',
          () => {
            if (canvas.style.getPropertyValue(key) === 'none') canvas.style.setProperty(key, value, priority);
          },
          { once: true },
        );
      }
    this.#proxy = document.createElement('span');
    this.#proxy.dataset.ludicTextSelection = '';
    this.#proxy.setAttribute('aria-hidden', 'true');
    this.#proxy.style.cssText =
      'position:absolute;left:0;top:0;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:pre;pointer-events:none;user-select:text';
    container.append(this.#proxy);
    const options = { signal: this.#events.signal };
    for (const surface of [canvas, container])
      surface.addEventListener(
        'contextmenu',
        (event) => {
          if (!this.#enabled || this.#editing(event.target) || event.target instanceof HTMLAnchorElement) return;
          event.preventDefault();
          // Touch owns the long-press menu. Some engines also send a mouse
          // context event before releasing the original touch.
          if (this.#touch || this.#drag || ('pointerType' in event && event.pointerType === 'touch')) return;
          const rect = canvas.getBoundingClientRect();
          const x = event.clientX - rect.left,
            y = event.clientY - rect.top;
          const point = this.#text ? undefined : this.#at(x, y);
          if (!this.#text && !point) return this.#hideMenu();
          // Keep keyboard dismissal scoped to this root even if the browser
          // leaves secondary-click focus on the page or a control mirror.
          canvas.focus({ preventScroll: true });
          this.#showMenu(x, y);
          if (point)
            this.#context = {
              x,
              y,
              node: point.node,
              text: present(this.#hits.get(point.node), 'hit text run').layout.text,
            };
        },
        options,
      );
    document.addEventListener(
      'copy',
      (event) => {
        if (!this.#enabled || this.#editing(event.target) || !this.controls.text()) return;
        event.clipboardData?.setData('text/plain', this.#text);
        event.preventDefault();
      },
      options,
    );
    document.addEventListener(
      'selectionchange',
      () => {
        if (this.#text && !this.#ownsSelection()) this.clear(false);
        else if (!this.#text && this.#proxy.firstChild && !document.getSelection()?.containsNode(this.#proxy, true))
          this.#proxy.textContent = '';
      },
      options,
    );
    document.addEventListener(
      'pointerdown',
      (event) => {
        if (this.#editing(event.target) || (event.target !== canvas && !container.contains(event.target as Node)))
          this.clear();
        else if (!this.#menu?.contains(event.target as Node) && (this.#context || this.#touch?.id !== event.pointerId))
          this.#hideMenu();
      },
      options,
    );
    const dismiss = () => {
      this.cancel();
      this.#hideMenu();
    };
    document.addEventListener(
      'focusin',
      (event) => {
        if (this.#editing(event.target) || (event.target !== canvas && !container.contains(event.target as Node)))
          dismiss();
        else if (event.target !== canvas && !this.#menu?.contains(event.target as Node)) this.#hideMenu();
      },
      options,
    );
    window.addEventListener('blur', dismiss, options);
    document.addEventListener(
      'visibilitychange',
      () => {
        if (document.hidden) dismiss();
      },
      options,
    );
  }

  #editing(target: EventTarget | null) {
    return target instanceof Element && Boolean(target.closest('input,textarea,[contenteditable="true"]'));
  }
  #ownsSelection() {
    const selection = document.getSelection();
    return Boolean(
      selection &&
      selection.rangeCount === 1 &&
      !selection.isCollapsed &&
      this.#proxy.contains(selection.anchorNode) &&
      this.#proxy.contains(selection.focusNode) &&
      selection.toString() === this.#text,
    );
  }
  #policy(node: HostNode) {
    for (let n: HostNode | undefined = node; n; n = n.parent) {
      if (n.props.pointerEvents === 'none' || n.props.disabled || n.props.editor) return 'none';
    }
    for (let n: HostNode | undefined = node; n; n = n.parent) {
      if (n.props.userSelect && n.props.userSelect !== 'auto') return n.props.userSelect;
      if (n.props.role === 'link' || n.props.onPress || n.props.focusable) return 'none';
      if (
        ['onPointerDown', 'onPointerMove', 'onPointerUp'].some((key) => {
          const handler = n.props[key as 'onPointerDown'];
          return handler && !isNativeScrollCallback(handler);
        })
      )
        return 'none';
    }
    return 'text';
  }
  setEnabled(enabled: boolean) {
    this.#enabled = enabled && this.#allowed;
    if (!enabled) this.clear();
  }
  sync(enabled: boolean, modal: HostNode | undefined) {
    if (!this.#allowed) return;
    this.setEnabled(enabled);
    if (modal !== this.#modal) this.clear();
    this.#modal = modal;
    const visible = new Set(this.painter.visible);
    const runs: Run[] = [];
    const visit = (node: HostNode) => {
      if (!visible.has(node) || node.unmounted) return;
      if (node.type === 'text' && inside(node, modal) && this.#policy(node) !== 'none') {
        const layout = node.shape(node.box.w).selection;
        if (layout.text) runs.push({ node, layout, scale: this.#placement(node).abs.w / node.box.w || 1 });
      }
      for (const child of node.children) if (child instanceof HostNode) visit(child);
    };
    const root = this.painter.visible[0];
    if (root) visit(root);
    const touch = this.#touch;
    if (touch?.node && !runs.some((run) => run.node === touch.node && run.layout.text === touch.text)) this.cancel();
    // Only the selected interval must stay identical. Unrelated log or counter
    // updates must not cancel a drag or discard a copied paragraph.
    const anchored = this.#anchor?.node,
      focused = this.#focus?.node;
    if (anchored && focused) {
      const a = this.#runs.findIndex((run) => run.node === anchored);
      const b = this.#runs.findIndex((run) => run.node === focused);
      const first = Math.min(a, b);
      const start = runs.findIndex((run) => run.node === this.#runs[first]?.node);
      if (first < 0 || start < 0) this.clear();
      else
        for (let i = first; i <= Math.max(a, b); i++) {
          const old = this.#runs[i];
          const next = runs[start + i - first];
          if (!old || next?.node !== old.node || next.layout.text !== old.layout.text) {
            this.clear();
            break;
          }
        }
    }
    this.#runs = runs;
    this.#hits.clear();
    for (const run of runs) this.#hits.set(run.node, run);
    if (this.#context) {
      const { x, y, node, text } = this.#context;
      if (this.#text || this.#hits.get(node)?.layout.text !== text || this.#at(x, y)?.node !== node) this.#hideMenu();
    }
    const now = performance.now();
    const drag = this.#drag;
    if (drag) {
      const elapsed = Math.min(50, now - (this.#lastFrame || now));
      const origin = this.#runs.find((run) => run.node === drag.seed[0].node)?.node;
      for (let node = origin?.parent; node; node = node.parent) {
        if (node.props.style?.overflow !== 'scroll') continue;
        const box = this.#placement(node).abs,
          across = horizontal(node),
          length = viewportOf(node, box),
          edge = Math.min(24, length / 4),
          at = across ? drag.x - box.x : drag.y - box.y;
        const delta = at < edge ? at - edge : Math.max(0, at - length + edge);
        const before = node.scrollY;
        if (delta) setScrollPosition(node, before + (Math.max(-24, Math.min(24, delta * 0.2)) * elapsed) / 16);
        if (node.scrollY !== before) break;
      }
      this.#extend(drag.x, drag.y);
    }
    this.#lastFrame = now;
    this.#paint();
    this.#placeHandles();
  }
  #at(x: number, y: number, nearest = false): Position | undefined {
    let winner: { run: Run; line: TextSelectionLayout['lines'][number] } | undefined,
      distance = Infinity;
    // Resolve overlaps front to back, independently of logical copy order.
    const visible = this.painter.visible;
    for (let i = visible.length - 1; i >= 0; i--) {
      if (distance === 0) break;
      const candidate = visible[i];
      const run = candidate && this.#hits.get(candidate);
      if (!run || run.node.unmounted) continue;
      const { node, layout, scale } = run;
      const { abs, clip } = this.#placement(node);
      if (!nearest && clip && (x < clip.x || x > clip.x + clip.w || y < clip.y || y > clip.y + clip.h)) continue;
      const overflow = node.props.style?.overflow;
      if (!nearest && (overflow === 'hidden' || overflow === 'scroll')) {
        if (x < abs.x || y < abs.y || x >= abs.x + abs.w || y >= abs.y + abs.h) continue;
      }
      for (const line of layout.lines) {
        const left = abs.x + line.x * scale,
          top = abs.y + line.y * scale;
        const right = left + line.width * scale,
          bottom = top + line.height * scale;
        if (!nearest && (x < left || x > right || y < top || y > bottom)) continue;
        // Foreground occlusion scans paint order. Only run it for a geometric hit.
        if (!nearest && !this.accepts(node, x, y)) break;
        const dy = Math.max(top - y, 0, y - bottom),
          dx = Math.max(left - x, 0, x - right);
        const score = dy * dy * 1000 + dx * dx;
        if (score >= distance) continue;
        winner = { run, line };
        distance = score;
      }
    }
    if (!winner) return;
    // A nearest-line search may improve once per line. Resolve the caret only once.
    const {
      run: { node, layout, scale },
      line,
    } = winner;
    return { node, ...hitLine(layout, line, x, this.#placement(node).abs.x, scale, this.#graphemes) };
  }
  #compare(a: Position, b: Position) {
    return a.node === b.node
      ? a.offset - b.offset
      : this.#runs.findIndex((run) => run.node === a.node) - this.#runs.findIndex((run) => run.node === b.node);
  }
  #bounds(position: Position, unit: Unit, touch = false): readonly [Position, Position] {
    const run = present(
      this.#runs.find((run) => run.node === position.node),
      'selected text run',
    );
    const text = run.layout.text;
    let start = position.offset,
      end = start;
    if (this.#policy(position.node) === 'all') {
      let scope = position.node;
      for (let n: HostNode | undefined = position.node; n; n = n.parent) {
        if (n.props.userSelect === 'all') {
          scope = n;
          break;
        }
      }
      const members = this.#runs.filter((run) => !run.node.unmounted && inside(run.node, scope));
      const first = present(members[0], 'selectable text run'),
        last = present(members.at(-1), 'selectable text run');
      return [
        { node: first.node, offset: 0 },
        { node: last.node, offset: last.layout.text.length },
      ];
    } else if (unit === 'word') {
      start = position.hit ?? start;
      const parts = [...new Intl.Segmenter(undefined, { granularity: 'word' }).segment(text)];
      let part = parts.find((p) => start >= p.index && start < p.index + p.segment.length) ?? parts.at(-1);
      if (part && /^\s+$/.test(part.segment)) {
        const following = parts.slice(parts.indexOf(part) + 1).find((p) => p.isWordLike);
        if (touch || part.segment.includes('\n')) {
          const previous = parts
            .slice(0, parts.indexOf(part))
            .reverse()
            .find((p) => p.isWordLike);
          part =
            previous && (!following || start - previous.index - previous.segment.length <= following.index - start)
              ? previous
              : (following ?? part);
        } else if (this.#nextWord && position.offset === part.index + part.segment.length) part = following ?? part;
      }
      if (part) {
        start = part.index;
        end = start + part.segment.length;
      }
    } else if (unit === 'paragraph') {
      start = text.lastIndexOf('\n', Math.max(-1, start - 1)) + 1;
      const next = text.indexOf('\n', position.offset);
      end = next < 0 ? text.length : next + 1;
    }
    return [
      { node: position.node, offset: start },
      { node: position.node, offset: end },
    ];
  }
  #extend(x: number, y: number) {
    const drag = this.#drag,
      point = this.#at(x, y, true);
    if (!drag || !point) return;
    const [start, end] = this.#bounds(point, drag.unit, this.#handles.length > 0);
    const reverse = this.#compare(point, drag.seed[0]) < 0;
    this.#anchor = reverse ? drag.seed[1] : drag.seed[0];
    this.#focus = reverse ? start : end;
    this.#paint();
  }
  pointerDown(event: PointerEvent, onSelection?: () => void): boolean {
    if (!this.#enabled || event.button !== 0 || !event.isPrimary) return false;
    const rect = this.canvas.getBoundingClientRect(),
      x = event.clientX - rect.left,
      y = event.clientY - rect.top;
    const point = this.#at(x, y);
    if (event.pointerType === 'touch') {
      this.cancel();
      if (!point) {
        if (this.#anchor) this.#touch = { id: event.pointerId, x, y };
        return false;
      }
      this.#touch = {
        id: event.pointerId,
        x,
        y,
        menuOpen: !!this.#menu,
        onSelection,
        node: point.node,
        text: present(this.#hits.get(point.node), 'hit text run').layout.text,
      };
      this.#longPress = setTimeout(() => {
        this.#longPress = undefined;
        if (
          point.node.unmounted ||
          !this.#touch ||
          !this.#enabled ||
          !this.#runs.some((run) => run.node === point.node)
        )
          return;
        // A label may have focused its accessibility mirror on pointer down.
        this.canvas.focus({ preventScroll: true });
        if (!this.#touch || point.node.unmounted) return;
        // A wheel step may have started since the initial touch.
        interruptScrollPath(point.node);
        const [start, end] = this.#bounds(point, 'word', true);
        this.#made = { seed: [start, end], unit: 'word' };
        this.#anchor = start;
        this.#focus = end;
        this.#paint();
        this.#showHandles();
        this.#showTouchMenu(x, y);
        onSelection?.();
        if (event.target === this.canvas && this.#touch) {
          // Transfer capture from the pressed control to selection without dropping the finger.
          this.canvas.setPointerCapture(event.pointerId);
          this.#touch = undefined;
          this.#drag = { id: event.pointerId, x, y, seed: [start, end], unit: 'word' };
        }
        this.activity();
      }, 500);
      return false;
    }
    if (!point) {
      this.clear();
      return false;
    }
    interruptScrollPath(point.node);
    // A direct selection press skips ordinary control routing. Touch and
    // native overlays already process their presses before taking capture.
    if (event.target === this.canvas) this.trackTooltip(x, y, true);
    if (!this.#enabled) return true;
    this.#hideHandles();
    this.#hideMenu();
    const time = performance.now();
    const count =
      time - this.#click.time < 500 && Math.hypot(x - this.#click.x, y - this.#click.y) < 5
        ? (this.#click.count % 3) + 1
        : 1;
    this.#click = { time, x, y, count };
    let unit: Unit = count === 2 ? 'word' : count === 3 ? 'paragraph' : 'character';
    let seed = this.#bounds(point, unit);
    if (event.shiftKey && this.#anchor) {
      seed = this.#made?.seed ?? [this.#anchor, this.#anchor];
      unit = this.#made?.unit ?? 'character';
    } else this.#made = { seed, unit };
    // We prevent the default press, including the browser's selection collapse.
    if (!this.#ownsSelection()) document.getSelection()?.removeAllRanges();
    this.#drag = { id: event.pointerId, x, y, seed, unit };
    this.#lighting.update(this.canvas, event, [x, y]);
    this.#anchor = seed[0];
    this.#focus = seed[1];
    if (event.shiftKey) this.#extend(x, y);
    this.canvas.focus({ preventScroll: true });
    this.canvas.setPointerCapture(event.pointerId);
    event.preventDefault();
    this.#paint();
    this.activity();
    return true;
  }
  pointerMove(event: PointerEvent): boolean {
    const rect = this.canvas.getBoundingClientRect(),
      x = event.clientX - rect.left,
      y = event.clientY - rect.top;
    if (this.#touch?.id === event.pointerId && Math.hypot(x - this.#touch.x, y - this.#touch.y) > touchSlop)
      this.cancel();
    if (this.#drag?.id === event.pointerId) {
      interruptScrollPath(this.#drag.seed[0].node);
      this.#lighting.update(this.canvas, event, [x, y]);
      this.#drag.x = x;
      this.#drag.y = y;
      // Selection owns the gesture, including the final move from pointerUp.
      // Track exits without dispatching control events or creating touch hover.
      if (event.target === this.canvas && event.pointerType !== 'touch') this.trackTooltip(x, y, false);
      if (this.#drag?.id !== event.pointerId) return true;
      this.#extend(x, y);
      event.preventDefault();
      this.activity();
      return true;
    }
    return false;
  }
  pointerUp(event: PointerEvent): boolean {
    const touch = this.#touch;
    if (touch?.id === event.pointerId) {
      const rect = this.canvas.getBoundingClientRect();
      // A completed long press on an overlay keeps its newly created range.
      const tap = !touch.node || this.#longPress !== undefined;
      if (
        tap &&
        this.#anchor &&
        Math.hypot(event.clientX - rect.left - touch.x, event.clientY - rect.top - touch.y) <= touchSlop
      ) {
        const point = this.#at(touch.x, touch.y);
        const hit = point && { node: point.node, offset: point.hit ?? point.offset };
        const anchor = this.#anchor,
          focus = this.#focus;
        if (
          this.#handles.length &&
          hit &&
          focus &&
          ((this.#compare(anchor, hit) <= 0 && this.#compare(hit, focus) < 0) ||
            (this.#compare(focus, hit) <= 0 && this.#compare(hit, anchor) < 0))
        ) {
          this.cancel();
          // Claim the gesture before the press router or the native
          // compatibility click can activate the selected label.
          touch.onSelection?.();
          this.canvas.focus({ preventScroll: true });
          if (touch.menuOpen) this.#hideMenu();
          else this.#showTouchMenu(touch.x, touch.y);
          this.activity();
          return true;
        } else this.clear();
        this.activity();
      } else this.cancel();
    }
    if (this.#drag?.id !== event.pointerId) return false;
    this.pointerMove(event);
    this.cancel();
    return true;
  }
  hover(x: number, y: number) {
    if (this.#enabled && this.#at(x, y)) this.canvas.style.cursor = 'text';
  }
  contains(x: number, y: number) {
    const bounds = this.canvas.getBoundingClientRect();
    return this.#enabled && x >= 0 && y >= 0 && x < bounds.width && y < bounds.height && Boolean(this.#at(x, y));
  }
  #selectAll() {
    if (!this.#enabled || this.#events.signal.aborted) return false;
    const first = this.#runs.find((r) => !r.node.unmounted),
      last = this.#runs.findLast((r) => !r.node.unmounted);
    if (!first || !last) return false;
    this.#made = undefined;
    this.#anchor = { node: first.node, offset: 0 };
    this.#focus = { node: last.node, offset: last.layout.text.length };
    this.cancel();
    this.#hideMenu();
    if (!this.#ownsSelection()) this.#text = '';
    return true;
  }
  readonly controls = {
    text: () => {
      // A commit can retire runs before the next surface sync.
      for (const node of this.#marked)
        if (node.unmounted) {
          this.clear();
          return '';
        }
      return this.#ownsSelection() ? this.#text : '';
    },
    selectAll: () => {
      if (!this.#selectAll()) return;
      this.#paint();
      this.#placeHandles();
      this.activity();
    },
    clear: () => {
      if (this.#events.signal.aborted) return;
      this.clear();
      this.activity();
    },
    copy: async () => {
      const text = this.controls.text();
      if (!text) return;
      try {
        if (navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(text);
          return;
        }
      } catch {
        // The browser may still permit a user-initiated document copy.
      }
      // Never copy a different root or editor after an asynchronous denial.
      if (this.controls.text() === text && !this.#editing(document.activeElement)) document.execCommand?.('copy');
    },
  };
  #menuKey(event: KeyboardEvent) {
    const menu = this.#menu;
    if (!menu) return false;
    if (event.key === 'Tab' || event.key === 'Escape') {
      // A canvas Escape with a range still clears the selection below.
      if (event.key === 'Escape' && event.target === this.canvas && this.#text) return false;
      this.#hideMenu();
      this.canvas.focus({ preventScroll: true });
      if (event.key === 'Tab') return false;
    } else if (['ArrowDown', 'ArrowRight', 'ArrowUp', 'ArrowLeft', 'Home', 'End'].includes(event.key)) {
      const actions = [...menu.querySelectorAll<HTMLButtonElement>('button:enabled')];
      const current = actions.findIndex((button) => button === document.activeElement);
      let next = current + 1;
      if (event.key === 'Home') next = 0;
      if (event.key === 'End') next = actions.length - 1;
      if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') next = current <= 0 ? actions.length - 1 : current - 1;
      if (next === actions.length) next = 0;
      actions[next]?.focus({ preventScroll: true });
    } else return false;
    event.preventDefault();
    event.stopPropagation();
    return true;
  }
  key(event: KeyboardEvent): boolean {
    if (!this.#enabled || this.#editing(event.target) || event.isComposing) return false;
    if (this.#menuKey(event)) return true;
    if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'a') {
      if (!this.#selectAll()) return false;
      if (event.target !== this.canvas) this.canvas.focus({ preventScroll: true });
    } else if (event.key === 'Escape' && this.#anchor && this.#focus && this.#compare(this.#anchor, this.#focus) !== 0)
      this.clear();
    else return false;
    event.preventDefault();
    event.stopPropagation();
    this.#paint();
    this.activity();
    return true;
  }
  #paint() {
    if (this.#anchor?.node.unmounted || this.#focus?.node.unmounted) return this.clear();
    for (const node of this.#marked) node.textSelection = undefined;
    this.#marked.clear();
    let text = '';
    if (this.#anchor && this.#focus && this.#compare(this.#anchor, this.#focus) !== 0) {
      const [start, end] =
        this.#compare(this.#anchor, this.#focus) < 0 ? [this.#anchor, this.#focus] : [this.#focus, this.#anchor];
      let included = false;
      for (const run of this.#runs) {
        if (run.node === start.node) included = true;
        if (!included || run.node.unmounted) continue;
        const from = run.node === start.node ? start.offset : 0,
          to = run.node === end.node ? end.offset : run.layout.text.length;
        run.node.textSelection = [from, to];
        this.#marked.add(run.node);
        text += (text ? '\n' : '') + run.layout.text.slice(from, to);
        if (run.node === end.node) break;
      }
    }
    if (text !== this.#text) {
      const owned = this.#ownsSelection();
      this.#text = text;
      this.#proxy.textContent = text;
      if (text) {
        const selection = document.getSelection();
        const range = document.createRange();
        range.selectNodeContents(this.#proxy);
        selection?.removeAllRanges();
        selection?.addRange(range);
      } else if (owned) document.getSelection()?.removeAllRanges();
    }
  }
  #cancelHandles() {
    for (const [id, { handle }] of this.#handleDrags) {
      this.#lighting.cancelActive(handle, id);
      if (handle.hasPointerCapture(id)) handle.releasePointerCapture(id);
    }
    this.#handleDrags.clear();
  }
  // A cancellation on another surface (for example a touch in an editor)
  // must not interrupt this pointer's selection or its capture.
  cancelPointer(id: number) {
    if (this.#touch?.id === id || this.#drag?.id === id) this.cancel();
  }
  cancel() {
    this.#cancelHandles();
    clearTimeout(this.#longPress);
    this.#longPress = undefined;
    this.#touch = undefined;
    const id = this.#drag?.id;
    this.#drag = undefined;
    if (id !== undefined) this.#lighting.cancelActive(this.canvas, id);
    if (id !== undefined && this.canvas.hasPointerCapture(id)) this.canvas.releasePointerCapture(id);
  }
  clear(native = true) {
    this.cancel();
    this.#hideHandles();
    this.#hideMenu();
    const owned = this.#ownsSelection();
    this.#made = undefined;
    this.#anchor = this.#focus = undefined;
    for (const node of this.#marked) node.textSelection = undefined;
    this.#marked.clear();
    this.#text = '';
    // Clearing the proxy would also shorten a native range spanning page text.
    if (owned || !document.getSelection()?.containsNode(this.#proxy, true)) this.#proxy.textContent = '';
    if (native && owned) document.getSelection()?.removeAllRanges();
  }
  #showHandles() {
    this.#hideHandles();
    for (const endpoint of ['anchor', 'focus'] as const) {
      const handle = document.createElement('button');
      handle.type = 'button';
      handle.tabIndex = -1;
      handle.setAttribute('aria-label', `Move selection ${endpoint === 'anchor' ? 'start' : 'end'}`);
      handle.dataset.ludicSelectionHandle = endpoint;
      handle.style.cssText = `position:absolute;box-sizing:border-box;width:${gripSize}px;height:${gripSize}px;padding:0;margin:0;border:2px solid white;border-radius:50%;background:#295cc0;pointer-events:auto;touch-action:none;transform:translate(-50%,0);z-index:2147483647`;
      if (this.#style.handleColor) handle.style.backgroundColor = this.#style.handleColor;
      if (this.#style.platform === 'android') handle.style.borderTopLeftRadius = '0';
      if (this.#style.platform === 'ios') handle.style.borderWidth = '4px';
      const grip = { handle, x: 0, y: 0, left: 0, top: 0 };
      handle.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const position = endpoint === 'anchor' ? this.#anchor : this.#focus;
        if (!this.#enabled || !this.#handles.includes(grip) || !position || position.node.unmounted) return;
        // The grip owns capture directly, bypassing the canvas press route.
        interruptScrollPath(position.node);
        this.#hideMenu();
        handle.setPointerCapture(e.pointerId);
        const rect = this.canvas.getBoundingClientRect();
        // Keep the initial edge correction through the drag, even if the
        // endpoint later moves into an unclipped part of the viewport.
        this.#handleDrags.set(e.pointerId, { handle, dx: grip.x - grip.left, dy: grip.y - grip.top });
        this.#lighting.update(handle, e, [e.clientX - rect.left, e.clientY - rect.top]);
      });
      const release = (e: PointerEvent) => {
        if (this.#handleDrags.get(e.pointerId)?.handle !== handle) return;
        this.#handleDrags.delete(e.pointerId);
        this.#lighting.release(handle, e);
      };
      handle.addEventListener('lostpointercapture', release);
      handle.addEventListener('pointercancel', release);
      handle.addEventListener('pointerup', (e) => {
        release(e);
        this.#followSelection = true;
        this.#settleMenu();
      });
      handle.addEventListener('pointermove', (e) => {
        const drag = this.#handleDrags.get(e.pointerId);
        if (drag?.handle !== handle || !handle.hasPointerCapture(e.pointerId)) return;
        interruptScrollPath((endpoint === 'anchor' ? this.#anchor : this.#focus)?.node);
        const rect = this.canvas.getBoundingClientRect();
        const x = e.clientX - rect.left,
          y = e.clientY - rect.top;
        // Place the light under the finger, not the offset text caret.
        this.#lighting.update(handle, e, [x, y]);
        const point = this.#at(x + drag.dx, y + drag.dy - 10, true);
        if (point) {
          this.#made = undefined;
          const other = endpoint === 'anchor' ? this.#focus : this.#anchor;
          if (!other) return;
          const current = endpoint === 'anchor' ? this.#anchor : this.#focus;
          const direction = this.#compare(point, other);
          const growing =
            current && (direction > 0 ? this.#compare(point, current) > 0 : this.#compare(point, current) < 0);
          const [start, end] = this.#bounds(point, growing ? 'word' : 'character', true);
          // Select the entire atomic scope, including when a handle crosses its peer.
          const edge = this.#compare(start, other) < 0 ? start : end;
          if (this.#compare(edge, other) === 0) return;
          if (endpoint === 'anchor') this.#anchor = edge;
          else this.#focus = edge;
          this.#paint();
          this.#placeHandles();
          this.activity();
        }
      });
      this.#handles.push(grip);
    }
    this.#placeHandles();
  }
  #placeHandles() {
    for (let i = 0; i < this.#handles.length; i++) {
      const position = i === 0 ? this.#anchor : this.#focus;
      const run = this.#runs.find((r) => r.node === position?.node);
      if (!run || !position) {
        this.#hideHandles();
        return;
      }
      // At a shared caret boundary the trailing handle belongs to the previous line,
      // including when a newline or discarded whitespace has no advance cell.
      const other = i === 0 ? this.#focus : this.#anchor;
      const trailing = other && this.#compare(position, other) > 0;
      const cells = run.layout.cells;
      const cell =
        (trailing ? cells.findLast((c) => c.end <= position.offset) : cells.find((c) => c.start >= position.offset)) ??
        cells.find((c) => c.end >= position.offset) ??
        cells.at(-1);
      const line = present(run.layout.lines[cell?.line ?? 0], 'selected line');
      const { abs, clip } = this.#placement(run.node);
      const x = abs.x + (cell ? (position.offset <= cell.start ? cell.x0 : cell.x1) : line.x) * run.scale;
      const y = abs.y + (line.y + line.height) * run.scale;
      // Native scroll can advance between application frames. Parent each endpoint
      // with its own tiles, but settle and position the menu in surface coordinates.
      const endpoint = present(this.#handles[i], 'selection handle');
      const { handle } = endpoint;
      const region = this.#native?.ancestor(run.node);
      const content = region && this.#native?.content(region);
      // Accumulated glyph advances and a rounded native scroll offset can
      // place an edge caret a fraction of a CSS pixel beyond its clip.
      const epsilon = content ? 0.5 : 0;
      const visible =
        !clip ||
        (x >= clip.x - epsilon && x <= clip.x + clip.w + epsilon && y >= clip.y && y <= clip.y + clip.h + epsilon);
      const parent = content ?? this.container;
      if (handle.parentElement !== parent) {
        parent.append(handle);
        for (const [id, target] of this.#handleDrags) if (handle === target.handle) handle.setPointerCapture(id);
      }
      const style = handle.style;
      if (
        this.#followSelection &&
        (Math.abs(endpoint.x - x) > 0.05 ||
          Math.abs(endpoint.y - y) > 0.05 ||
          (style.visibility === 'visible') !== visible)
      )
        this.#settleMenu();
      endpoint.x = x;
      endpoint.y = y;
      // Both the native viewport and the tile container clip overflow. Inset
      // only the grip, not the caret, and never pad the scrolling content.
      endpoint.left = x;
      endpoint.top = y;
      if (content && clip) {
        endpoint.left = Math.max(clip.x + gripSize / 2, Math.min(x, clip.x + clip.w - gripSize / 2));
        endpoint.top = Math.max(clip.y, Math.min(y, clip.y + clip.h - gripSize));
        // Clamping can put both ends of a short word at the same point.
        const anchor = this.#handles[0];
        if (
          i === 1 &&
          anchor &&
          visible &&
          anchor.handle.parentElement === content &&
          anchor.handle.style.visibility === 'visible' &&
          Math.abs(endpoint.top - anchor.top) < gripSize &&
          Math.abs(endpoint.left - anchor.left) < gripSize
        ) {
          const gap = Math.min(gripSize, Math.max(0, clip.w - gripSize));
          const margin = (gripSize + gap) / 2;
          const mid = Math.max(clip.x + margin, Math.min((anchor.x + x) / 2, clip.x + clip.w - margin));
          const shift = trailing ? gap / 2 : -gap / 2;
          endpoint.left = mid + shift;
          anchor.left = mid - shift;
          anchor.handle.style.left = `${anchor.left - region.abs.x}px`;
        }
      }
      Object.assign(style, {
        left: `${content ? endpoint.left - region.abs.x : x}px`,
        top: `${content ? endpoint.top - region.abs.y + region.paintedScrollY : y}px`,
        visibility: visible ? 'visible' : 'hidden',
      });
    }
  }
  #showTouchMenu(x: number, y: number) {
    const above = Math.min(y, ...this.#handles.map((grip) => grip.top));
    this.#showMenu(x, above >= 46 ? above - 46 : y + 42);
    this.#followSelection = true;
  }
  #settleMenu() {
    this.#menu?.remove();
    this.#menu = undefined;
    clearTimeout(this.#settle);
    this.#settle = setTimeout(() => {
      const [start] = this.#handles;
      if (
        !this.#followSelection ||
        !this.#text ||
        !start ||
        this.#handles.some(({ handle }) => handle.style.visibility !== 'visible')
      )
        return;
      this.#showTouchMenu(start.x, start.y - 12);
    }, settleMs);
  }
  #hideHandles() {
    this.#cancelHandles();
    if (this.#followSelection) this.#hideMenu();
    for (const { handle } of this.#handles) handle.remove();
    this.#handles = [];
  }
  #showMenu(x: number, y: number) {
    this.#hideMenu();
    const menu = document.createElement('div');
    menu.dataset.ludicSelectionMenu = '';
    // A compatibility mouse press after touch release must not blur the canvas.
    menu.addEventListener('mousedown', (event) => event.preventDefault());
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-label', 'Text selection');
    const rect = this.canvas.getBoundingClientRect();
    menu.style.cssText = `position:absolute;left:${Math.max(0, Math.min(x, rect.width - 170))}px;top:${Math.max(0, Math.min(y, rect.height - 44))}px;display:flex;gap:4px;padding:4px;background:#18253c;border:1px solid #61718f;border-radius:6px;pointer-events:auto;user-select:none;z-index:2147483647`;
    if (this.#style.platform === 'ios') menu.style.borderRadius = '12px';
    if (this.#style.platform === 'android') menu.style.borderRadius = '2px';
    const button = (label: string, action: () => void, disabled = false) => {
      const control = document.createElement('button');
      control.type = 'button';
      control.textContent = label;
      control.setAttribute('role', 'menuitem');
      control.style.cssText =
        'appearance:none;position:static;transform:none;margin:0;padding:8px 12px;width:auto;height:auto;border:0;border-radius:3px;background:#233754;color:white;font:14px system-ui;cursor:pointer';
      control.disabled = disabled;
      if (disabled) Object.assign(control.style, { opacity: '0.5', cursor: 'default' });
      control.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        if (control.disabled || !this.#enabled || this.#menu !== menu || e.button !== 0) return;
        interruptScrollPath(this.#context?.node ?? this.#anchor?.node);
        if (this.#focus?.node !== this.#anchor?.node) interruptScrollPath(this.#focus?.node);
      });
      control.addEventListener('click', () => {
        if (!control.disabled && this.#enabled && this.#menu === menu) action();
      });
      menu.append(control);
    };
    button(
      'Copy',
      () => {
        this.controls.copy().catch((error: unknown) => console.error('[ludic-canvas] copy failed', error));
        this.#hideMenu();
        this.canvas.focus({ preventScroll: true });
      },
      !this.#text,
    );
    button('Select all', () => {
      this.controls.selectAll();
      this.#hideMenu();
      this.canvas.focus({ preventScroll: true });
    });
    menu.addEventListener('keydown', (e) => {
      if (this.#menu !== menu) return;
      // Leave Enter and Space to the button, not to application hotkeys.
      if (!this.key(e) && e.key !== 'Tab') e.stopPropagation();
    });
    this.container.append(menu);
    this.#menu = menu;
  }
  #hideMenu() {
    this.#context = undefined;
    this.#followSelection = false;
    clearTimeout(this.#settle);
    this.#menu?.remove();
    this.#menu = undefined;
  }
  destroy() {
    this.#enabled = false;
    this.clear();
    this.#events.abort();
    this.#proxy.remove();
    this.#runs = [];
  }
}
