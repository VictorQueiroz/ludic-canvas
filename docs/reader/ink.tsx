import { useLayoutEffect, type ReactNode } from 'react';
import { createUI, Text, View, type AtlasJson } from 'ludic-canvas';
import display from '../../examples/kestrel-survey/src/ui/fonts/generated/display.json';
import displayAtlas from '../../examples/kestrel-survey/src/ui/fonts/generated/display.png';
import mono from '../../examples/kestrel-survey/src/telemetry/fonts/generated/telemetry.json';
import monoAtlas from '../../examples/kestrel-survey/src/telemetry/fonts/generated/telemetry.png';
import { present } from '../../src/present.ts';

const fonts = [
  { name: 'display', metrics: display as AtlasJson, atlas: displayAtlas },
  { name: 'mono', metrics: mono as AtlasJson, atlas: monoAtlas },
];
const advances = fonts.map((font) => new Map(font.metrics.glyphs.map((g) => [g.unicode, g.advance])));
const candidates =
  'header nav a, aside a, main :is(h1,h2,h3,h4,p,th,td,li), .learning-path a, .code-block pre > code, footer > span';
const limit = 2048;

// The browser owns line breaks, selection and anchor hit areas. Use its measured
// word origins so the MSDF runs coincide with the accessible source at any zoom.
function paragraph(element: HTMLElement, top: number) {
  const box = element.getBoundingClientRect();
  const width = Math.ceil(box.width),
    height = Math.ceil(box.height);
  if (!width || !height || width > limit || height > limit) return;
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  const words: ReactNode[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = present(node.parentElement, 'parentElement');
    const css = getComputedStyle(parent);
    const face = css.fontFamily.startsWith('ReaderMono') ? 1 : 0;
    if (!css.fontFamily.startsWith('Reader')) return;
    const font = present(fonts[face], 'reader font');
    const size = parseFloat(css.fontSize);
    for (const match of (node.textContent ?? '').matchAll(/\S+/gu)) {
      const word = css.textTransform === 'uppercase' ? match[0].toUpperCase() : match[0];
      let advance = 0;
      for (const char of word) {
        const step = present(advances[face], 'reader advances').get(present(char.codePointAt(0), 'code point'));
        if (step === undefined) return;
        advance += step;
      }
      range.setStart(node, match.index);
      range.setEnd(node, match.index + match[0].length);
      const rects = range.getClientRects();
      if (rects.length !== 1) return;
      const rect = present(rects[0], 'word rect');
      if (!rect.width) continue;
      const x = rect.left - box.left - element.clientLeft;
      const y = rect.top - box.top - element.clientTop;
      words.push(
        <Text
          key={words.length}
          style={{
            position: 'absolute',
            left: x,
            top: y,
            width: rect.width + size * 2,
            height: rect.height,
            fontFamily: font.name,
            fontSize: size,
            lineHeight: rect.height / (font.metrics.metrics.lineHeight * size),
            fontKerning: 'none',
            letterSpacing: (rect.width / size - advance) / word.length,
            color: css.color,
            weight: face === 1 ? 0 : Math.min(0.045, (Number(css.fontWeight) - 530) / 4000),
          }}
        >
          {word}
        </Text>,
      );
    }
  }
  if (!words.length) return;
  return {
    element,
    width,
    height,
    top,
    content: (
      <View key={top} style={{ position: 'absolute', left: 0, top, width, height, overflow: 'hidden' }}>
        {words}
      </View>
    ),
  };
}
type Tile = NonNullable<ReturnType<typeof paragraph>>;

function Sheet({ tiles, ready }: { tiles: Tile[]; ready: () => void }) {
  useLayoutEffect(ready, [ready]);
  return <>{tiles.map((tile) => tile.content)}</>;
}

// Share a single drawing buffer across the entire reference. Only nearby blocks
// keep pixels; no frame loop or WebGL context per example or paragraph.
export async function installReader(signal: AbortSignal) {
  const host = document.createElement('div');
  host.inert = true;
  host.className = 'reader-press';
  const canvas = document.createElement('canvas');
  const mirror = document.createElement('div');
  host.append(canvas, mirror);
  document.body.append(host);
  let stopped = false;
  let ui: Awaited<ReturnType<typeof createUI>> | undefined;
  let request = 0;
  let busy = false;
  const active = new Set<HTMLElement>();
  const pending = new Set<HTMLElement>();
  const copies = new Map<HTMLElement, HTMLCanvasElement>();
  const reset = (element: HTMLElement) => {
    copies.get(element)?.remove();
    copies.delete(element);
    delete element.dataset.ink;
    pending.delete(element);
  };
  function invalidate(el: HTMLElement) {
    if (!active.has(el)) return;
    reset(el);
    pending.add(el);
    schedule();
  }
  const resize = new ResizeObserver((entries) => {
    for (const entry of entries) invalidate(entry.target as HTMLElement);
  });
  const changes = new Map<HTMLElement, MutationObserver>();
  function observe(el: HTMLElement) {
    active.add(el);
    resize.observe(el);
    const observer = new MutationObserver((records) => {
      // Ignore only our snapshot insertions/removals, not textContent replacements.
      if (
        records.some(
          (r) =>
            r.type === 'characterData' ||
            [...r.addedNodes, ...r.removedNodes].some(
              (node) => !(node instanceof HTMLCanvasElement && node.classList.contains('reader-ink')),
            ),
        )
      )
        invalidate(el);
    });
    observer.observe(el, { characterData: true, childList: true, subtree: true });
    changes.set(el, observer);
  }
  function forget(el: HTMLElement) {
    changes.get(el)?.disconnect();
    changes.delete(el);
    resize.unobserve(el);
    active.delete(el);
    reset(el);
  }
  const viewport = new IntersectionObserver(
    (entries) => {
      if (stopped) return;
      for (const entry of entries) {
        const el = entry.target as HTMLElement;
        if (entry.isIntersecting) {
          if (!active.has(el)) observe(el);
        } else {
          forget(el);
        }
      }
    },
    { rootMargin: '240px' },
  );
  function stop() {
    stopped = true;
    signal.removeEventListener('abort', dispose);
    viewport.disconnect();
    resize.disconnect();
    cancelAnimationFrame(request);
    for (const el of active) forget(el);
    active.clear();
    host.remove();
  }

  function dispose() {
    if (stopped) return;
    stop();
    ui?.destroy();
  }
  function scheduleFrame() {
    request = requestAnimationFrame(() => {
      request = 0;
      const tiles: Tile[] = [];
      let height = 0,
        width = 0;
      for (const el of pending) {
        if (height && height + Math.ceil(el.getBoundingClientRect().height) > limit) break;
        pending.delete(el);
        const tile = paragraph(el, height);
        if (!tile) continue;
        height += tile.height;
        width = Math.max(width, tile.width);
        tiles.push(tile);
      }
      if (!tiles.length) return;
      busy = true;
      canvas.style.width = width + 'px';
      canvas.style.height = height + 'px';
      ui?.render(
        <Sheet
          tiles={tiles}
          ready={() => {
            if (stopped) return;
            request = requestAnimationFrame(() => {
              request = 0;
              try {
                if (!ui || stopped) return;
                const frame = ui.frame();
                if (frame.contextLost || !frame.drawCalls) return dispose();
                for (const { element, top, width, height } of tiles) {
                  if (!active.has(element) || pending.has(element)) continue;
                  const copy = document.createElement('canvas');
                  copy.className = 'reader-ink';
                  copy.setAttribute('aria-hidden', 'true');
                  copy.width = Math.round(width * frame.dpr);
                  copy.height = Math.round(height * frame.dpr);
                  const context = copy.getContext('2d');
                  if (!context) continue;
                  context.drawImage(
                    canvas,
                    0,
                    Math.round(top * frame.dpr),
                    copy.width,
                    copy.height,
                    0,
                    0,
                    copy.width,
                    copy.height,
                  );
                  copies.set(element, copy);
                  element.append(copy);
                  element.dataset.ink = '';
                }
                busy = false;
                schedule();
              } catch {
                dispose();
              }
            });
          }}
        />,
      );
    });
  }
  signal.addEventListener('abort', dispose, { once: true });
  try {
    ui = await createUI({
      canvas,
      signal,
      accessibilityContainer: mirror,
      fonts,
      autoStart: false,
      scrollMode: 'canvas',
      onError: () => queueMicrotask(dispose),
    });
    await Promise.all([document.fonts.load('16px Reader'), document.fonts.load('14px ReaderMono')]);
    if (stopped) return;
    for (const el of document.querySelectorAll<HTMLElement>(candidates)) {
      if (
        !el.querySelector('canvas,button,input,select,svg,img,ul,ol,p,pre') &&
        !el.closest('[aria-live], [role=status],.visually-hidden')
      )
        viewport.observe(el);
    }
    return;
  } catch (error) {
    dispose();
    throw error;
  }
  function schedule() {
    if (!busy && !stopped && !request && pending.size) scheduleFrame();
  }
}
