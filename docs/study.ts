import { createMotionCompositor, type MotionScene, type MotionCompositor } from 'ludic-canvas';

const count = 256;
const period = 15000;
const tau = Math.PI * 2;
const { sin, cos } = Math;

// Each slat has the same retained geometry. The sculpture changes topology by
// moving, rotating and stretching the slats, never rebuilding the scene.
function poses(t: number) {
  const a = t * tau;
  const radius = 175 + 36 * cos(3 * a + 0.4);
  const orbit = {
    translateX: 1.18 * radius * cos(a),
    translateY: radius * sin(a),
    rotation: a + 0.65 + 0.68 * sin(3 * a),
    scaleX: 1 + 0.55 * cos(3 * a),
    scaleY: 1,
  };
  const wave = {
    translateX: 530 * (t - 0.5),
    translateY: 89 * sin(2 * a + 0.25),
    rotation: Math.PI / 2 + 0.8 * cos(2 * a),
    scaleX: 1.4 + 0.75 * sin(3 * a + 0.6),
    scaleY: 1,
  };
  const knot = {
    translateX: 84 * (sin(a) + 2 * sin(2 * a)),
    translateY: 82 * (cos(a) - 2 * cos(2 * a)),
    rotation: 3 * a + 0.7,
    scaleX: 0.8 + 0.55 * sin(3 * a),
    scaleY: 0.8,
  };
  const home = { ...orbit };
  return [orbit, wave, knot, home] as const;
}

export function sculpture() {
  const layers = Array.from({ length: count }, (_, id) => {
    const angle = (tau * id) / count;
    return {
      id,
      x: 384,
      y: 336,
      width: 124,
      height: 2.3,
      cornerRadius: 1.15,
      background: `hsl(${118 + 44 * sin(angle + 0.5)},80%,${68 + 13 * cos(angle * 3)}%)`,
      opacity: 0.72 + 0.27 * sin(3 * angle + 0.15),
    };
  });
  const tracks = layers.map(({ id }) => {
    const states = poses(id / count);
    // Sweep the transition across the surface; every slat arrives before
    // the next labelled pose. A rectangle is invariant under half turns.
    const lag = 0.055 * (1 + sin((tau * id) / count));
    const frames = states.map((state, i) => {
      const previous = states[i - 1];
      if (previous) state.rotation += Math.PI * Math.round((previous.rotation - state.rotation) / Math.PI);
      return { offset: i / 3, value: state, curve: { cubicBezier: [0.22, 0.05, 0.25, 1] as const } };
    });
    const holds = frames.flatMap((frame, i) =>
      i === 3 ? [frame] : [frame, { ...frame, offset: frame.offset + 0.033 + lag }],
    );
    return {
      layer: id,
      property: 'transform' as const,
      from: states[0],
      to: states[3],
      spec: { type: 'keyframes' as const, duration: period, frames: holds },
    };
  });
  return { width: 768, height: 672, layers, timeline: { type: 'step', tracks }, loop: true } satisfies MotionScene;
}

// The packed-consumer test copies this module, so it imports only the package.
function required<T>(found: T | null, name: string): T {
  if (found === null) throw new Error(`Missing ${name}`);
  return found;
}

export function mountStudy() {
  const root = required(document.querySelector<HTMLElement>('.motion-study'), '.motion-study');
  let canvas = required(root.querySelector('canvas'), 'canvas');
  const toggle = required(root.querySelector<HTMLButtonElement>('[data-play]'), '[data-play]');
  const preference = matchMedia('(prefers-reduced-motion: reduce)');
  let playing = !preference.matches;
  let visible = false;
  const events = new AbortController();
  const { signal } = events;
  let motion: MotionCompositor | undefined;
  function sync() {
    if (playing && visible && !document.hidden) motion?.play();
    else motion?.pause();
    toggle.textContent = playing ? 'Pause motion' : 'Play motion';
  }
  function size() {
    const { width, height } = canvas.getBoundingClientRect();
    if (width && height) motion?.resize(width, height, Math.min(2, devicePixelRatio));
  }
  const resize = new ResizeObserver(size);
  const viewport = new IntersectionObserver(([entry]) => {
    visible = Boolean(entry?.isIntersecting);
    sync();
  });
  function dispose() {
    events.abort();
    viewport.disconnect();
    resize.disconnect();
    motion?.destroy();
    root.hidden = true;
  }
  try {
    // Explicit Play is allowed under reduced motion; autoplay is not.
    motion = createMotionCompositor(canvas, sculpture(), {
      autoplay: false,
      reducedMotion: false,
      recoverCanvas(previous) {
        resize.unobserve(previous);
        viewport.unobserve(previous);
        canvas = previous.cloneNode(false) as HTMLCanvasElement;
        previous.replaceWith(canvas);
        resize.observe(canvas);
        viewport.observe(canvas);
        return canvas;
      },
      onError: dispose,
    });
    if (signal.aborted) return; // Local setup can call onError before the factory returns.
    root.hidden = false;
    size();
    sync();
    resize.observe(canvas);
    viewport.observe(canvas);
    toggle.addEventListener(
      'click',
      () => {
        playing = !playing;
        sync();
      },
      { signal },
    );
    root.querySelectorAll<HTMLButtonElement>('[data-pose]').forEach((button) => {
      button.addEventListener(
        'click',
        () => {
          playing = false;
          sync();
          motion?.seek((Number(button.dataset.pose) * period) / 3);
        },
        { signal },
      );
    });
    preference.addEventListener(
      'change',
      () => {
        if (preference.matches) {
          playing = false;
          sync();
        }
      },
      { signal },
    );
    document.addEventListener('visibilitychange', sync, { signal });
    window.addEventListener(
      'pagehide',
      (event) => {
        if (!event.persisted) dispose();
      },
      { signal },
    );
    import.meta.hot?.dispose(dispose);
  } catch {
    dispose();
  }
}
