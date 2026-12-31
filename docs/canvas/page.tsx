import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { Image, Text, useAnimatedValue, View, type TextSpan, type ViewStyle } from 'ludic-canvas';
import { advance, draws, family, leading, webFont } from './fonts.ts';
import { look, palette, type Look, type Room, type Type } from './look.ts';
import type { Block, CodeBlock, FieldBlock, Span, TextBlock } from './source.ts';
import type { DocsStore, Page } from './store.ts';

/** Tells the document how tall the page is and where its fixed parts end. */
export type Settled = (page: { height: number; header: number; beside: boolean }) => void;
export const asideWidth = 270;
const narrow = 680;

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}
type Seen = ReturnType<typeof look>;

/** Each block's look, kept while the block and its room are unchanged so children can skip work. */
const looks = new WeakMap<Block, { room: Room; inherited: Type | undefined; seen: Seen }>();
const types = new WeakMap<Element, Type>();
function lookOf(block: Block, room: Room, inherited: Type | undefined): Seen {
  const known = looks.get(block);
  if (known && known.room === room && known.inherited === inherited) return known.seen;
  const seen = look(block.element, room, inherited);
  // A new reading with the same text style must not restyle everything inside it.
  const before = types.get(block.element);
  if (before && JSON.stringify(before) === JSON.stringify(seen.type)) seen.type = before;
  else types.set(block.element, seen.type);
  looks.set(block, { room, inherited, seen });
  return seen;
}

/** A painted box belongs to one element for life; siblings can come and go around it. */
const keys = new WeakMap<Element, number>();
let lastKey = 0;
function keyOf(element: Element) {
  const known = keys.get(element);
  if (known !== undefined) return known;
  keys.set(element, ++lastKey);
  return lastKey;
}

const side = (value: unknown) => (typeof value === 'number' ? value : 0);
/** Top, right, bottom and left distance from a box's edge to its content. */
function insets(box: ViewStyle) {
  const border = side(box.borderWidth);
  const all = side(box.padding);
  const x = box.paddingX ?? all;
  const y = box.paddingY ?? all;
  return [box.paddingTop ?? y, box.paddingRight ?? x, box.paddingBottom ?? y, box.paddingLeft ?? x].map(
    (value) => side(value) + border,
  );
}

/** Keeps the page's element exactly under its painted box. */
function usePlaced(store: DocsStore, element: HTMLElement, kind: string, hidden = false) {
  useLayoutEffect(() => {
    element.dataset.box = hidden ? 'off' : kind;
    return () => {
      delete element.dataset.box;
      store.unstyle(element, 'box');
      store.touch();
    };
  }, [element, kind, hidden, store]);
  return (box: Box) => {
    store.style(element, 'box', [
      ['left', `${box.x}px`],
      ['top', `${box.y}px`],
      ['width', `${box.width}px`],
      ['height', `${box.height}px`],
    ]);
    store.touch();
  };
}
/** Sets the page's text in the same face, size and place as the painted text. */
function useSet(store: DocsStore, element: HTMLElement, type: Type, box: ViewStyle, wraps = false) {
  const [top, right, bottom, left] = insets(box);
  const css = [
    ['font', webFont(type.face, type.size, type.line)],
    ['letter-spacing', `${(type.tracking ?? 0) * type.size}px`],
    ['text-align', type.align ?? 'left'],
    ['text-transform', type.upper ? 'uppercase' : 'none'],
    ['padding-top', `${top}px`],
    ['padding-bottom', `${bottom}px`],
    ['padding-left', `${left}px`],
    // Text that wraps takes its width from the painted lines instead.
    ...(wraps ? [] : [['padding-right', `${right}px`] as const]),
  ] as const;
  const key = css.map(([, value]) => value).join('|');
  useLayoutEffect(() => {
    store.style(element, 'text', css);
    return () => {
      store.unstyle(element, 'text');
    };
    // The key holds every value.
  }, [store, element, key]);
}
/** Hides a block that is far from the viewport without changing its layout. */
function useFar(store: DocsStore, element: Element): ViewStyle {
  const watch = useCallback(
    (listener: () => void) => (element.closest('main') ? store.watch(element, listener) : () => {}),
    [store, element],
  );
  useDrawn(store);
  return useSyncExternalStore(watch, () => store.near(element)) ? {} : { opacity: 0 };
}
/** Draws after every React commit that reaches this component. */
function useDrawn(store: DocsStore) {
  useLayoutEffect(() => {
    store.touch();
  });
}
const useHovered = (store: DocsStore, element: Element, active: boolean) =>
  useSyncExternalStore(store.subscribe, () => active && !!store.hovered && element.contains(store.hovered));

function Rule({ rule }: { rule: NonNullable<Look['rule']> }) {
  const flat = rule.side === 'top' || rule.side === 'bottom';
  const size = rule.width ?? 1;
  return (
    <View
      style={{
        position: 'absolute',
        [rule.side]: 0,
        ...(flat ? { left: 0, width: '100%', height: size } : { top: 0, height: '100%', width: size }),
        background: rule.color,
      }}
    />
  );
}

/** The page's links, code and emphasis as spans that never change the height of a line. */
function spansOf(block: TextBlock, type: Type, hot: Span | undefined): TextSpan[] {
  const spans: TextSpan[] = [];
  const marked = (mark: Span['mark']) => block.spans.filter((span) => span.mark === mark);
  for (const { start, end } of marked('strong'))
    spans.push({
      start,
      end,
      style: {
        color: type.emphasis,
        lineHeight: 0,
        ...(type.face === 'body' && type.size < 26 ? { fontFamily: family('strong') } : {}),
      },
    });
  const codes = marked('code');
  for (const { start, end } of codes)
    spans.push({
      start,
      end,
      style: {
        color: type.emphasis,
        fontFamily: family('mono'),
        fontSize: type.size * 0.86,
        letterSpacing: 0,
        lineHeight: 0,
        paddingX: 5,
        paddingY: type.size * 0.05,
        background: palette.raised,
        borderRadius: 4,
      },
    });
  for (const span of marked('link')) {
    const { start, end, element } = span;
    const color = span === hot ? palette.text : palette.accent;
    if (element.matches('.anchor'))
      spans.push({
        start,
        end,
        style: { color: span === hot ? palette.text : palette.muted, lineHeight: 0, paddingX: 10 },
      });
    else {
      spans.push({
        start,
        end,
        style: {
          color,
          lineHeight: 0,
          textDecoration: 'underline',
          textDecorationColor: span === hot ? palette.accent : `${palette.accent}73`,
        },
      });
      for (const code of codes)
        if (code.start < end && code.end > start)
          spans.push({ start: code.start, end: code.end, style: { textDecoration: 'none' } });
    }
  }
  // Oxanium has no arrows. As a span, Space Mono's taller line does not move the text around them.
  for (let index = 0; index < block.text.length; index++)
    if (block.text[index] !== '\n' && !draws(type.face, block.text.charCodeAt(index)))
      spans.push({ start: index, end: index + 1, style: { fontFamily: family('mono'), lineHeight: 0 } });
  return spans;
}

function TextNode({ store, block, seen, room }: { store: DocsStore; block: TextBlock; seen: Seen; room: Room }) {
  const far = useFar(store, block.element);
  const place = usePlaced(store, block.element, 'text');
  const hovered = useHovered(store, block.element, Boolean(seen.hover ?? seen.hoverColor));
  useSet(store, block.element, seen.type, seen.box, true);
  const type = hovered && seen.hoverColor ? { ...seen.type, color: seen.hoverColor } : seen.type;
  const hot = useSyncExternalStore(store.subscribe, () =>
    block.spans.find((span) => span.mark === 'link' && !!store.hovered && span.element.contains(store.hovered)),
  );
  const spans = useMemo(() => spansOf(block, type, hot), [block, type, hot]);
  const [top = 0, , bottom = 0, left = 0] = insets(seen.box);
  const indent = left + (block.dot ? 17 : 0);
  const laidOut = useRef({ box: 0, text: 0, single: true });
  const wrap = () => {
    const { box, text, single } = laidOut.current;
    store.style(block.element, 'wrap', [
      ['white-space', single ? 'nowrap' : ''],
      // Each box rounds to whole pixels by itself, and one pixel can move a line break.
      ['padding-right', `${Math.max(0, box - indent - text)}px`],
    ]);
  };
  return (
    <View
      onLayout={(box) => {
        place(box);
        // Layout rounds to whole pixels, which can leave a single line a fraction too little room.
        const single = box.height - top - bottom < type.line * 1.5;
        Object.assign(laidOut.current, { box: box.width, single });
        wrap();
      }}
      style={{ ...seen.box, ...(hovered ? seen.hover : {}), ...far }}
    >
      {block.dot && (
        <View
          style={{
            position: 'absolute',
            left,
            top: top + type.line / 2 - 4,
            width: 8,
            height: 8,
            borderRadius: 4,
            background: palette.accent,
          }}
        />
      )}
      <View style={{ paddingLeft: block.dot ? 17 : 0, flexShrink: 1 }}>
        <Text
          spans={spans}
          onLayout={({ width }) => {
            laidOut.current.text = width;
            wrap();
          }}
          style={{
            fontFamily: family(type.face),
            fontKerning: 'none',
            fontSize: type.size,
            letterSpacing: type.tracking ?? 0,
            lineHeight: leading(type.face, type.size, type.line),
            color: type.color,
            textAlign: type.align ?? 'left',
            textWrap: 'normal',
            flexShrink: 1,
          }}
        >
          {type.upper ? block.text.toUpperCase() : block.text}
        </Text>
      </View>
      {seen.rule && <Rule rule={seen.rule} />}
    </View>
  );
}

/** Wide code scrolls inside its own box; the page's element owns the scrollbar. */
function CodeNode({ store, block, seen }: { store: DocsStore; block: CodeBlock; seen: Seen }) {
  const { element } = block;
  const { type, box } = seen;
  const far = useFar(store, element);
  const place = usePlaced(store, element, 'code');
  const shift = useAnimatedValue(-element.scrollLeft);
  useSet(store, element, type, box);
  useEffect(() => {
    const scrolled = () => {
      shift.snapTo(-element.scrollLeft);
      store.touch();
    };
    element.addEventListener('scroll', scrolled, { passive: true });
    return () => element.removeEventListener('scroll', scrolled);
  }, [element, shift, store]);
  const [top = 0, , , left = 0] = insets(box);
  return (
    <View onLayout={place} style={{ ...box, overflow: 'hidden', height: top * 2 + block.rows * type.line, ...far }}>
      <View style={{ position: 'absolute', left, top, width: 1, height: 1, translateX: shift }}>
        {block.layers.map((layer) => (
          <Text
            key={layer.color}
            style={{
              position: 'absolute',
              left: 0,
              top: layer.row * type.line,
              width: Math.ceil((block.columns + 2) * advance('mono', 48) * type.size),
              fontFamily: family('mono'),
              fontKerning: 'none',
              fontSize: type.size,
              lineHeight: leading('mono', type.size, type.line),
              color: layer.color,
            }}
          >
            {layer.text}
          </Text>
        ))}
      </View>
    </View>
  );
}

function FieldNode({ store, block, seen }: { store: DocsStore; block: FieldBlock; seen: Seen }) {
  const { element, field, checked, disabled, value } = block;
  useDrawn(store);
  const place = usePlaced(store, element, field);
  const hovered = useHovered(store, element.closest('label') ?? element, !disabled);
  if (field === 'check')
    return (
      <View
        onLayout={place}
        style={{
          width: 20,
          height: 20,
          borderRadius: 5,
          borderWidth: 1,
          borderColor: checked || hovered ? palette.accent : '#5b6462',
          background: checked ? palette.accent : palette.page,
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        {checked && <View style={{ width: 8, height: 8, borderRadius: 2, background: palette.page }} />}
      </View>
    );
  return (
    <View
      onLayout={place}
      style={{
        width: field === 'area' ? '100%' : 250,
        maxWidth: '100%',
        height: field === 'area' ? 130 : 42,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: hovered ? palette.accent : '#4a5150',
        background: palette.page,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        paddingX: 12,
        ...seen.box,
      }}
    >
      {field === 'choice' && (
        <>
          <Text style={{ fontFamily: family('body'), fontSize: 15, color: palette.text, flexShrink: 1 }}>{value}</Text>
          <Text style={{ fontFamily: family('mono'), fontSize: 13, color: palette.muted }}>↓</Text>
        </>
      )}
    </View>
  );
}

function ImageNode({ store, block, seen }: { store: DocsStore; block: Extract<Block, { kind: 'image' }>; seen: Seen }) {
  useDrawn(store);
  const place = usePlaced(store, block.element, 'image');
  return <Image onLayout={place} src={block.src} style={{ fit: 'cover', ...seen.box }} />;
}
/** Leaves room for content another renderer draws. */
function IslandNode({ store, block, seen }: { store: DocsStore; block: Block; seen: Seen }) {
  useDrawn(store);
  const place = usePlaced(store, block.element, 'island');
  return <View onLayout={place} style={{ width: '100%', ...seen.box }} />;
}
function BoxNode({
  store,
  block,
  seen,
  room,
}: {
  store: DocsStore;
  block: Extract<Block, { kind: 'box' }>;
  seen: Seen;
  room: Room;
}) {
  const far = useFar(store, block.element);
  const place = usePlaced(store, block.element, 'box');
  const hovered = useHovered(store, block.element, Boolean(seen.hover));
  return (
    <View onLayout={place} style={{ ...seen.box, ...(hovered ? seen.hover : {}), ...far }}>
      {block.children.map((child) => (
        <Node key={keyOf(child.element)} store={store} block={child} room={room} inherited={seen.type} />
      ))}
      {seen.rule && <Rule rule={seen.rule} />}
    </View>
  );
}
function HiddenNode({ store, block }: { store: DocsStore; block: Block }) {
  usePlaced(store, block.element, 'off', true);
  return null;
}

interface NodeProps {
  store: DocsStore;
  block: Block;
  room: Room;
  inherited?: Type;
}
const Node = memo(function Node({ store, block, room, inherited }: NodeProps): ReactNode {
  const seen = lookOf(block, room, inherited);
  if (seen.hidden) return <HiddenNode store={store} block={block} />;
  switch (block.kind) {
    case 'text':
      return <TextNode store={store} block={block} seen={seen} room={room} />;
    case 'box':
      return <BoxNode store={store} block={block} seen={seen} room={room} />;
    case 'code':
      return <CodeNode store={store} block={block} seen={seen} />;
    case 'field':
      return <FieldNode store={store} block={block} seen={seen} />;
    case 'image':
      return <ImageNode store={store} block={block} seen={seen} />;
    case 'island':
      return <IslandNode store={store} block={block} seen={seen} />;
  }
});

/** Rooms are compared by identity below, so one object serves every block of a region. */
function useRooms({ width, height, aside }: Page) {
  const beside = aside !== undefined && width > narrow;
  const [rooms, setRooms] = useState<{ key: string; full: Room; main: Room }>();
  const key = `${width}/${height}/${beside}`;
  if (rooms?.key === key) return { ...rooms, beside };
  const full = { width, window: width, height };
  const next = { key, full, main: beside ? { ...full, width: width - asideWidth } : full };
  setRooms(next);
  return { ...next, beside };
}

function Surface({ store, page, settled }: { store: DocsStore; page: Page; settled: Settled }) {
  useDrawn(store);
  const { full, main, beside } = useRooms(page);
  const [head, setHead] = useState(73);
  const [length, setLength] = useState(0);
  const pageShift = useAnimatedValue(0);
  const asideShift = useAnimatedValue(0);
  useEffect(
    () =>
      store.onScroll((scroll) => {
        pageShift.snapTo(-scroll.page);
        asideShift.snapTo(-scroll.aside);
      }),
    [store, pageShift, asideShift],
  );
  useEffect(() => settled({ height: length, header: head, beside }), [settled, length, head, beside]);
  const content = page.main?.element;
  const aside = page.aside && <Node store={store} block={page.aside} room={full} />;
  return (
    <View style={{ width: page.width, height: page.height, overflow: 'hidden', background: palette.page }}>
      <View
        onLayout={(box) => setLength(box.height)}
        style={{
          position: 'absolute',
          left: 0,
          top: 0,
          width: page.width,
          minHeight: page.height,
          translateY: pageShift,
        }}
      >
        <View style={{ height: page.header ? head : 0 }} />
        {!beside && aside}
        {page.main && content && (
          <View
            onLayout={({ x, y }) => {
              store.style(content, 'offset', [['translate', `${x}px ${y}px`]]);
              store.touch();
            }}
            style={{ flexGrow: 1, marginLeft: beside ? asideWidth : 0 }}
          >
            <Node store={store} block={page.main} room={main} />
          </View>
        )}
        {page.footer && <Node store={store} block={page.footer} room={full} />}
      </View>
      {beside && (
        <View
          style={{
            position: 'absolute',
            left: 0,
            top: head,
            width: asideWidth,
            height: page.height - head,
            overflow: 'hidden',
          }}
        >
          <View style={{ translateY: asideShift }}>{aside}</View>
          <Rule rule={{ side: 'right', color: palette.line }} />
        </View>
      )}
      {page.header && (
        <View
          onLayout={(box) => setHead(box.height)}
          style={{ position: 'absolute', left: 0, top: 0, width: page.width }}
        >
          <Node store={store} block={page.header} room={full} />
        </View>
      )}
    </View>
  );
}

export function DocsPage({ store, settled }: { store: DocsStore; settled: Settled }) {
  const page = useSyncExternalStore(store.subscribe, () => store.page);
  return page ? <Surface store={store} page={page} settled={settled} /> : null;
}
