type Surface = Awaited<ReturnType<(typeof import('./surface.tsx'))['mountSurface']>>;

const root = document.documentElement;
let surface: Surface | undefined;
let paused = false;
let settle: () => void = () => {};
const settled = new Promise<void>((resolve) => {
  settle = resolve;
});

/**
 * Resolves once the page has its final layout, or after a few seconds regardless. A demo that starts
 * sooner competes for the GPU with the page's own first paint.
 */
export const docsShown = () => Promise.race([settled, new Promise<void>((resolve) => setTimeout(resolve, 4000))]);

/** The benchmark must not share its measurement window with the documentation's own rendering. */
export function pauseDocs() {
  paused = true;
  surface?.pause();
}
export function resumeDocs() {
  paused = false;
  surface?.resume();
}

export async function startDocs() {
  // Forced colors belong to the browser; the page's own elements honor them.
  if (matchMedia('(forced-colors: active)').matches) {
    settle();
    return;
  }
  const lifetime = new AbortController();
  window.addEventListener(
    'pagehide',
    (event) => {
      if (event.persisted) return;
      lifetime.abort();
      surface = undefined;
    },
    { signal: lifetime.signal },
  );
  try {
    const { mountSurface } = await import('./surface.tsx');
    if (lifetime.signal.aborted) return;
    surface = await mountSurface(lifetime.signal, settle);
    if (paused) surface.pause();
  } catch (error) {
    if (lifetime.signal.aborted) return;
    lifetime.abort();
    root.classList.add('unpainted');
    settle();
    console.warn('The canvas documentation is unavailable; showing the page itself.', error);
  }
}
