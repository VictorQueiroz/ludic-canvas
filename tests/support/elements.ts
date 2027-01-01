/**
 * Versions up to 0.18 put an element behind each control, and do not answer `ludic-controls`. The published version
 * can be one of those, so answer for it. This adds nothing for later versions, which have no such elements.
 */
export const answerForElements = () =>
  document.addEventListener(
    'ludic-controls',
    (event) => {
      const canvas = event.target;
      if (!(event instanceof CustomEvent) || !Array.isArray(event.detail) || !(canvas instanceof HTMLCanvasElement))
        return;
      // A world's own canvas can lie beside the interface's, and scrolled tiles inside it. One of them is enough.
      const canvases = [...document.querySelectorAll('canvas')];
      if (canvas !== canvases.find((other) => other.parentElement?.contains(canvas))) return;
      const from = canvas.getBoundingClientRect();
      const answers: unknown[] = event.detail;
      for (const button of canvas.parentElement?.querySelectorAll<HTMLButtonElement>('button') ?? []) {
        const { x, y, width, height } = button.getBoundingClientRect();
        const { disabled } = button;
        const label = button.ariaLabel ?? button.textContent;
        const focused = document.activeElement === button;
        const hidden = button.closest('[inert], [hidden], [aria-hidden="true"]') !== null || !button.checkVisibility();
        const focus = () => button.focus();
        const box = { x: x - from.x, y: y - from.y, width, height };
        answers.push({
          role: button.getAttribute('role') ?? 'button',
          label,
          ...box,
          focused,
          disabled,
          hidden,
          focus,
        });
      }
    },
    { capture: true },
  );
