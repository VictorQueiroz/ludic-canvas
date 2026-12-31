import { afterEach, expect, test, vi } from 'vitest';
import { createMotionCompositor, type MotionScene } from '../../src/browser/motion-compositor.ts';
import { present } from '../../src/present.ts';
import { fake } from '../support/narrow.ts';

function scene(): MotionScene {
  return {
    width: 100,
    height: 50,
    loop: true,
    layers: [{ id: 1, x: 20, y: 25, width: 4, height: 4, background: 'red' }],
    timeline: {
      type: 'step',
      tracks: [
        { layer: 1, property: 'translateX', from: 0, to: 50, spec: { type: 'timing', duration: 100, curve: 'linear' } },
      ],
    },
  };
}
function fixture() {
  let ready: ((event: { data: boolean }) => void) | undefined;
  const postMessage = vi.fn<(command: unknown, transfer?: Transferable[]) => void>(),
    terminate = vi.fn();
  vi.stubGlobal(
    'Worker',
    class {
      set onmessage(callback: typeof ready) {
        ready = callback;
      }
      postMessage = postMessage;
      terminate = terminate;
    },
  );
  vi.stubGlobal('OffscreenCanvas', class {});
  const transferControlToOffscreen = vi.fn(() => fake<OffscreenCanvas>('OffscreenCanvas', {}));
  const context = { resetTransform() {}, clearRect() {}, setTransform: vi.fn(), fillRect: vi.fn() };
  const drawing = fake<CanvasRenderingContext2D>('2D context', context);
  function getContext(name: '2d'): CanvasRenderingContext2D;
  function getContext(name: string): null;
  function getContext(name: string) {
    return name === '2d' ? drawing : null;
  }
  const canvas = fake<HTMLCanvasElement>('canvas', {
    width: 100,
    height: 50,
    // No page visibility or context restoration to follow.
    ownerDocument: undefined,
    addEventListener: undefined,
    removeEventListener: undefined,
    getContext,
    transferControlToOffscreen,
  });
  return {
    canvas,
    transferControlToOffscreen,
    context,
    postMessage,
    terminate,
    ready: (supported = true) => present(ready, 'ready')({ data: supported }),
  };
}
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
test('delay transfer until the worker can draw; preserve command order and snapshot scene data', () => {
  const host = fixture();
  const model = scene();
  const player = createMotionCompositor(host.canvas, model, {
    reducedMotion: false,
    recoverCanvas: () => fixture().canvas,
  });
  model.width = 900;
  player.pause();
  player.seek(40);
  player.resize(20, 10, 2);
  expect(host.transferControlToOffscreen).not.toHaveBeenCalled();
  host.ready();
  expect(player.threaded).toBe(true);
  expect(host.postMessage.mock.calls.map(([command]) => command)).toEqual([
    expect.objectContaining({ type: 'start', scene: scene() }),
    { type: 'play' },
    { type: 'pause' },
    { type: 'seek', time: 40 },
    { type: 'resize', width: 40, height: 20, scale: 2, revision: 1 },
  ]);
  player.destroy();
  player.play();
  expect(host.terminate).toHaveBeenCalledOnce();
  expect(host.postMessage).toHaveBeenCalledTimes(5);
});
test('disposing during negotiation never transfers or starts a frame', () => {
  const host = fixture();
  const player = createMotionCompositor(host.canvas, scene(), {
    reducedMotion: false,
    recoverCanvas: () => fixture().canvas,
  });
  player.destroy();
  host.ready();
  expect(host.transferControlToOffscreen).not.toHaveBeenCalled();
  expect(host.context.fillRect).not.toHaveBeenCalled();
  expect(host.terminate).toHaveBeenCalledOnce();
});
test('reduced motion disables local playback but still allows explicit seeks', () => {
  const host = fixture();
  const player = createMotionCompositor(host.canvas, scene(), {
    reducedMotion: true,
    recoverCanvas: () => fixture().canvas,
  });
  host.ready(false);
  player.play();
  player.seek(30);
  expect(host.context.setTransform).toHaveBeenLastCalledWith(1, 0, -0, 1, 35, 25);
  expect(host.transferControlToOffscreen).not.toHaveBeenCalled();
  player.destroy();
});
test('local loop preserves elapsed remainder, pauses and stops its own frame', () => {
  const host = fixture();
  let callback: (() => void) | undefined;
  vi.stubGlobal('requestAnimationFrame', (next: () => void) => {
    callback = next;
    return 0;
  });
  const cancel = vi.fn();
  vi.stubGlobal('cancelAnimationFrame', cancel);
  const now = vi.spyOn(performance, 'now').mockReturnValue(100);
  const player = createMotionCompositor(host.canvas, scene(), {
    reducedMotion: false,
    recoverCanvas: () => fixture().canvas,
  });
  host.ready(false);
  now.mockReturnValue(350);
  present(callback, 'callback')();
  expect(host.context.setTransform).toHaveBeenLastCalledWith(1, 0, -0, 1, 45, 25);
  player.pause();
  expect(cancel).toHaveBeenCalledWith(0);
  player.play();
  player.destroy();
  expect(cancel).toHaveBeenCalledTimes(2);
});
test('an application canvas without a replacement provider never transfers', () => {
  const host = fixture();
  const player = createMotionCompositor(host.canvas, scene(), { reducedMotion: false, autoplay: false });
  player.seek(30);
  expect(host.context.setTransform).toHaveBeenLastCalledWith(1, 0, -0, 1, 35, 25);
  expect(host.transferControlToOffscreen).not.toHaveBeenCalled();
  player.destroy();
});
test('failed handoff resumes locally on the supplied replacement without transferring again', () => {
  const replacement = fixture(),
    host = fixture();
  host.postMessage.mockImplementationOnce(() => {
    throw new Error('lost');
  });
  const recoverCanvas = vi.fn(() => replacement.canvas);
  const player = createMotionCompositor(host.canvas, scene(), { reducedMotion: false, autoplay: false, recoverCanvas });
  player.seek(30);
  host.ready();
  expect(player.threaded).toBe(false);
  expect(recoverCanvas).toHaveBeenCalledOnce();
  expect(host.terminate).toHaveBeenCalledOnce();
  expect(replacement.context.setTransform).toHaveBeenLastCalledWith(1, 0, -0, 1, 35, 25);
  expect(replacement.transferControlToOffscreen).not.toHaveBeenCalled();
  player.destroy();
});
