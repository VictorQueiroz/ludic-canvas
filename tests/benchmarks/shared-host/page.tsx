import { createUI, createUIHost, Text, View, type UIRoot } from '../../../src/index.ts';

export interface Options {
  count: number;
  /** CSS pixels of each canvas. */
  width: number;
  height: number;
  shared: boolean;
  renderer: 'webgl1' | 'webgl2';
  frames: number;
}

function Panel({ step }: { step: number }) {
  return (
    <View style={{ width: '100%', height: '100%', padding: 8, gap: 4, background: '#0d141d' }}>
      {Array.from({ length: 6 }, (_, row) => (
        <View key={row} style={{ flexDirection: 'row', gap: 4 }}>
          {Array.from({ length: 4 }, (_, column) => (
            <View key={column} style={{ flex: 1, padding: 3, borderRadius: 4, borderWidth: 1, borderColor: '#33506b' }}>
              <Text style={{ fontSize: 12, color: '#d5e6f5' }}>{String((row * 7919 + column * 31 + step) % 9973)}</Text>
            </View>
          ))}
        </View>
      ))}
    </View>
  );
}
const nextFrame = () => new Promise<number>(requestAnimationFrame);

let copied = 0;
const { drawImage } = CanvasRenderingContext2D.prototype;
CanvasRenderingContext2D.prototype.drawImage = function (this: CanvasRenderingContext2D, ...args: unknown[]) {
  const start = performance.now();
  Reflect.apply(drawImage, this, args);
  copied += performance.now() - start;
} as typeof drawImage;
/** Time spent in animation frames, which is where roots that start themselves draw. */
let busy = 0;
const request = window.requestAnimationFrame.bind(window);
window.requestAnimationFrame = (callback) =>
  request((now) => {
    const start = performance.now();
    callback(now);
    busy += performance.now() - start;
  });

export async function measure({ count, width, height, shared, renderer, frames }: Options) {
  document.body.style.cssText = 'margin:0;display:flex;flex-wrap:wrap;background:#fff';
  let lost = 0;
  const canvases = Array.from({ length: count }, () => {
    const box = document.createElement('div');
    box.style.cssText = `position:relative;width:${width}px;height:${height}px`;
    const canvas = document.createElement('canvas');
    canvas.style.cssText = 'display:block;width:100%;height:100%';
    box.append(canvas);
    document.body.append(box);
    return canvas;
  });
  const started = performance.now();
  const host = shared ? await createUIHost({ renderer }) : undefined;
  // One after another. Created all at once, some of 20 roots fail when the browser takes their context.
  const roots: UIRoot[] = [];
  for (const canvas of canvases)
    roots.push(
      await createUI({
        canvas,
        ...(host ? { host } : { renderer }),
        autoStart: false,
        scrollMode: 'canvas',
        onContextLost: () => lost++,
      }),
    );
  for (const root of roots) root.render(<Panel step={0} />);
  await new Promise((done) => setTimeout(done, 0));
  for (const root of roots) root.frame();
  const startup = performance.now() - started;

  // Every root changes and draws in every frame.
  const costs: number[] = [];
  const copies: number[] = [];
  let first = 0,
    last = 0;
  for (let frame = 0; frame < frames + 10; frame++) {
    for (const root of roots) root.render(<Panel step={frame} />);
    last = await nextFrame();
    if (frame === 10) first = last;
    copied = 0;
    const start = performance.now();
    for (const root of roots) root.frame(last);
    if (frame < 10) continue;
    costs.push((performance.now() - start) / count);
    copies.push(copied / count);
  }
  const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;

  // Blank canvases show the page's white, because their lost context draws nothing.
  const probe = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true });
  let blank = 0;
  for (const [index, root] of roots.entries()) {
    root.frame();
    const canvas = canvases[index];
    if (!probe || !canvas) throw new Error('No probe');
    probe.clearRect(0, 0, 1, 1);
    probe.drawImage(canvas, 2, 2, 1, 1, 0, 0, 1, 1);
    if (!probe.getImageData(0, 0, 1, 1).data[3]) blank++;
  }

  // The roots start themselves, and nothing changes.
  for (const root of roots) root.start();
  for (let i = 0; i < 10; i++) await nextFrame();
  busy = 0;
  for (let i = 0; i < 30; i++) await nextFrame();
  const idle = busy / 30;
  for (const root of roots) root.destroy();
  host?.destroy();
  return {
    startup,
    // A mean, because WebKit's clock has steps of one millisecond.
    frameMsPerRoot: mean(costs),
    copyMsPerRoot: mean(copies),
    frameInterval: (last - first) / (frames - 1),
    idleMsPerFrame: idle,
    contextsLost: lost,
    blank,
  };
}
export type Measured = Awaited<ReturnType<typeof measure>>;
Object.assign(window, { measure });
