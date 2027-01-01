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

/**
 * Where the page shows a canvas, and how. No event says that an element moved, so an interface with elements
 * over its canvas compares this between frames.
 */
export function surfacePlacement(canvas: HTMLCanvasElement) {
  const { x, y, width, height } = canvas.getBoundingClientRect();
  const parent = canvas.offsetParent?.getBoundingClientRect();
  const css = getComputedStyle(canvas);
  const { zIndex, opacity, visibility, borderRadius, transform, transformOrigin, translate, rotate, scale } = css;
  // The content area can move inside a canvas that keeps its size.
  const { borderLeftWidth, borderTopWidth, borderRightWidth, borderBottomWidth } = css;
  const { paddingLeft, paddingTop, paddingRight, paddingBottom, boxSizing } = css;
  return [
    ...[x - (parent?.x ?? 0), y - (parent?.y ?? 0), width, height, canvas.offsetLeft, canvas.offsetTop],
    ...[zIndex, opacity, visibility, borderRadius, transform, transformOrigin, translate, rotate, scale],
    ...[borderLeftWidth, borderTopWidth, borderRightWidth, borderBottomWidth],
    ...[paddingLeft, paddingTop, paddingRight, paddingBottom, boxSizing],
  ].join();
}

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
  // Editors and the compositor's canvas lie over this one, so its borders and its place in the parent matter too.
  const sizes = new ResizeObserver(changed);
  sizes.observe(canvas);
  if (canvas.parentElement) sizes.observe(canvas.parentElement);
  const edges = new ResizeObserver(changed);
  edges.observe(canvas, { box: 'border-box' });
  signal.addEventListener(
    'abort',
    () => {
      sizes.disconnect();
      edges.disconnect();
    },
    { once: true },
  );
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
