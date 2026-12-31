type Surface = Awaited<ReturnType<(typeof import('./surface.tsx'))['mountSurface']>>;

const root = document.documentElement;
let surface: Surface | undefined;
let paused = false;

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
  if (matchMedia('(forced-colors: active)').matches) return;
  const lifetime = new AbortController();
  try {
    const { mountSurface } = await import('./surface.tsx');
    surface = await mountSurface(lifetime.signal);
    if (paused) surface.pause();
  } catch (error) {
    lifetime.abort();
    root.classList.add('unpainted');
    console.warn('The canvas documentation is unavailable; showing the page itself.', error);
  }
}
