import { describe, expect, it, vi } from 'vitest';
import { FrameSignal } from '../src/runtime/frame-requests.ts';

function signal() {
  const frames = new FrameSignal();
  const listener = vi.fn();
  const draw = (more = false, during = () => {}) => {
    frames.begin();
    during();
    frames.end(more);
  };
  return { frames, listener, draw };
}

describe('frame requests', () => {
  it('asks for the first frame, then only after a change', () => {
    const { frames, listener, draw } = signal();
    expect(frames.needed()).toBe(true);
    frames.subscribe(listener);
    expect(listener).toHaveBeenCalledTimes(1);
    draw();
    expect(frames.needed()).toBe(false);
    expect(listener).toHaveBeenCalledTimes(1);
    frames.request();
    frames.request();
    expect(frames.needed()).toBe(true);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('asks again at the end of a frame that leaves more to draw', () => {
    const { frames, listener, draw } = signal();
    draw();
    frames.subscribe(listener);
    draw(true);
    expect(listener).toHaveBeenCalledTimes(1);
    draw(false, () => {
      frames.request();
      expect(listener).toHaveBeenCalledTimes(1);
    });
    expect(listener).toHaveBeenCalledTimes(2);
    draw();
    expect(frames.needed()).toBe(false);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('stays quiet while nothing can be drawn, until it is asked', () => {
    const { frames, listener, draw } = signal();
    draw();
    frames.subscribe(listener);
    frames.begin();
    frames.suspend();
    expect(frames.needed()).toBe(false);
    frames.request();
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('asks again after a requested frame could not be drawn', () => {
    const { frames, listener, draw } = signal();
    draw();
    frames.subscribe(listener);
    frames.request();
    // The canvas has no size, so the frame is given up before it begins.
    frames.suspend();
    frames.request();
    expect(frames.needed()).toBe(true);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('stops calling a listener that unsubscribed, and every one once destroyed', () => {
    const { frames, listener, draw } = signal();
    const other = vi.fn();
    draw();
    const stop = frames.subscribe(listener);
    frames.subscribe(other);
    stop();
    frames.request();
    expect(listener).not.toHaveBeenCalled();
    expect(other).toHaveBeenCalledTimes(1);
    draw();
    frames.destroy();
    frames.request();
    expect(other).toHaveBeenCalledTimes(1);
  });
});
