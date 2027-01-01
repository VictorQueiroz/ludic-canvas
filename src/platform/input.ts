import { editorTakesScroll, interruptScrollPath } from '../scroll.ts';
import type { FocusTarget } from './root-types.ts';
import { keyboardRegion, scrollByKey } from './scroll-keys.ts';
import { focusPath, scopeOf } from './focus.ts';
import { layerBounds, projectLayers } from './layer-geometry.ts';
import { HostNode } from '../runtime/nodes.ts';
import type { Painter } from '../runtime/paint.ts';
import type { ClientPoint, InputDriver, SurfacePoint } from './contracts.ts';
import { PointerRouter, inside } from './pointer.ts';
import { parseColor } from './color.ts';
import type { HostKeyEvent, PlatformEvent, PlatformHost, SemanticNode, TextCaretRect } from './host.ts';

const groups = new Set([
  'dialog',
  'tablist',
  'region',
  'listbox',
  'list',
  'listitem',
  'heading',
  'menu',
  'menubar',
  'tree',
  'grid',
  'progressbar',
  'tooltip',
]);
const group = (n: HostNode) => groups.has(n.props.role ?? '') || keyboardRegion(n);
const preferred = new Set(['textbox', 'combobox', 'option', 'treeitem', 'row', 'gridcell']);
interface Request {
  id: string;
  within: boolean;
  remaining: number;
  fallback?: number;
}
const control = (n: HostNode) => Boolean(n.props.role === 'link' || n.props.onPress || n.props.focusable);
function labelOf(n: HostNode): string {
  return (
    n.props.label ??
    (n.type === 'text'
      ? n.text.replace(/\*\*/g, '')
      : n.children
          .filter((child): child is HostNode => child instanceof HostNode && !child.unmounted)
          .map(labelOf)
          .join(' ')
          .trim())
  );
}

/** Platform-independent semantic actions, keyboard policy and editor synchronization. */
export class PlatformInput extends PointerRouter implements InputDriver {
  readonly #host: PlatformHost;
  readonly #commit: (callback: () => void) => void;
  readonly #unsubscribe: () => void;
  #focused: HostNode | undefined;
  #nodes = new Map<number, HostNode>();
  #editors = new Map<number, HostNode>();
  #composing = new Map<number, { value: string; prop: string; pending?: string }>();
  #reported = new Map<number, string>();
  #returns = new Map<HostNode, number | undefined>();
  #pending?: Request;
  get hasPendingFocus() {
    return this.#pending !== undefined;
  }
  #beforePress?: FocusTarget;
  readonly #scopes = new WeakMap<HostNode, HostNode>();
  readonly #autoFocused = new WeakSet<HostNode>();
  #announced = '';
  #textCaret?: TextCaretRect;
  #destroyed = false;
  #projected: ReturnType<typeof projectLayers> | undefined;
  #present(node: HostNode) {
    return !node.unmounted && (!this.#projected || node.hitLayer === undefined || this.#projected.has(node));
  }
  constructor(painter: Painter, host: PlatformHost, commit: (callback: () => void) => void) {
    super(painter, host);
    this.#host = host;
    this.#commit = commit;
    this.#unsubscribe = host.subscribe((event) => this.call(() => this.#event(event)));
  }
  #event(e: PlatformEvent) {
    if (!this.enabled || this.#destroyed) return;
    this.onActivity();
    switch (e.type) {
      case 'pointermove':
        this.pointerMove(e);
        break;
      case 'pointerdown':
        this.pointerDown(e);
        break;
      case 'pointerup':
        this.pointerUp(e);
        break;
      case 'pointercancel':
        this.pointerCancel(e);
        break;
      case 'wheel':
        this.wheel(e);
        break;
      case 'leave':
        this.pointerLeave();
        break;
      case 'blur':
        this.#pending = undefined;
        this.cancelPointer();
        this.resetHover();
        this.#setFocus(undefined);
        break;
      case 'focus':
        this.#setFocus(e.key ?? undefined);
        break;
      case 'activate': {
        const node = e.key === undefined ? undefined : this.#nodes.get(e.key);
        if (this.#canFocus(node)) {
          this.#host.focus(node.semanticKey);
          this.#commit(() => this.press(node));
        }
        break;
      }
      case 'composition':
        this.#composition(e);
        break;
      case 'keydown':
        this.#key(e);
        break;
      case 'editorNavigation': {
        const node = this.#editors.get(e.key);
        if (node === this.#focused && this.#eligible(node)) interruptScrollPath(node);
        break;
      }
      case 'edit':
      case 'compositionend':
        this.#edit(e);
        break;
    }
  }
  #eligible(node: HostNode | undefined): node is HostNode {
    return Boolean(
      this.enabled &&
      node &&
      this.#present(node) &&
      !node.props.disabled &&
      inside(node, this.modal) &&
      this.#hit(node),
    );
  }
  // Every control is checked against the whole list, which a paint replaces and then fills.
  #hits: { list: readonly HostNode[]; count: number; nodes: Set<HostNode> } | undefined;
  #hit(node: HostNode) {
    const list = this.painter.hitList;
    if (this.#hits?.list !== list || this.#hits.count !== list.length)
      this.#hits = { list, count: list.length, nodes: new Set(list) };
    return this.#hits.nodes.has(node);
  }
  #canFocus(n: HostNode | undefined): n is HostNode {
    return (
      n !== undefined &&
      (keyboardRegion(n) || (control(n) && !group(n))) &&
      this.#nodes.get(n.semanticKey) === n &&
      this.#eligible(n) &&
      focusPath(n, false, this.#projected)
    );
  }
  #controls() {
    return [...this.#nodes.values()].filter((n) => this.#canFocus(n));
  }
  #setFocus(key: number | undefined) {
    const next = key === undefined ? undefined : this.#nodes.get(key);
    if (key !== undefined && !this.#canFocus(next)) return;
    if (next && this.#pending) {
      if (this.#pending.fallback === key) delete this.#pending.fallback;
      else this.#pending = undefined;
    }
    if (next === this.#focused) return;
    const before = this.#focused;
    this.#focused = next;
    if (before) {
      before.focused = false;
      if (!before.unmounted) this.call(before.props.onBlur);
    }
    if (next && this.#focused === next) {
      next.focused = true;
      for (let p = next.parent; p; p = p.parent) if (p.props.focusScope) this.#scopes.set(p, next);
      this.#reveal(next);
      this.call(next.props.onFocus);
    }
    this.#syncTextCaret();
  }
  protected override focusedControl() {
    return this.#focused;
  }
  #reveal(node: HostNode) {
    if (focusPath(node, true, this.#projected)) this.interruptFocus(node);
  }
  #find({ id, within }: Request) {
    if (!within) return this.#controls().find((n) => n.props.id === id);
    const controls = this.#controls().filter((n) => scopeOf(n, id));
    const scope = controls[0] && scopeOf(controls[0], id);
    const last = scope?.props.focusScope && this.#scopes.get(scope);
    if (last && controls.includes(last)) return last;
    const reachable = controls.filter((n) => (n.props.tabIndex ?? 0) >= 0);
    return reachable.find((n) => n.props.editor || preferred.has(n.props.role ?? '')) ?? reachable[0];
  }
  #request(id: string, within: boolean) {
    this.#pending = undefined;
    if (!this.enabled || this.#destroyed) return false;
    const request = { id, within, remaining: 3 };
    const target = this.#find(request);
    if (target) {
      if (target === this.#focused) this.#reveal(target);
      return this.#host.focus(target.semanticKey);
    }
    // An existing, disabled or modal-blocked control is not a missing control.
    const existing = this.painter.visible.find((n) => !n.unmounted && n.props.id === id);
    if (!existing || (within && inside(existing, this.modal))) this.#pending = request;
    return false;
  }
  focus(id: string) {
    return this.#request(id, false);
  }
  focusWithin(id: string) {
    return this.#request(id, true);
  }
  cancelFocus(id: string) {
    if (this.#pending?.id === id) this.#pending = undefined;
  }
  protected override beforePress() {
    this.#beforePress = this.focused();
    this.#pending = undefined;
  }
  focusedBeforePress() {
    return this.#beforePress ?? this.focused();
  }
  focused(): FocusTarget {
    const node = this.#focused?.unmounted ? undefined : this.#focused;
    const id = node?.props.id;
    const scopes = new Set<string>();
    for (let p = node?.parent; p; p = p.parent) if (p.props.id !== undefined) scopes.add(p.props.id);
    return {
      id,
      none: !node && !this.#pending,
      within: (scope) => scopes.has(scope),
      restore: () => {
        if (this.#destroyed || !this.enabled) return;
        this.#pending = undefined;
        this.#host.focus(this.#canFocus(node) && node.props.id === id ? node.semanticKey : undefined);
      },
    };
  }
  #paintFocus(key: number | undefined) {
    // A modal fallback or autoFocus can take focus while the requested control
    // mounts. Only its own host acknowledgement may keep that request alive.
    const pending = this.#pending;
    if (pending && key !== undefined) pending.fallback = key;
    if (!this.#host.focus(key) && pending) delete pending.fallback;
  }
  #requested(auto: HostNode | undefined) {
    if (this.#pending) {
      const target = this.#find(this.#pending);
      if (target || --this.#pending.remaining === 0) this.#pending = undefined;
      if (target) return target;
    }
    return auto;
  }
  activateFocused() {
    if (!this.#eligible(this.#focused) || !this.#focused.props.onPress) return false;
    const focused = this.#focused;
    this.#commit(() => this.press(focused));
    return true;
  }
  navigate(direction: 'up' | 'down' | 'left' | 'right') {
    const candidates = this.#controls();
    const [first] = candidates;
    if (!first) return false;
    const current = this.#eligible(this.#focused) ? this.#focused : undefined;
    for (let n = current; n && inside(n, this.modal); n = n.parent) if (n.props.onNavigate?.(direction)) return true;
    if (!current) return this.#host.focus(first.semanticKey);
    const from = this.#projected?.get(current)?.abs ?? current.abs;
    let best: HostNode | undefined,
      score = Infinity;
    for (const n of candidates) {
      if (n === current) continue;
      const to = this.#projected?.get(n)?.abs ?? n.abs;
      const dx = to.x + to.w / 2 - from.x - from.w / 2,
        dy = to.y + to.h / 2 - from.y - from.h / 2;
      const forward = direction === 'right' ? dx : direction === 'left' ? -dx : direction === 'down' ? dy : -dy;
      const cross = direction === 'right' || direction === 'left' ? Math.abs(dy) : Math.abs(dx);
      const distance = forward + cross * 2 + (cross * cross) / Math.max(1, forward);
      if (forward > 0.5 && distance < score) {
        best = n;
        score = distance;
      }
    }
    return best ? this.#host.focus(best.semanticKey) : false;
  }
  /**
   * An input method's preedit, as the DOM's compositionupdate: its own event, never a key, so no
   * key handler can mistake the text for Enter or F1. It bubbles from the focused node.
   */
  #composition(e: Extract<PlatformEvent, { type: 'composition' }>) {
    let stopped = false;
    if (!this.#eligible(this.#focused)) return;
    if (this.#focused.props.editor) interruptScrollPath(this.#focused);
    for (let n: HostNode | undefined = this.#focused; n && inside(n, this.modal); n = n.parent) {
      const handler = n.props.onComposition;
      if (handler) {
        this.call(() =>
          handler({
            text: e.text,
            start: e.start,
            length: e.length,
            stopPropagation() {
              stopped = true;
            },
          }),
        );
      }
      if (stopped || n === this.modal) break;
    }
  }
  #key(e: HostKeyEvent) {
    this.pressedFocus = undefined;
    const focused = this.#eligible(this.#focused) ? this.#focused : undefined,
      editor = focused?.props.editor;
    if (focused && editor) {
      if (editorTakesScroll(e)) interruptScrollPath(focused);
      e.stopPropagation();
      if (e.isComposing || this.#composing.has(focused.semanticKey)) return;
      if (e.key !== 'Tab' && e.key !== 'Escape') {
        if (
          e.key === 'Enter' &&
          !e.repeat &&
          !e.ctrlKey &&
          !e.metaKey &&
          !e.altKey &&
          !e.shiftKey &&
          !editor.multiline &&
          editor.onSubmit
        ) {
          e.preventDefault();
          this.call(() => editor.onSubmit?.(editor.value));
        }
        return;
      }
    }
    let stopped = false;
    for (let n = focused; n && inside(n, this.modal); n = n.parent) {
      const node = n;
      this.call(() =>
        node.props.onKeyDown?.({
          ...e,
          stopPropagation() {
            stopped = true;
            e.stopPropagation();
          },
          preventDefault: () => e.preventDefault(),
        }),
      );
      if (stopped || n === this.modal) break;
    }
    if (e.defaultPrevented || stopped) return;
    if (e.key === 'Tab') {
      const candidates = this.#controls().filter((n) => (n.props.tabIndex ?? 0) >= 0);
      const index = focused ? candidates.indexOf(focused) : -1;
      const next =
        candidates[
          index < 0
            ? e.shiftKey
              ? candidates.length - 1
              : 0
            : (index + (e.shiftKey ? -1 : 1) + candidates.length) % candidates.length
        ];
      if (next) {
        e.preventDefault();
        this.#host.focus(next.semanticKey);
      }
      return;
    }
    if (focused && focused === this.#focused && scrollByKey(focused, this.modal, e)) return;
    if (e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
    if (focused && (e.key === 'Enter' || e.key === ' ')) {
      if (focused.props.role === 'link' && e.key === ' ') return;
      if (this.activateFocused()) e.preventDefault();
      return;
    }
    for (const n of [...this.painter.hitList].reverse())
      if (this.#eligible(n) && n.props.hotkey?.toLowerCase() === e.key.toLowerCase()) {
        e.preventDefault();
        this.#commit(() => this.press(n));
        return;
      }
  }
  #edit(e: Extract<PlatformEvent, { type: 'edit' | 'compositionend' }>) {
    const n = this.#editors.get(e.key),
      editor = n?.props.editor;
    if (!this.#eligible(n) || !editor || editor.readOnly) return;
    interruptScrollPath(n);
    const previous = this.#composing.get(e.key);
    if (previous && editor.value !== previous.prop && editor.value !== previous.value) previous.pending = editor.value;
    if (e.type === 'edit' && e.composing) {
      const state = this.#composing.get(e.key) ?? { value: e.value, prop: editor.value };
      state.value = e.value;
      this.#composing.set(e.key, state);
    }
    const state = this.#composing.get(e.key);
    if (state?.pending === undefined && e.value !== this.#reported.get(e.key)) {
      this.#reported.set(e.key, e.value);
      this.#commit(() => n.props.editor?.onValueChange(e.value));
    }
    if (state) state.prop = n.props.editor?.value ?? editor.value;
    if (e.type === 'compositionend' || !e.composing) {
      this.#composing.delete(e.key);
    }
    // Refresh editor text without spending a pending focus paint.
    this.afterPaint(false);
  }
  #semantic(n: HostNode, hidden: boolean, label = labelOf(n)): SemanticNode {
    let parent = n.parent;
    while (parent && !group(parent)) parent = parent.parent;
    const p = n.props,
      editor = p.editor;
    const { abs, clip } = this.#projected?.get(n) ?? n;
    const result: SemanticNode = {
      key: n.semanticKey,
      parent: parent?.semanticKey,
      id: p.id,
      role: editor ? 'textbox' : (p.role ?? (keyboardRegion(n) ? 'region' : n.type === 'text' ? 'text' : 'button')),
      label,
      x: abs.x,
      y: abs.y,
      width: abs.w,
      height: abs.h,
      clip,
      opacity: n.paintedOpacity,
      disabled: !this.enabled || Boolean(p.disabled),
      hidden: hidden || !this.#present(n),
      href: p.href,
      level: p.level,
      tabIndex: p.role === 'heading' ? -1 : (p.tabIndex ?? 0),
      positionInSet: p.positionInSet,
      setSize: p.setSize,
      checked: p.checked,
      selected: p.selected,
      expanded: p.expanded,
      valueMin: p.valueMin,
      valueMax: p.valueMax,
      valueNow: p.valueNow,
      valueText: p.valueText,
      modal: p.modal,
    };
    if (editor) {
      const { binding: _binding, onValueChange: _change, onSubmit: _submit, ...description } = editor;
      const composition = this.#composing.get(n.semanticKey);
      if (composition) {
        if (editor.value !== composition.prop && editor.value !== composition.value) composition.pending = editor.value;
        composition.prop = editor.value;
      }
      result.editor = {
        ...description,
        value: composition?.value ?? editor.value,
        foreground: parseColor(editor.textStyle?.color ?? '#edf2ff'),
        textStyle: {
          ...editor.textStyle,
          fontSize: (editor.textStyle?.fontSize ?? 16) * n.ctx.textScale * (abs.w / n.box.w || 1),
          letterSpacing: (editor.textStyle?.letterSpacing ?? 0) * n.ctx.textScale * (abs.w / n.box.w || 1),
          padding: (editor.textStyle?.padding ?? 10) * (abs.w / n.box.w || 1),
        },
      };
      if (!composition) this.#reported.set(n.semanticKey, editor.value);
    }
    return result;
  }
  /** Reports the focused node's caret where the frame just painted it, when it changed. */
  #syncTextCaret() {
    const node = this.#focused,
      place = this.#eligible(node) ? node.props.textCaret : undefined,
      caret = typeof place === 'function' ? place() : place;
    let next: TextCaretRect | undefined;
    if (node && caret && this.#eligible(node)) {
      const projected = this.#projected?.get(node);
      const box = (projected && node.layerBox) ?? node.abs;
      const scaleX = box.w / node.box.w || 1,
        scaleY = box.h / node.box.h || 1;
      const local = { x: box.x + caret.x * scaleX, y: box.y + caret.y * scaleY, w: scaleX, h: caret.height * scaleY };
      const { x, y, w, h } = projected ? layerBounds(projected.matrix, local) : local;
      next = { x, y, width: w, height: h };
    }
    const last = this.#textCaret;
    if (last?.x === next?.x && last?.y === next?.y && last?.width === next?.width && last?.height === next?.height)
      return;
    this.#textCaret = next;
    this.#host.syncTextCaret?.(next);
  }
  protected override currentModal() {
    return this.painter.visible.findLast((n) => this.#present(n) && n.props.modal);
  }
  afterPaint(painted = true) {
    const transforms = this.#host.presentedTransforms?.();
    // A host snapshot is authoritative even when empty: omitted layers may
    // have disappeared. Only use submitted placements without a snapshot.
    const placement = transforms ?? this.painter.transforms;
    this.#projected = placement ? projectLayers(this.painter.visible, placement) : undefined;
    const modal = this.currentModal();
    const previous = this.paintedModal;
    const changed = modal !== previous;
    const restore: number[] = [];
    if (changed) {
      this.cancelPointer();
      if (this.#destroyed) return;
      const removed = (n: HostNode) => !this.#present(n) || !this.painter.visible.includes(n);
      if (modal && !this.#returns.has(modal))
        this.#returns.set(
          modal,
          previous && removed(previous)
            ? this.#returns.get(previous)
            : (this.#focused ?? this.pressedFocus)?.semanticKey,
        );
      for (const [scope, target] of [...this.#returns].reverse())
        if (removed(scope)) {
          if (target !== undefined) restore.push(target);
          this.#returns.delete(scope);
        }
      this.paintedModal = modal;
    }
    this.#nodes.clear();
    let auto: HostNode | undefined;
    const semantics: SemanticNode[] = [];
    // Editors and host actions use mount keys, not the layer ids a revival may reuse.
    for (const [key, n] of this.#editors)
      if (n.unmounted) {
        if (n.props.editor) n.props.editor.binding.current = null;
        this.#editors.delete(key);
        this.#composing.delete(key);
        this.#reported.delete(key);
      }
    for (const n of this.painter.visible) {
      if (n.unmounted || n.props.role === 'presentation' || !(group(n) || control(n) || n.type === 'text')) continue;
      if (n.type === 'text') {
        let owner = n.parent;
        while (owner && !control(owner) && owner.props.role !== 'heading') owner = owner.parent;
        if (owner) continue;
      }
      const label = labelOf(n) || n.props.href || '';
      if (!label && !group(n)) continue;
      this.#nodes.set(n.semanticKey, n);
      if (painted && n.props.autoFocus && !this.#autoFocused.has(n) && this.#canFocus(n)) {
        this.#autoFocused.add(n);
        auto ??= n;
      }
      if (n.props.editor) {
        if (!this.#editors.has(n.semanticKey)) {
          this.#editors.set(n.semanticKey, n);
          n.props.editor.binding.current = {
            focus: () => this.#canFocus(n) && this.#host.focus(n.semanticKey),
            blur: () => {
              if (this.#focused === n) this.#host.focus(undefined);
            },
            select: () => this.#canFocus(n) && this.#host.selectEditor(n.semanticKey),
          };
        }
      }
      semantics.push(this.#semantic(n, !inside(n, modal) && !inside(modal ?? n, n), label));
    }
    for (const [key, n] of this.#editors) if (!this.#nodes.has(key)) semantics.push(this.#semantic(n, true));
    this.#host.syncSemantics(semantics);
    const requested = painted ? this.#requested(auto) : undefined;
    if (requested) this.#paintFocus(requested.semanticKey);
    else if (changed || (this.#focused && !this.#canFocus(this.#focused)) || (modal && !this.#focused)) {
      const target = restore.map((id) => this.#nodes.get(id)).find((n) => this.#canFocus(n));
      this.#paintFocus(
        this.#eligible(target)
          ? target.semanticKey
          : modal
            ? this.#controls().find((n) => (n.props.tabIndex ?? 0) >= 0)?.semanticKey
            : undefined,
      );
    }
    this.#syncTextCaret();
    this.refreshPointer();
  }
  isPointerOverUI(point: SurfacePoint | ClientPoint) {
    return 'clientX' in point
      ? this.isSurfaceOccupied(point.clientX, point.clientY)
      : this.isSurfaceOccupied(point.x, point.y);
  }
  announce(text: string) {
    if (text !== this.#announced) {
      this.#announced = text;
      this.#host.announce(text);
    }
  }
  setEnabled(enabled: boolean) {
    if (this.enabled === enabled || (enabled && this.#destroyed)) return;
    this.enabled = enabled;
    if (!enabled) {
      this.#pending = undefined;
      this.#beforePress = undefined;
      this.cancelPointer();
      this.resetHover();
      this.#setFocus(undefined);
      if (!this.#destroyed)
        this.#host.syncSemantics(
          [...this.#nodes.values()].filter((n) => !n.unmounted).map((n) => this.#semantic(n, true)),
        );
    }
  }
  destroy() {
    if (this.#destroyed) return;
    this.#destroyed = true;
    this.setEnabled(false);
    this.tooltips.destroy();
    this.#unsubscribe();
    this.#host.syncSemantics([]);
    for (const n of this.#editors.values()) if (n.props.editor) n.props.editor.binding.current = null;
    this.#projected = undefined;
    this.#editors.clear();
    this.#nodes.clear();
    this.#returns.clear();
    this.#composing.clear();
    this.#reported.clear();
  }
}
