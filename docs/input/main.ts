import { mountMapSidebar } from '../../examples/input-routing/main.tsx';
import { present } from '../../src/present.ts';
const cleanup: (() => void)[] = [];
for (const mode of ['ui', 'external'] as const) {
  const stage = present(document.querySelector<HTMLElement>(`#map-${mode}`), 'map stage');
  const status = present(document.querySelector<HTMLOutputElement>(`#zoom-${mode}`), 'zoom status');
  try {
    cleanup.push(await mountMapSidebar(stage, mode, status));
  } catch (error) {
    status.value = `Unable to start: ${String(error)}`;
  }
}
window.addEventListener('pagehide', () => cleanup.forEach((dispose) => dispose()), { once: true });
