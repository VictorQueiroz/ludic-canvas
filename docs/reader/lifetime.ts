// The benchmark must not share its measurement window with document painting.
let lifetime: AbortController | undefined;

export function pauseReader() {
  lifetime?.abort();
  lifetime = undefined;
}

export function startReader() {
  if (lifetime || new URLSearchParams(location.search).has('embed')) return;
  const { signal } = (lifetime = new AbortController());
  void import('./ink.tsx')
    .then(({ installReader }) => {
      if (!signal.aborted) return installReader(signal);
    })
    .catch(() => {
      // Unsupported services or missing assets leave the semantic page intact.
    });
}

window.addEventListener('pagehide', (event) => {
  if (!event.persisted) pauseReader();
});
import.meta.hot?.dispose(pauseReader);
