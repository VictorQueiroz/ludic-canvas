import { createUI, Image, Line, ScrollArea, Text, View } from '../../../src/index.ts';
import { present } from '../../../src/present.ts';

const canvas = present(document.querySelector('canvas'), 'canvas');
const errors: string[] = [];
let lost = 0;
const options = {
  onContextLost: () => lost++,
  canvas,
  renderer: 'webgpu' as const,
  autoStart: false,
  clearColor: '#000000',
  onError: (e: unknown) => errors.push(String(e)),
};
const ui = await createUI(options);
const live = document.createElement('canvas');
live.width = live.height = 8;
function fill(color: string) {
  const ctx = present(live.getContext('2d'), '2d context');
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, live.width, live.height);
}
fill('#00ff00');
const photo = present(ui.createLiveImage, 'createLiveImage')(live);
ui.render(
  <View style={{ width: 360, height: 100, flexDirection: 'row' }}>
    <View
      style={{
        width: 100,
        height: 100,
        overflow: 'hidden',
        background: '#ff0000',
        borderRadius: 12,
        borderWidth: 2,
        borderColor: '#ffff00',
      }}
    >
      <View style={{ position: 'absolute', top: 60, width: 150, height: 20, background: '#0000ff' }} />
    </View>
    <Image src={photo.id} style={{ width: 100, height: 100 }} />
    <View style={{ width: 160, height: 100, background: ['#111111', '#222222'] }}>
      <Text style={{ fontSize: 32, color: '#ffffff' }}>Ludic</Text>
      <Line from={[10, 70]} to={[110, 70]} width={6} color="#ff00ff" />
    </View>
  </View>,
);
const gpuDemo = {
  errors,
  info: ui.rendererInfo,
  lose() {
    present((canvas.getContext('webgpu') as GPUCanvasContext).getConfiguration(), 'webgpu context').device.destroy();
  },
  losses: () => lost,
  frame: () => ui.frame(),
  invalidate() {
    fill('#0000ff');
    ui.invalidateImages([photo.id]);
  },
  showScroll() {
    ui.render(
      <ScrollArea label="Canvas rows" style={{ width: 360, height: 100 }}>
        <View style={{ height: 500, flexShrink: 0 }} />
      </ScrollArea>,
    );
  },
  diagnostics: () => present(ui.scrollDiagnostics, 'scrollDiagnostics')(),
  update() {
    live.width = 16;
    fill('#00ffff');
    photo.update();
  },
  async recreate() {
    photo.dispose();
    ui.destroy();
    ui.destroy();
    const next = await createUI({ ...options, clearColor: '#cc8844' });
    next.frame();
    return Boolean((canvas.getContext('webgpu') as GPUCanvasContext | null)?.getConfiguration());
  },
};
export type Harness = { gpuDemo: typeof gpuDemo };
Object.assign(window, { gpuDemo } satisfies Harness);
present(document.querySelector('output'), 'output').textContent = canvas.getContext('webgpu')
  ? 'WebGPU'
  : 'wrong backend';
