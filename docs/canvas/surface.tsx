import { createUI, type UIRoot } from 'ludic-canvas';
import { fonts } from './fonts.ts';
import { asideWidth, DocsPage, type Settled } from './page.tsx';
import { forget, read } from './source.ts';
import { DocsStore } from './store.ts';

const root = document.documentElement;
const watched = ['hidden', 'class', 'disabled', 'open', 'aria-pressed', 'aria-current', 'src'];
/** Native table roles are lost once their elements are positioned as blocks. */
const roles = { table: 'table', 'thead,tbody': 'rowgroup', tr: 'row', td: 'cell', th: 'columnheader' };

/**
 * Lays out and paints the page with Ludic Canvas. The page's own elements stay in place, transparent, for
 * links, controls, text selection, find-in-page, scrolling and assistive technology.
 */
export async function mountSurface(signal: AbortSignal) {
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
  let left = 0;
  let quiet = 0;
  let laidOut = 0;
  let height = 0;
  let shown = false;
  let paused = false;
  const wake = () => {
    quiet = 0;
    // Boxes are reported after the frame that lays them out, and wake the next one if they moved.
    left = 4;
    if (!frame && ui && !signal.aborted) frame = requestAnimationFrame(draw);
  };
  const store = new DocsStore(wake);
  const draw = (now: number) => {
    frame = 0;
    if (!ui || signal.aborted) return;
    ui.frame(now);
    // Boxes arrive after a frame and can change the next one. Show the page once it holds still, or
    // soon enough when a live example keeps it moving.
    if (!shown && height > 0) {
      laidOut ||= performance.now();
      if (++quiet > 3 || performance.now() - laidOut > 400) reveal();
    }
    if (--left > 0) frame = requestAnimationFrame(draw);
  };
  const reveal = () => {
    shown = true;
    root.classList.add('painted');
    const target = location.hash && document.getElementById(decodeURIComponent(location.hash.slice(1)));
    if (target) target.scrollIntoView({ behavior: 'instant' });
    scrolled();
  };

  let header = 0;
  const settled: Settled = (page) => {
    header = page.header;
    height = page.height;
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
      island.style.clipPath = covered > 0 ? `inset(${covered}px 0 0 0)` : '';
    }
  };

  const observer = new MutationObserver((records) => {
    let changed = false;
    for (const { target } of records) {
      const element = target instanceof Element ? target : target.parentElement;
      if (!element || element === document.body || element.closest('[data-box=island]:not([hidden])') !== null) {
        if (!element?.matches('[data-box=island]')) continue;
      }
      forget(target);
      changed = true;
    }
    if (!changed || waiting) return;
    // A counter can change every frame. Follow it at a readable rate.
    waiting = setTimeout(refresh, Math.max(0, refreshed + 150 - performance.now()));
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
    clearColor: '#101213',
    fonts,
    textSelection: false,
    signal,
    // Without a context the page's own elements are the documentation.
    onContextLost() {
      shown = false;
      laidOut = 0;
      root.classList.remove('painted');
      ui?.render(null);
      wake();
    },
    onContextRestored: mount,
  });
  signal.addEventListener('abort', () => {
    cancelAnimationFrame(frame);
    clearTimeout(waiting);
    observer.disconnect();
    root.classList.remove('painted');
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
  addEventListener('scroll', scrolled, listen);
  aside?.addEventListener('scroll', scrolled, listen);
  new ResizeObserver(refresh).observe(root);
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
    if (id) ui.preloadImages([id]).then(wake, wake);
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
