import { overscrollFor, RUBBER_BAND, springAt, stretchFor } from '../scroll.ts';

/** Opt-in feedback over a browser scrollport. Only the tiled plane moves:
 * neither browser geometry nor logical scroll commands include the stretch. */
export function nativeEdge(view: HTMLElement, plane: HTMLElement, enabled: () => boolean) {
  const events = new AbortController();
  const passive = { signal: events.signal, passive: true };
  const active = { signal: events.signal, passive: false };
  let offset = 0,
    timer = 0,
    frame = 0;
  let finger: { y: number; claimed: boolean } | undefined;
  const show = (value: number) => {
    if (value === offset) return;
    offset = value;
    plane.style.transform = value ? `translate3d(0,${-value}px,0)` : '';
  };
  const hold = () => {
    clearTimeout(timer);
    cancelAnimationFrame(frame);
  };
  const reset = () => {
    hold();
    finger = undefined;
    show(0);
  };
  // Native wheel momentum, keyboard navigation, focus or a scrollbar drag
  // may move the viewport between two cancelable input events.
  const current = () => {
    if (
      offset &&
      (!enabled() || (offset < 0 ? view.scrollTop > 0 : view.scrollTop + view.clientHeight < view.scrollHeight - 0.5))
    ) {
      hold();
      show(0);
    }
    return offset;
  };
  const release = () => {
    hold();
    const from = current();
    if (!from) return;
    const start = performance.now();
    const tick = (now: number) => {
      if (!current()) return;
      const y = springAt(from, 0, Math.max(0, now - start) / 1000);
      if (Math.abs(y) < RUBBER_BAND.restPx) show(0);
      else {
        show(y);
        frame = requestAnimationFrame(tick);
      }
    };
    frame = requestAnimationFrame(tick);
  };
  function pull(event: Event, delta: number, claimed = false) {
    if (!event.cancelable || event.defaultPrevented || !Number.isFinite(delta) || !delta || !enabled()) return false;
    const extent = view.clientHeight;
    const max = view.scrollHeight - extent;
    if (extent <= 0 || max <= 0) return false;
    const pos = Math.max(0, Math.min(max, view.scrollTop));
    const stretch = current();
    if (!claimed && !stretch && pos + delta >= 0 && pos + delta <= max) return false;
    // Repay the undamped pull before putting any remainder into scrollTop.
    // An inward reversal can cross the opposite boundary in one event.
    const raw = pos + delta + overscrollFor(stretch, extent);
    const next = Math.max(0, Math.min(max, raw));
    event.preventDefault();
    hold();
    if (next !== pos) view.scrollTop = next;
    show(Math.abs(raw - next) < 1e-8 ? 0 : stretchFor(raw - next, extent));
    return true;
  }
  view.addEventListener(
    'wheel',
    (e) => {
      if (e.ctrlKey || e.metaKey || e.shiftKey || finger !== undefined) return;
      const mode = e.deltaMode;
      const factor = mode === 1 ? 16 : mode === 2 ? view.clientHeight : 1;
      if (pull(e, e.deltaY * factor) && offset) timer = window.setTimeout(release, 85);
    },
    active,
  );
  view.addEventListener(
    'touchstart',
    (e) => {
      const touch = e.touches[0];
      if (
        !touch ||
        e.touches.length !== 1 ||
        !enabled() ||
        !document.getSelection()?.isCollapsed ||
        (e.target instanceof Element && e.target.closest('[data-ludic-selection-handle]'))
      ) {
        reset();
        return;
      }
      finger = { y: touch.clientY, claimed: false };
      hold();
    },
    passive,
  );
  view.addEventListener(
    'touchmove',
    (e) => {
      if (finger === undefined) return;
      const touch = e.touches[0];
      if (!touch || e.touches.length !== 1 || !document.getSelection()?.isCollapsed) {
        reset();
        return;
      }
      const next = touch.clientY;
      const delta = finger.y - next;
      finger.y = next;
      // Canceling the first move gives up the browser pan for this whole
      // touch. Keep applying its deltas if the user reverses into range.
      if (pull(e, delta, finger.claimed)) finger.claimed = true;
    },
    active,
  );
  const end = () => {
    if (finger === undefined) return;
    finger = undefined;
    release();
  };
  view.addEventListener('touchend', end, passive);
  view.addEventListener('touchcancel', end, passive);
  view.addEventListener('scroll', current, passive);
  view.addEventListener(
    'click',
    (event) => {
      // Don't activate a control sliding under a pointer. Keyboard and
      // assistive activation use a zero click count and remain available.
      if (event.detail && current()) {
        event.preventDefault();
        event.stopPropagation();
      }
    },
    { ...active, capture: true },
  );
  return {
    current,
    reset,
    dispose() {
      events.abort();
      reset();
    },
  };
}
