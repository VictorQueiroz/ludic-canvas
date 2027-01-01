import { createRoot } from 'react-dom/client';
import { createScrollHandle, createUI, type ScrollMode } from 'ludic-canvas';
import { scenes, type Scene } from './names.ts';
import { canvasScene, domScene } from './scenes.tsx';

const query = new URLSearchParams(location.search);
const scene = scenes.find((name) => name === query.get('scene')) ?? 'idle';
const surface = query.get('surface') ?? 'dom';
const scrollMode = (query.get('scroll') ?? undefined) as ScrollMode | undefined;
const stage = document.querySelector<HTMLElement>('#stage');
if (!stage) throw new Error('No stage');
await document.fonts.load("16px 'Barlow Condensed'");

let setStep: ((step: number) => void) | undefined;
const connect = (set: (step: number) => void) => {
  setStep = set;
};
const handle = createScrollHandle();
const nextFrame = () => new Promise<number>((resolve) => requestAnimationFrame(resolve));

async function start(name: Scene) {
  if (!stage) throw new Error('No stage');
  if (surface === 'dom') {
    const root = createRoot(stage);
    root.render(domScene(name, connect));
    return { renderer: 'dom', render: () => root.render(domScene(name, connect)), clear: () => root.render(null) };
  }
  const canvas = document.createElement('canvas');
  stage.append(canvas);
  if (surface === 'blank') {
    // What the browser takes to show a canvas of this size, whatever is drawn on it.
    const gl = canvas.getContext('webgl2', { antialias: false });
    if (!gl) throw new Error('No WebGL 2');
    canvas.style.cssText = 'display:block;width:100%;height:100%';
    const draw = (now: number) => {
      const { width, height } = canvas.getBoundingClientRect();
      if (canvas.width !== width || canvas.height !== height) Object.assign(canvas, { width, height });
      gl.clearColor((now / 1000) % 1, 0, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      requestAnimationFrame(draw);
    };
    requestAnimationFrame(draw);
    return { renderer: 'blank', render() {}, clear() {} };
  }
  const root = await createUI({
    canvas,
    renderer: surface as 'webgl1' | 'webgl2' | 'webgpu',
    ...(scrollMode ? { scrollMode } : {}),
    onError: (error) => window.domComparison.errors.push(String(error)),
  });
  const element = canvasScene(name, connect, handle);
  root.render(element);
  return {
    renderer: root.rendererInfo?.backend ?? surface,
    render: () => root.render(element),
    clear: () => root.render(null),
  };
}

async function run(frames: number) {
  const scroller = document.querySelector('#scroller');
  const times: number[] = [];
  for (let i = 0; i < frames; i++) {
    times.push(await nextFrame());
    if (scene === 'update') setStep?.(i + 1);
    else if (scene === 'scroll') {
      // 12 pixels a frame, turning round before the end of the list.
      const offset = 12 * (i % 1000);
      if (scroller) scroller.scrollTop = offset;
      else handle.scrollTo(offset);
    } else if (scene === 'resize' && stage) stage.style.width = i % 2 ? '900px' : '1200px';
    else if (scene === 'mount') {
      if (i % 10 === 0) started.clear();
      else if (i % 10 === 5) started.render();
    }
  }
  return times;
}

declare global {
  interface Window {
    domComparison: { ready: boolean; renderer: string; errors: string[]; run: typeof run };
  }
}
window.domComparison = { ready: false, renderer: '', errors: [], run };
const started = await start(scene);
window.domComparison.renderer = started.renderer;
for (let i = 0; i < 30; i++) await nextFrame();
window.domComparison.ready = true;
