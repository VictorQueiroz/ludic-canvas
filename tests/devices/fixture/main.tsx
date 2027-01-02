import { createUI } from '../../../src/index.ts';
import { present } from '../../../src/present.ts';
import type { ControlInfo } from '../../../src/runtime/input.ts';
import { First, Second, state } from './App.tsx';

// Two roots on one page. Destroying the first must leave the second as it was.
const events: { type: string; data?: string | null; pointerType?: string; y?: number }[] = [];
for (const type of ['compositionstart', 'compositionupdate', 'compositionend'] as const)
  document.addEventListener(type, (event) => events.push({ type, data: event.data }), true);
for (const type of ['pointerdown', 'pointerup', 'pointercancel'] as const)
  document.addEventListener(
    type,
    (event) => events.push({ type, pointerType: event.pointerType, y: event.clientY * devicePixelRatio }),
    true,
  );
const errors: string[] = [];
// Hosted Apple silicon Macs hang Safari when it reads any canvas back, which copied scroll tiles need.
const scrollMode = new URLSearchParams(location.search).has('canvas-scroll') ? 'canvas' : 'auto';
const mount = async (id: string, element: React.ReactNode) => {
  const ui = await createUI({
    canvas: present(document.querySelector<HTMLCanvasElement>(`#${id} canvas`), 'canvas'),
    reducedMotion: true,
    scrollMode,
    onError: (error) => errors.push(String(error)),
  });
  ui.render(element);
  return ui;
};
const first = await mount('first', <First />);
await mount('second', <Second />);
/** What it takes to draw a field's text and hand it to WebGL, in ms, with the canvas where the browser wants it or in main memory. */
async function pictures(willReadFrequently: boolean) {
  const gl = present(document.createElement('canvas').getContext('webgl2'), 'WebGL 2');
  const canvas = Object.assign(document.createElement('canvas'), { width: 600, height: 88 });
  const context = present(canvas.getContext('2d', { willReadFrequently }), '2D context');
  context.font = '32px system-ui, sans-serif';
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  const times: number[] = [];
  for (let i = 0; i < 60; i++) {
    await new Promise((resolve) => requestAnimationFrame(resolve));
    const start = performance.now();
    context.clearRect(0, 0, 600, 88);
    context.fillText('Camp Ludic '.repeat(3).slice(0, 1 + (i % 33)), 10, 54);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
    gl.flush();
    times.push(performance.now() - start);
  }
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  const [first = 0] = times;
  times.sort((a, b) => a - b);
  return [first, times[30] ?? 0, times[59] ?? 0];
}
let costs: Record<string, number[]> = {};
const gl = document.createElement('canvas').getContext('webgl');
const renderer: unknown = gl?.getParameter(
  gl.getExtension('WEBGL_debug_renderer_info')?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER,
);
gl?.getExtension('WEBGL_lose_context')?.loseContext();
let frames = 0;
requestAnimationFrame(function count() {
  frames++;
  requestAnimationFrame(count);
});
/** What the canvases show, which the page has no elements for. Places are relative to the page. */
const controls = () =>
  [...document.querySelectorAll('canvas')].flatMap((canvas) => {
    const painted: ControlInfo[] = [];
    canvas.dispatchEvent(new CustomEvent('ludic-controls', { detail: painted }));
    const { x, y } = canvas.getBoundingClientRect();
    return painted.map((control) => ({
      ...control,
      first: canvas.closest('#first') !== null,
      box: [
        (x + control.x + control.width / 2) * devicePixelRatio,
        (y + control.y + control.height / 2) * devicePixelRatio,
      ],
    }));
  });
const snapshot = () => {
  const painted = controls();
  const active = document.activeElement;
  const field = active instanceof HTMLInputElement ? active : undefined;
  return {
    ...state,
    focus: painted.find(({ focused }) => focused)?.label ?? field?.ariaLabel ?? '',
    value: field?.value ?? '',
    selection: [field?.selectionStart ?? 0, field?.selectionEnd ?? 0],
    frontmost: document.hasFocus(),
    visible: document.visibilityState === 'visible',
    frames,
    renderer,
    userAgent: navigator.userAgent,
    // Device pixels from the top left of the page, for input injected from outside the browser.
    boxes: Object.fromEntries(
      painted.filter(({ hidden }) => !hidden).map(({ label, box }) => [label.split(',')[0] ?? '', box]),
    ),
    viewport: [innerWidth, innerHeight, visualViewport?.height ?? 0, devicePixelRatio],
    nodes: painted.filter(({ first }) => first).length + document.querySelectorAll('#first input').length,
    costs,
    events,
    errors,
  };
};
const commands: Record<string, (argument: string) => void> = {
  destroy: () => first.destroy(),
  focus: (label) =>
    (
      controls().find((control) => control.label.startsWith(label)) ??
      document.querySelector<HTMLElement>(`[aria-label="${label}"]`)
    )?.focus(),
  clear: () => (events.length = 0),
  measure: () => {
    const both = async () => ({ own: await pictures(false), memory: await pictures(true) });
    both().then(
      (found) => (costs = found),
      (error: unknown) => errors.push(String(error)),
    );
  },
};
const device = { snapshot, run: (command: string, argument = '') => commands[command]?.(argument) };
export type Harness = { device: typeof device };
Object.assign(window, { device } satisfies Harness);
document.documentElement.dataset.ready = 'true';

// Browsers that no automation drives report to the test's server and collect its commands.
if (new URLSearchParams(location.search).has('report'))
  for (;;) {
    const response = await fetch('/device', { method: 'POST', body: JSON.stringify(snapshot()) });
    for (const [command, argument] of (await response.json()) as [string, string][]) device.run(command, argument);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
