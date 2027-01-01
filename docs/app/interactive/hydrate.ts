import type { ReactNode } from 'react';
import { hydrateRoot } from 'react-dom/client';
import { present } from '../../../src/present.ts';

/**
 * Takes over a part of the page that the build rendered from the same component. Leaving the page
 * unmounts it, unless the browser keeps the page to come back to.
 *
 * Text beside an element needs an element of its own in these components: the painter gives loose text
 * one (see `docs/canvas/source.ts`), and React expects the nodes it rendered.
 */
export function hydrate(selector: string, part: ReactNode) {
  const root = hydrateRoot(present(document.querySelector(selector), selector), part);
  const leave = (event: PageTransitionEvent) => {
    if (event.persisted) return;
    window.removeEventListener('pagehide', leave);
    root.unmount();
  };
  window.addEventListener('pagehide', leave);
}
