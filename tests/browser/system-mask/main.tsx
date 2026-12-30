import { useLayoutEffect } from 'react';
import { createSystemTextMask, createUI, View, Image } from '../../../src/index.ts';

const renderer = new URLSearchParams(location.search).get('backend') as 'webgl1' | 'webgl2' | 'webgpu';
const missing: number[] = [];
const ui = await createUI({
  canvas: document.querySelector('canvas')!,
  renderer,
  manageCanvasSize: true,
  clearColor: '#000000',
  autoStart: false,
  onFontDiagnostic: (issue) => missing.push(issue.codePoint),
  onError(e) {
    throw e;
  },
});
ui.measureText('Ω');
const mask = createSystemTextMask('ΩΩ\nЖ😀\nHidden', {
  width: 120,
  fontSize: 34,
  maxLines: 2,
  lineHeight: 48,
  pixelRatio: 2,
  bold: true,
});
const { canvas, width, height } = mask;
const live = ui.createLiveImage!(canvas);
const source = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data;
let colored = 0;
const points: number[][] = [];
for (let i = 0; i < source.length; i += 4) {
  if (source[i + 3]! < 128) continue;
  if (source[i]! < 250 || source[i + 1]! < 250 || source[i + 2]! < 250) colored++;
  points.push([((i / 4) % canvas.width) / 2 + 20, Math.floor(i / 4 / canvas.width) / 2 + 20]);
}
const xs = points.map((p) => p[0]!);
const ys = points.map((p) => p[1]!);
function Scene() {
  useLayoutEffect(() => {
    const id = requestAnimationFrame(() => {
      ui.frame();
      document.querySelector('output')!.textContent = JSON.stringify({
        missing,
        colored,
        truncated: mask.truncated,
        lines: mask.lineCount,
        bounds: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)],
      });
    });
    return () => cancelAnimationFrame(id);
  }, []);
  return (
    <View style={{ width: 160, height: 160 }}>
      <Image
        src={live.id}
        style={{ position: 'absolute', left: 20, top: 20, width, height, fit: 'fill', tint: '#00ff00' }}
      />
    </View>
  );
}
ui.render(<Scene />);
window.addEventListener(
  'pagehide',
  () => {
    live.dispose();
    ui.destroy();
  },
  { once: true },
);
