import { defaultMotion, type Color, type Transform } from '../motion/spec.ts';
import { createTimelineSampler, resolveTimeline, toLayer } from '../motion/timeline.ts';
import type { MotionLayer, MotionScene } from './motion-compositor.ts';

export type SceneCommand =
  | { type: 'play' | 'pause' | 'destroy' | 'suspend' | 'resume' | 'restore' }
  | { type: 'seek'; time: number }
  | ({ type: 'resize' } & import('./surface-sync.ts').Extent);
export interface StartScene {
  type: 'start';
  canvas: OffscreenCanvas;
  scene: MotionScene;
}

interface LayerState extends Omit<MotionLayer, 'background'> {
  background: string | Color;
  transform?: Transform;
  baseRotation?: number;
  translateX?: number;
  translateY?: number;
  scaleX?: number;
  scaleY?: number;
  anchorX?: number;
  anchorY?: number;
  path?: Path2D;
  radius?: number;
}

function cssColor([r, g, b, a]: Color) {
  if (a <= 0) return 'transparent';
  return `rgba(${(255 * r) / a},${(255 * g) / a},${(255 * b) / a},${a})`;
}

/** Keep geometry and timeline channel indexes resident on the drawing thread. */
export function presentScene(canvas: HTMLCanvasElement | OffscreenCanvas, scene: MotionScene) {
  const context = canvas.getContext('2d') as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
  if (!context) throw new Error('Could not acquire a motion canvas context');
  const timeline = resolveTimeline(scene.timeline);
  const sample = createTimelineSampler(timeline);
  const layers = new Map<number, LayerState>();
  for (const { rotation, ...layer } of scene.layers) layers.set(layer.id, { ...layer, baseRotation: rotation });
  const duration = timeline.duration;
  let time = 0,
    last = 0,
    frame: number | undefined;
  function draw() {
    const ctx = context!;
    const scale = Math.min(canvas.width / scene.width, canvas.height / scene.height);
    const ox = (canvas.width - scale * scene.width) / 2;
    const oy = (canvas.height - scale * scene.height) / 2;
    ctx.resetTransform();
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    sample(time, defaultMotion, (id, property, value, track) => {
      const layer = layers.get(id);
      if (layer) Reflect.set(layer, property, toLayer(value, track));
    });
    for (const layer of layers.values()) {
      const alpha = layer.opacity ?? 1;
      if (alpha <= 0) continue;
      const { x, y, width, height, transform } = layer;
      const rotation = layer.rotation ?? transform?.rotation ?? layer.baseRotation ?? 0;
      const c = Math.cos(rotation) * scale,
        s = Math.sin(rotation) * scale;
      const sx = layer.scaleX ?? transform?.scaleX ?? 1,
        sy = layer.scaleY ?? transform?.scaleY ?? 1;
      const tx = layer.translateX ?? transform?.translateX ?? 0;
      const ty = layer.translateY ?? transform?.translateY ?? 0;
      const ax = ((layer.anchorX ?? 0.5) - 0.5) * width,
        ay = ((layer.anchorY ?? 0.5) - 0.5) * height;
      ctx.setTransform(
        c * sx,
        s * sx,
        -s * sy,
        c * sy,
        ox + scale * (x + tx + ax) - c * sx * ax + s * sy * ay,
        oy + scale * (y + ty + ay) - s * sx * ax - c * sy * ay,
      );
      ctx.globalAlpha = Math.min(1, alpha);
      ctx.fillStyle = typeof layer.background === 'string' ? layer.background : cssColor(layer.background);
      const radius = Math.min(width / 2, height / 2, Math.max(0, layer.cornerRadius ?? 0));
      if (!radius) ctx.fillRect(-width / 2, -height / 2, width, height);
      else {
        if (!layer.path || layer.radius !== radius) {
          layer.path = new Path2D();
          layer.path.roundRect(-width / 2, -height / 2, width, height, radius);
          layer.radius = radius;
        }
        ctx.fill(layer.path);
      }
    }
  }
  let suspended = false,
    resume = false;
  function tick() {
    const now = performance.now();
    time += now - last;
    last = now;
    time = scene.loop ? time % duration : Math.min(duration, time);
    draw();
    frame = time < duration ? requestAnimationFrame(tick) : undefined;
  }
  draw();
  return (command: SceneCommand) => {
    switch (command.type) {
      case 'restore':
        draw();
        return;
      case 'suspend':
        if (suspended) return;
        suspended = true;
        resume = frame !== undefined;
        if (resume) cancelAnimationFrame(frame!);
        frame = undefined;
        return;
      case 'resume':
        suspended = false;
        if (!resume) return;
        resume = false;
        last = performance.now();
        frame = requestAnimationFrame(tick);
        return;
      case 'play':
        if (frame !== undefined || duration <= 0) return;
        if (time === duration) time = 0;
        if (suspended) {
          resume = true;
          return;
        }
        last = performance.now();
        frame = requestAnimationFrame(tick);
        break;
      case 'pause':
      case 'destroy':
        resume = false;
        if (frame !== undefined) cancelAnimationFrame(frame);
        frame = undefined;
        break;
      case 'resize':
        canvas.width = command.width;
        canvas.height = command.height;
        draw();
        break;
      case 'seek':
        time = Math.max(0, Math.min(duration, command.time));
        last = performance.now();
        draw();
    }
  };
}
