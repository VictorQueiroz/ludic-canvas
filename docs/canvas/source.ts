// The semantic page is the model: this module reads it into blocks the canvas can lay out and paint.

export type Mark = 'plain' | 'strong' | 'code' | 'link';

/** A marked range of a paragraph, in UTF-16 indexes of its text. */
export interface Span {
  start: number;
  end: number;
  mark: Exclude<Mark, 'plain'>;
  element: HTMLElement;
}
export interface TextBlock {
  kind: 'text';
  element: HTMLElement;
  text: string;
  spans: Span[];
  dot: boolean;
}
export interface BoxBlock {
  kind: 'box';
  element: HTMLElement;
  children: Block[];
}
/** One color of a code block, holding spaces where other colors draw. */
export interface CodeLayer {
  color: string;
  row: number;
  text: string;
}
export interface CodeBlock {
  kind: 'code';
  element: HTMLElement;
  text: string;
  rows: number;
  columns: number;
  layers: CodeLayer[];
}
export interface ImageBlock {
  kind: 'image';
  element: HTMLImageElement;
  src: string;
}
export interface FieldBlock {
  kind: 'field';
  element: HTMLElement;
  field: 'check' | 'choice' | 'entry' | 'area';
  checked: boolean;
  disabled: boolean;
  value: string;
}
/** Content another renderer owns: a demo canvas, a game frame or a raw report. */
export interface IslandBlock {
  kind: 'island';
  element: HTMLElement;
}
export type Block = TextBlock | BoxBlock | CodeBlock | ImageBlock | FieldBlock | IslandBlock;

const inline = 'a,b,br,code,em,i,small,span,strong';
const boxes =
  'main,section,article,header,footer,aside,nav,figure,figcaption,form,details,label,ul,ol,table,thead,tbody,tr,.brand,.actions,.game-card,.game-thumbnail,.game-card-copy,.learning-path,.learning-path a,.architecture-line,.feature-strip,.code-actions,.system-title,.system-foot,.pipeline-step,.pipeline-step div,.demo-toolbar,.demo-bottom,.survey-status,.game-toolbar,.game-toolbar div,.page-toc div,[role=group]';
const ignored = 'script,style,template,noscript,br,[inert],[data-ludic-canvas],.visually-hidden,.orbit';

let cache = new WeakMap<Element, Block>();

/** Drops everything read so far, for a change that can restyle the whole page. */
export function forgetAll() {
  cache = new WeakMap();
}

/** Drops what was read from an element and everything containing it. */
export function forget(node: Node) {
  // A rule may look at the element before, such as one replaced while hidden.
  if (node instanceof Element && node.nextElementSibling) cache.delete(node.nextElementSibling);
  for (let at: Node | null = node; at; at = at.parentNode) if (at instanceof Element) cache.delete(at);
}

const markOf = (element: Element): Mark => {
  if (element.matches('a')) return 'link';
  if (element.matches('code')) return 'code';
  return element.matches('b,strong,em,h1 span,.motion-study span') ? 'strong' : 'plain';
};

function collectText(element: HTMLElement): TextBlock {
  let text = '';
  const spans: Span[] = [];
  let dot = element.matches('.status-dot');
  const visit = (node: Node) => {
    if (node instanceof Text) {
      const value = node.data.replace(/\s+/g, ' ');
      text += /(^|[\s])$/.test(text) ? value.replace(/^ /, '') : value;
      return;
    }
    if (!(node instanceof HTMLElement) || node.hidden) return;
    if (node.matches('br')) text = text.replace(/ $/, '') + '\n';
    else if (node.matches('.status-dot')) dot = true;
    else if (!node.matches(ignored)) {
      const start = text.length;
      for (const child of node.childNodes) visit(child);
      const mark = markOf(node);
      if (mark !== 'plain' && text.length > start) spans.push({ start, end: text.length, mark, element: node });
    }
  };
  for (const node of element.childNodes) visit(node);
  // The browser's own disclosure marker is not part of the element's text.
  if (element.matches('summary')) text += element.parentElement?.hasAttribute('open') ? ' ↑' : ' ↓';
  const trimmed = text.replace(/\s+$/, '');
  for (const span of spans) span.end = Math.min(span.end, trimmed.length);
  return { kind: 'text', element, text: trimmed, spans: spans.filter((s) => s.end > s.start), dot };
}

function readCode(element: HTMLElement): CodeBlock {
  const text = element.textContent.replace(/\n$/, '');
  const base = getComputedStyle(document.documentElement).getPropertyValue('--code-text').trim() || '#e6edf3';
  const ranges = new Map<string, [number, number][]>();
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  let at = 0;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const value = node.textContent ?? '';
    // The build writes token colors inline; the page's own rules hide this text while the canvas draws it.
    const color = node.parentElement?.closest<HTMLElement>('span[style]')?.style.color || base;
    if (value.trim()) {
      const list = ranges.get(color) ?? [];
      list.push([at, at + value.length]);
      ranges.set(color, list);
    }
    at += value.length;
  }
  const blank = text.replace(/[^\n]/g, ' ');
  const layers: CodeLayer[] = [];
  for (const [color, list] of ranges) {
    let layer = '';
    let from = 0;
    for (const [start, end] of list) {
      layer += blank.slice(from, start) + text.slice(start, end);
      from = end;
    }
    const lead = /^(?:[ ]*\n)*/.exec(layer)?.[0] ?? '';
    layers.push({
      color,
      row: lead.split('\n').length - 1,
      text: layer.slice(lead.length).replace(/[ ]+$/gm, ''),
    });
  }
  const lines = text.split('\n');
  return {
    kind: 'code',
    element,
    text,
    rows: lines.length,
    columns: Math.max(0, ...lines.map((line) => line.length)),
    layers,
  };
}

function readField(element: HTMLElement): FieldBlock | undefined {
  const block = { kind: 'field', element, checked: false, value: '' } as const;
  if (element instanceof HTMLSelectElement)
    return {
      ...block,
      field: 'choice',
      disabled: element.disabled,
      value: element.selectedOptions[0]?.textContent ?? '',
    };
  if (element instanceof HTMLTextAreaElement) return { ...block, field: 'area', disabled: element.disabled };
  if (!(element instanceof HTMLInputElement)) return;
  return {
    ...block,
    field: element.type === 'checkbox' ? 'check' : 'entry',
    checked: element.checked,
    disabled: element.disabled,
  };
}

/** Reads an element's visible content, reusing blocks whose elements have not changed. */
export function read(element: HTMLElement): Block | undefined {
  if (element.hidden || element.matches(ignored)) return;
  const known = cache.get(element);
  if (known) return known;
  const block = readFresh(element);
  if (block) cache.set(element, block);
  return block;
}

function readFresh(element: HTMLElement): Block | undefined {
  if (element.matches('canvas,iframe,[data-island]')) return { kind: 'island', element };
  if (element.matches('pre')) return readCode(element);
  if (element instanceof HTMLImageElement) return { kind: 'image', element, src: element.getAttribute('src') ?? '' };
  const field = readField(element);
  if (field) return field;
  const elements = [...element.children].filter((child) => !child.matches(ignored));
  const box = element.matches(boxes) || elements.some((child) => !child.matches(inline) || child.matches(boxes));
  if (!box) return collectText(element);
  const children: Block[] = [];
  const closed = element instanceof HTMLDetailsElement && !element.open;
  for (const node of [...element.childNodes]) {
    let child: Node = node;
    if (node instanceof Text && node.data.trim()) {
      // Text beside boxes is a box too. Give it an element that can be placed.
      const holder = document.createElement('span');
      node.replaceWith(holder);
      holder.append(node);
      child = holder;
    }
    if (!(child instanceof HTMLElement) || (closed && !child.matches('summary'))) continue;
    const block = read(child);
    if (block) children.push(block);
  }
  return { kind: 'box', element, children };
}
