import { createUI, type UIRoot } from 'ludic-canvas';
import { fonts } from './fonts.ts';
import { palette } from './look.ts';
import { asideWidth, DocsPage, type Settled } from './page.tsx';
import { forget, forgetAll, read } from './source.ts';
import { DocsStore } from './store.ts';

const root = document.documentElement;
const watched = ['hidden', 'class', 'disabled', 'open', 'aria-pressed', 'aria-current', 'src'];
/** Native table roles are lost once their elements are positioned as blocks. */
const roles = { table: 'table', 'thead,tbody': 'rowgroup', tr: 'row', td: 'cell', th: 'columnheader' };

/**
 * Lays out and paints the page with Ludic Canvas. The page's own elements stay in place, transparent, for
 * links, controls, text selection, find-in-page, scrolling and assistive technology.
 */
export async function mountSurface(signal: AbortSignal, onShown: () => void) {
  const canvas = document.createElement('canvas');
  canvas.id = 'docs-surface';
  canvas.setAttribute('aria-hidden', 'true');
  const overlay = document.createElement('div');
  overlay.hidden = true;
  document.body.prepend(canvas, overlay);
  signal.addEventListener('abort', () => {
    canvas.remove();
    overlay.remove();
  });

  let ui: UIRoot | undefined;
  let frame = 0;
  let settleFrame = 0;
  let resizeFrame = 0;
  let quiet = 0;
  let laidOut = 0;
  let height = 0;
  let shown = false;
  let paused = false;
  const store = new DocsStore();
  // The page's own text must have the painted text's widths as soon as it is laid over it.
  let matched = false;
  Promise.all(['Reader', 'ReaderMono'].map((name) => document.fonts.load(`16px ${name}`)))
    .catch((error: unknown) => console.warn('Documentation text may be selected slightly off its painting.', error))
    .finally(() => {
      matched = true;
    });
  const wake = () => {
    quiet = 0;
    if (!signal.aborted) frame ||= requestAnimationFrame(draw);
  };
  const draw = (now: number) => {
    frame = 0;
    if (!ui || signal.aborted) return;
    if (!shown || ui.frames?.needed()) ui.frame(now);
    // Boxes arrive after a frame and can change the next one. Show the page once it holds still, or
    // soon enough when a live example keeps it moving.
    if (!shown && matched && height > 0) {
      if (++quiet > 3 || performance.now() - laidOut > 400) reveal();
    }
    if (!shown) frame ||= requestAnimationFrame(draw);
    else if (!frame && !waiting) settle();
  };
  // Boxes are reported after the frame that lays them out, and ask for the next one if they moved.
  const settle = () => {
    settleFrame ||= requestAnimationFrame(() => {
      settleFrame = 0;
      if (!frame && !waiting && !ui?.frames?.needed()) root.removeAttribute('data-stale');
    });
  };
  const nativeHeader = () => document.querySelector('body > header')?.getBoundingClientRect().bottom ?? 0;
  const reveal = () => {
    shown = true;
    // A page scrolled before its first paint keeps what was below the header in place.
    const covered = nativeHeader();
    const held = scrollY > 0 ? document.elementFromPoint(root.clientWidth / 2, covered + 14) : null;
    const before = (held?.getBoundingClientRect().top ?? 0) - covered;
    store.show();
    root.classList.add('painted');
    const target = location.hash && document.getElementById(decodeURIComponent(location.hash.slice(1)));
    if (target) target.scrollIntoView({ behavior: 'instant' });
    else if (held) scrollBy({ top: held.getBoundingClientRect().top - header - before, behavior: 'instant' });
    scrolled();
    onShown();
  };

  let header = 0;
  const settled: Settled = (page) => {
    header = page.header;
    height = page.height;
    if (height > 0) laidOut ||= performance.now();
    root.style.setProperty('--docs-header', `${page.header}px`);
    root.style.setProperty('--docs-height', `${page.height}px`);
    root.style.setProperty('--docs-aside', `${asideWidth}px`);
    root.toggleAttribute('data-beside', page.beside);
    scrolled();
  };
  const aside = document.querySelector<HTMLElement>('aside');
  const scrolled = () => {
    store.scrollTo({ page: scrollY, aside: aside?.scrollTop ?? 0 });
    // Native text fields and other renderers' canvases are above this one. Keep them out from under the header.
    for (const island of document.querySelectorAll<HTMLElement>(
      ':is([data-box=island],[data-box=entry],[data-box=area])',
    )) {
      const covered = header - island.getBoundingClientRect().top;
      store.style(island, 'clip', [['clip-path', covered > 0 ? `inset(${covered}px 0 0 0)` : '']]);
    }
  };

  const observer = new MutationObserver((records) => {
    let changed = false;
    for (const { target, type } of records) {
      // An embedded page drops its surroundings once its own script marks the body.
      if (type === 'attributes' && target === document.body) {
        forgetAll();
        changed = true;
        continue;
      }
      const element = target instanceof Element ? target : target.parentElement;
      if (!element || element === document.body || element.closest('[data-box=island]:not([hidden])') !== null) {
        if (!element?.matches('[data-box=island]')) continue;
      }
      forget(target);
      changed = true;
    }
    if (!changed) return;
    // Boxes can still move until this change has been laid out.
    root.toggleAttribute('data-stale', true);
    if (waiting) return;
    // A counter can change every frame. Follow it at a readable rate.
    waiting = setTimeout(refresh, Math.max(0, refreshed + 300 - performance.now()));
  });
  const part = (selector: string) => {
    const element = document.querySelector<HTMLElement>(`body > ${selector}, .document-layout > ${selector}`);
    return element ? read(element) : undefined;
  };
  let refreshed = 0;
  let waiting: ReturnType<typeof setTimeout> | undefined;
  const refresh = () => {
    clearTimeout(waiting);
    waiting = undefined;
    refreshed = performance.now();
    if (paused || signal.aborted) return;
    for (const [selector, role] of Object.entries(roles))
      for (const element of document.querySelectorAll(`main ${selector.replace(',', ', main ')}`))
        if (!element.hasAttribute('role')) element.setAttribute('role', role);
    store.page = {
      header: part('header'),
      aside: part('aside'),
      main: part('main'),
      footer: part('footer'),
      width: root.clientWidth,
      height: innerHeight,
    };
    // Reading gives loose text its own elements, which is not a change to the page.
    observer.takeRecords();
    store.notify();
  };

  const mount = () => {
    ui?.render(<DocsPage store={store} settled={settled} />);
    refresh();
  };
  ui = await createUI({
    canvas,
    accessibilityContainer: overlay,
    autoStart: false,
    clearColor: palette.page,
    fonts,
    textSelection: false,
    signal,
    // Without a context the page's own elements are the documentation.
    onContextLost() {
      shown = false;
      laidOut = 0;
      root.classList.remove('painted');
      store.hide();
      ui?.render(null);
    },
    onContextRestored: mount,
  });
  signal.throwIfAborted();
  const resize = new ResizeObserver(() => {
    resizeFrame ||= requestAnimationFrame(() => {
      resizeFrame = 0;
      refresh();
    });
  });
  signal.addEventListener('abort', () => {
    cancelAnimationFrame(frame);
    cancelAnimationFrame(settleFrame);
    cancelAnimationFrame(resizeFrame);
    resize.disconnect();
    clearTimeout(waiting);
    observer.disconnect();
    root.classList.remove('painted');
    root.removeAttribute('data-stale');
  });
  canvas.style.removeProperty('touch-action');

  observer.observe(document.body, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: watched,
  });
  const listen = { signal, passive: true };
  // Paper has its own width, so the printed page keeps none of the canvas's layout.
  const printing = matchMedia('print');
  const print = (on: boolean) => {
    if (on) store.hide();
    else if (shown) store.show();
  };
  printing.addEventListener('change', ({ matches }) => print(matches), listen);
  addEventListener('beforeprint', () => print(true), listen);
  addEventListener('afterprint', () => print(false), listen);
  addEventListener('scroll', scrolled, listen);
  aside?.addEventListener('scroll', scrolled, listen);
  resize.observe(root);
  addEventListener('resize', refresh, listen);
  for (const type of ['input', 'change', 'reset', 'toggle'])
    document.addEventListener(
      type,
      ({ target }) => {
        if (!(target instanceof Element)) return;
        // A reset form restores its fields after the event.
        queueMicrotask(() => {
          for (const field of target.matches('form') ? target.querySelectorAll('input,select') : [target])
            forget(field);
          refresh();
        });
      },
      { signal, capture: true },
    );
  document.addEventListener(
    'pointerover',
    ({ target, pointerType }) => {
      const next = pointerType === 'touch' || !(target instanceof Element) ? undefined : target;
      if (next === store.hovered) return;
      store.hovered = next;
      store.notify();
    },
    listen,
  );
  for (const id of new Set([...document.images].map((image) => image.getAttribute('src'))))
    if (id) ui.preloadImages([id]).catch((error: unknown) => console.warn('A documentation image is missing.', error));
  ui.frames?.subscribe(wake);
  mount();

  return {
    /** Stops following page changes so a measurement has the main thread. Scrolling still draws. */
    pause() {
      paused = true;
    },
    resume() {
      paused = false;
      refresh();
    },
  };
}
