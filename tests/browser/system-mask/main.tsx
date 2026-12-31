import { useLayoutEffect } from 'react';
import { createSystemTextMask, createUI, View, Image } from '../../../src/index.ts';
import { present } from '../../../src/present.ts';

const renderer = new URLSearchParams(location.search).get('backend') as 'webgl1' | 'webgl2' | 'webgpu';
const missing: number[] = [];
const ui = await createUI({
  canvas: present(document.querySelector('canvas'), 'canvas'),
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
const live = present(ui.createLiveImage, 'createLiveImage')(canvas);
const source = present(canvas.getContext('2d'), '2d context').getImageData(0, 0, canvas.width, canvas.height).data;
let colored = 0;
const points: number[][] = [];
for (let i = 0; i < source.length; i += 4) {
  if (present(source[i + 3], 'source entry') < 128) continue;
  if (
    present(source[i], 'source entry') < 250 ||
    present(source[i + 1], 'source entry') < 250 ||
    present(source[i + 2], 'source entry') < 250
  )
    colored++;
  points.push([((i / 4) % canvas.width) / 2 + 20, Math.floor(i / 4 / canvas.width) / 2 + 20]);
}
const xs = points.map((p) => present(p[0], 'p entry'));
const ys = points.map((p) => present(p[1], 'p entry'));
function Scene() {
  useLayoutEffect(() => {
    const id = requestAnimationFrame(() => {
      ui.frame();
      present(document.querySelector('output'), 'output').textContent = JSON.stringify({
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
