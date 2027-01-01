import { present } from '../present.ts';
import type { LightingPointers } from './lighting-pointers.ts';
import { editorTakesScroll, interruptScrollPath } from '../scroll.ts';
import { attribute, property } from './attributes.ts';
import type { HostNode } from './nodes.ts';

import type { EditorProps } from '../platform/editor-types.ts';
export type { EditorProps } from '../platform/editor-types.ts';

import { createEditorHost, restEditorHost, type EditorHost, type FieldCarrier } from '../browser/field-carrier.ts';

export type EditorElement = HTMLInputElement | HTMLTextAreaElement;
interface Entry {
  element: EditorElement;
  /** Only with a compositor. */
  host: EditorHost | undefined;
  description: HTMLSpanElement;
  events: AbortController;
  composing: boolean;
  propValue: string;
  reported: string;
  pendingReset?: string;
  binding: EditorProps['binding'];
  eligible: boolean;
}

const hiddenDescription =
  'position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap';

/** @internal Persistent DOM editors. Geometry is updated from the last painted frame. */
export class EditorManager {
  readonly #coarse = window.matchMedia('(pointer: coarse)');
  readonly #entries = new Map<HostNode, Entry>();
  get size() {
    return this.#entries.size;
  }
  readonly #local: (event: PointerEvent) => [number, number];
  readonly #lighting: LightingPointers;
  readonly #hosted: boolean;
  readonly #prefix = `ludic-editor-${crypto.getRandomValues(new Uint32Array(4)).join('-')}`;
  readonly container: HTMLElement;
  readonly commit: (callback: () => void) => void;
  readonly focusChanged: (node: HostNode, focused: boolean) => void;
  readonly activity: () => void;
  constructor(
    container: HTMLElement,
    commit: (callback: () => void) => void,
    focusChanged: (node: HostNode, focused: boolean) => void,
    activity: () => void,
    lighting: LightingPointers,
    local: (event: PointerEvent) => [number, number],
    hosted = false,
  ) {
    this.#hosted = hosted;
    this.container = container;
    this.commit = commit;
    this.focusChanged = focusChanged;
    this.activity = activity;
    this.#lighting = lighting;
    this.#local = local;
  }

  isComposing(node: HostNode) {
    return this.#entries.get(node)?.composing ?? false;
  }
  value(node: HostNode) {
    return this.#entries.get(node)?.element.value ?? node.props.editor?.value ?? '';
  }

  #write(entry: Entry, value: string) {
    const el = entry.element;
    if (el.value === value) return; // Preserve native selection, scroll and undo for prop echoes.
    const start = el.selectionStart,
      end = el.selectionEnd,
      direction = el.selectionDirection;
    el.value = value;
    if (document.activeElement === el && start !== null && end !== null)
      el.setSelectionRange(Math.min(start, value.length), Math.min(end, value.length), direction ?? undefined);
  }

  #reconcile(node: HostNode, entry: Entry) {
    const props = node.props.editor;
    if (!props || node.unmounted) return;
    if (entry.composing) {
      if (props.value !== entry.propValue && props.value !== entry.element.value) entry.pendingReset = props.value;
    } else {
      this.#write(entry, props.value);
      entry.reported = entry.element.value;
    }
    entry.propValue = props.value;
  }

  #input(node: HostNode, entry: Entry) {
    if (!entry.eligible || node.unmounted || node.props.disabled || node.props.editor?.readOnly) return;
    if (entry.composing) this.#reconcile(node, entry);
    const value = entry.element.value;
    // An external reset during composition wins at compositionend. Do not echo later drafts over it.
    if (entry.pendingReset === undefined && value !== entry.reported) {
      entry.reported = value;
      this.commit(() => node.props.editor?.onValueChange(value));
    }
    if (node.unmounted) return;
    this.#reconcile(node, entry);
    if (!entry.composing) entry.reported = entry.element.value;
  }

  #create(node: HostNode): Entry {
    const props = present(node.props.editor, 'editor props');
    const element = document.createElement(props.multiline ? 'textarea' : 'input');
    const description = document.createElement('span');
    description.id = `${this.#prefix}-${node.id}-error`;
    description.style.cssText = hiddenDescription;
    description.hidden = true;
    this.container.appendChild(description);
    const entry: Entry = {
      element,
      host: this.#hosted ? createEditorHost() : undefined,
      description,
      events: new AbortController(),
      composing: false,
      propValue: props.value,
      reported: props.value,
      binding: props.binding,
      eligible: false,
    };
    entry.host?.box.append(element);
    element.value = props.value;
    element.dataset.ludicEditor = props.multiline ? 'textarea' : 'input';
    const options = { signal: entry.events.signal };
    // A wheel step can begin while focus stays in the field. Interrupt on
    // native editing, including IME drafts and caret moves without input.
    const interrupt = () => {
      if (entry.eligible && !node.unmounted && !node.props.disabled) interruptScrollPath(node);
    };
    const target: HTMLElement = element;
    target.addEventListener(
      'keydown',
      (event) => {
        if (editorTakesScroll(event)) interrupt();
      },
      options,
    );
    element.addEventListener(
      'input',
      () => {
        interrupt();
        this.activity();
        this.#input(node, entry);
      },
      options,
    );
    element.addEventListener(
      'compositionstart',
      () => {
        interrupt();
        entry.composing = true;
      },
      options,
    );
    element.addEventListener('compositionupdate', interrupt, options);
    element.addEventListener(
      'compositionend',
      () => {
        interrupt();
        this.#reconcile(node, entry);
        entry.composing = false;
        if (entry.pendingReset !== undefined) {
          this.#write(entry, entry.pendingReset);
          entry.reported = entry.pendingReset;
          entry.pendingReset = undefined;
          this.#reconcile(node, entry);
        } else this.#input(node, entry);
      },
      options,
    );
    element.addEventListener('focus', () => this.focusChanged(node, true), options);
    element.addEventListener('blur', () => this.focusChanged(node, false), options);

    target.addEventListener(
      'pointerdown',
      (event) => {
        if (event.isPrimary && event.button === 0) interrupt();
        this.activity();
      },
      options,
    );
    const track = (event: PointerEvent) => {
      if (entry.eligible) this.#lighting.update(target, event, this.#local(event));
    };
    const clear = (event: PointerEvent) => this.#lighting.release(target, event);
    target.addEventListener('pointerenter', track, options);
    target.addEventListener('pointerdown', track, options);
    target.addEventListener('pointermove', track, options);
    target.addEventListener('pointerup', track, options);
    target.addEventListener('pointerleave', clear, options);
    target.addEventListener('pointercancel', clear, options);
    target.addEventListener('lostpointercapture', clear, options);
    this.#entries.set(node, entry);
    node.releaseEditor = () => this.remove(node);
    return entry;
  }

  /** What holds a node's editor in the document: the editor itself, or the frame around it. */
  root(node: HostNode): HTMLElement | undefined {
    const entry = this.#entries.get(node);
    return entry?.host?.frame ?? entry?.element;
  }
  /** `scrolled` is where the node is in content that the browser scrolls. */
  sync(
    node: HostNode,
    eligible: boolean,
    visible: boolean,
    carrier?: FieldCarrier,
    scrolled?: { x: number; y: number },
  ): EditorElement {
    const entry = this.#entries.get(node) ?? this.#create(node);
    const props = present(node.props.editor, 'editor props');
    const el = entry.element;
    entry.eligible = eligible;
    if (!eligible) this.#lighting.forget(entry.element);
    if (entry.binding !== props.binding) entry.binding.current = null;
    entry.binding = props.binding;
    if (!entry.binding.current) {
      const focus = () => {
        if (!entry.eligible || node.unmounted || node.props.disabled || !el.isConnected) return false;
        el.focus({ preventScroll: true });
        return document.activeElement === el;
      };
      entry.binding.current = {
        focus,
        blur: () => el.blur(),
        select: () => {
          if (!focus()) return false;
          el.select();
          return true;
        },
      };
    }
    if (el instanceof HTMLInputElement && el.type !== (props.type ?? 'text')) el.type = props.type ?? 'text';
    property(el, 'disabled', !eligible);
    property(el, 'readOnly', Boolean(props.readOnly));
    property(el, 'placeholder', props.placeholder ?? '');
    property(el, 'inputMode', props.inputMode ?? 'text');
    attribute(el, 'autocomplete', props.autoComplete ?? 'off');
    property(el, 'spellcheck', props.spellCheck ?? false);
    property(el, 'dir', props.dir ?? 'auto');
    property(el, 'tabIndex', node.props.tabIndex ?? 0);
    attribute(el, 'aria-label', node.props.label ?? '');
    attribute(el, 'aria-hidden', String(!visible));
    if (props.maxLength === undefined) el.removeAttribute('maxlength');
    else el.maxLength = props.maxLength;
    entry.description.textContent = props.error ?? '';
    if (props.error) {
      el.setAttribute('aria-invalid', 'true');
      el.setAttribute('aria-describedby', entry.description.id);
    } else {
      el.removeAttribute('aria-invalid');
      el.removeAttribute('aria-describedby');
    }
    this.#reconcile(node, entry);
    const place = entry.host && carrier?.place(node, entry.host);
    if (entry.host && !place) restEditorHost(entry.host);
    const at = place ?? { box: node.abs, clip: node.clip, opacity: node.paintedOpacity };
    // The browser clips what it scrolls.
    const { box: a, clip: c, opacity } = scrolled ? { ...at, box: { ...node.abs, ...scrolled }, clip: undefined } : at;
    const scale = a.w / node.box.w || 1;
    const text = props.textStyle ?? {},
      textScale = node.ctx.textScale;
    // Touch browsers can zoom a small field on focus. Enlarge local CSS
    // coordinates and undo that factor in the transform, including the clip.
    const fontSize = (text.fontSize ?? 16) * textScale;
    const factor = fontSize > 0 && fontSize < 16 && this.#coarse.matches ? 16 / fontSize : 1;
    const inset = c
      ? [
          Math.max(0, c.y - a.y),
          Math.max(0, a.x + a.w - c.x - c.w),
          Math.max(0, a.y + a.h - c.y - c.h),
          Math.max(0, c.x - a.x),
        ].map((v) => (v * factor) / scale)
      : [0, 0, 0, 0];
    const css =
      `position:absolute;box-sizing:border-box;pointer-events:auto;appearance:none;outline:none;resize:none;` +
      `margin:0;border:0;background:transparent;box-shadow:none;min-width:0;min-height:0;max-width:none;max-height:none;` +
      `left:${a.x}px;top:${a.y}px;width:${node.box.w * factor}px;height:${node.box.h * factor}px;transform-origin:0 0;transform:scale(${scale / factor});` +
      `opacity:${opacity};visibility:${visible ? 'visible' : 'hidden'};clip-path:inset(${inset.map((v) => `${v}px`).join(' ')});` +
      `font-family:${text.fontFamily ?? 'system-ui, sans-serif'};font-size:${fontSize * factor}px;` +
      `font-weight:400;line-height:${text.lineHeight ?? 1.4};letter-spacing:${(text.letterSpacing ?? 0) * textScale * factor}px;` +
      `color:${text.color ?? '#edf2ff'};text-align:${text.textAlign ?? 'left'};padding:${(text.padding ?? 10) * factor}px;` +
      `text-transform:none;touch-action:auto;white-space:${props.multiline ? 'pre-wrap' : 'pre'};`;
    if (el.dataset.box !== css) {
      el.dataset.box = css;
      el.style.cssText = css;
    }
    return el;
  }

  // Hidden editors outlive their membership in the active controls map.
  collectDormant(painted: ReadonlySet<HostNode>, dormant: Set<HTMLElement>) {
    for (const [node, entry] of this.#entries)
      if (!painted.has(node) && !node.unmounted) dormant.add(entry.host?.frame ?? entry.element);
  }
  retain(live: Set<HostNode>) {
    for (const [node, entry] of this.#entries)
      if (!live.has(node)) {
        if (node.unmounted || !node.props.editor) this.remove(node);
        else this.#hide(node, entry);
      }
  }
  #hide(node: HostNode, entry: Entry) {
    this.#lighting.forget(entry.element);
    entry.eligible = false;
    entry.element.blur();
    if (node.unmounted) return;
    entry.composing = false;
    entry.pendingReset = undefined;
    this.#reconcile(node, entry);
    entry.element.disabled = true;
    entry.element.setAttribute('aria-hidden', 'true');
    entry.element.style.visibility = 'hidden';
    delete entry.element.dataset.box;
  }
  suspend() {
    for (const [node, entry] of this.#entries) this.#hide(node, entry);
  }
  #detachedFocus = false;
  takeDetachedFocus() {
    const detached = this.#detachedFocus;
    this.#detachedFocus = false;
    return detached;
  }
  remove(node: HostNode) {
    const entry = this.#entries.get(node);
    if (!entry) return;
    this.#lighting.forget(entry.element);
    entry.eligible = false;
    // Removal happens during the commit, before modal synchronization can
    // inspect document.activeElement. Remember focus without retaining the node.
    if (entry.element === document.activeElement) this.#detachedFocus = true;
    entry.events.abort();
    entry.binding.current = null;
    (entry.host?.frame ?? entry.element).remove();
    entry.description.remove();
    this.#entries.delete(node);
    node.releaseEditor = undefined;
    node.focused = false;
  }
  destroy() {
    for (const node of this.#entries.keys()) this.remove(node);
  }
}
