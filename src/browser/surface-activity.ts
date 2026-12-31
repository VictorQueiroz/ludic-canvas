/** Input a root answers by painting. Listening during capture covers its editors, controls and native scrollers. */
const inputs = [
  'pointerdown',
  'pointermove',
  'pointerup',
  'pointercancel',
  'pointerover',
  'pointerleave',
  'lostpointercapture',
  'wheel',
  'touchmove',
  'scroll',
  'keydown',
  'input',
  'compositionupdate',
  'focusin',
  'focusout',
  'click',
  'contextmenu',
];

/** Calls `changed` when input, focus, selection or the canvas's size could change what a root shows. */
export function watchSurface(
  canvas: HTMLCanvasElement,
  overlay: HTMLElement,
  changed: () => void,
  signal: AbortSignal,
) {
  const options = { capture: true, passive: true, signal };
  for (const type of inputs) for (const target of [canvas, overlay]) target.addEventListener(type, changed, options);
  // A press, focus or selection elsewhere on the page ends the root's own.
  for (const type of ['pointerdown', 'focusin', 'selectionchange', 'visibilitychange'])
    document.addEventListener(type, changed, options);
  window.addEventListener('blur', changed, options);
  const sizes = new ResizeObserver(changed);
  sizes.observe(canvas);
  signal.addEventListener('abort', () => sizes.disconnect(), { once: true });
  // Zoom and moving to another display change the backing scale without resizing the canvas.
  const density = () => {
    const media = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
    media.addEventListener(
      'change',
      () => {
        changed();
        density();
      },
      { once: true, signal },
    );
  };
  density();
}
