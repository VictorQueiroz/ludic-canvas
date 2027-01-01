import { useState } from 'react';
import {
  Button,
  createScrollHandle,
  TextInput,
  createUI,
  Image,
  Line,
  ScrollArea,
  Text,
  View,
} from '../../../src/index.ts';
import { present } from '../../../src/present.ts';

const requested = new URLSearchParams(location.search).get('renderer');
const renderer = requested === 'webgl1' || requested === 'webgl2' ? requested : 'webgpu';
const scroll = createScrollHandle();
let canvas = present(document.querySelector('canvas'), 'canvas');
const errors: string[] = [];
let lost = 0;
const options = {
  onContextLost: () => lost++,
  renderer,
  autoStart: false,
  clearColor: '#000000',
  onError: (e: unknown) => errors.push(String(e)),
} as const;
let ui = await createUI({ ...options, canvas });
const live = document.createElement('canvas');
live.width = live.height = 8;
function fill(color: string) {
  const ctx = present(live.getContext('2d'), '2d context');
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, live.width, live.height);
}
fill('#00ff00');
let photo = present(ui.createLiveImage, 'createLiveImage')(live);
function paint() {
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
}
paint();
function Note() {
  const [value, change] = useState('');
  return <TextInput label="Note" value={value} onValueChange={change} />;
}
const gpuDemo = {
  destroy() {
    photo.dispose();
    ui.destroy();
    canvas.remove();
  },
  async remount() {
    canvas = canvas.cloneNode(false) as HTMLCanvasElement;
    document.body.prepend(canvas);
    ui = await createUI({ ...options, canvas });
    live.width = 8;
    fill('#00ff00');
    photo = present(ui.createLiveImage, 'createLiveImage')(live);
    paint();
  },
  interact() {
    scroll.scrollTo(0);
    ui.render(
      <View style={{ width: 360, height: 100, flexDirection: 'row' }}>
        <View style={{ width: 180 }}>
          <Note />
          <Button label="Action" onPress={() => {}} style={{ height: 36 }}>
            <Text>Action</Text>
          </Button>
        </View>
        <Image src={photo.id} style={{ width: 100, height: 100 }} />
        <ScrollArea label="Rows" scrollMode="canvas" scrollHandle={scroll} style={{ width: 80, height: 100 }}>
          <View style={{ height: 100, flexShrink: 0, background: '#ff0000' }} />
          <View style={{ height: 100, flexShrink: 0, background: '#00ff00' }} />
        </ScrollArea>
      </View>,
    );
  },
  offset() {
    ui.frame();
    const { connected, offset } = scroll.getSnapshot();
    return connected ? offset : undefined;
  },
  errors,
  get info() {
    return ui.rendererInfo;
  },
  lose() {
    if (renderer === 'webgl1' || renderer === 'webgl2') {
      const gl = present(renderer === 'webgl1' ? canvas.getContext('webgl') : canvas.getContext('webgl2'), 'WebGL');
      present(gl.getExtension('WEBGL_lose_context'), 'loss extension').loseContext();
      return;
    }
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
    const next = await createUI({ ...options, canvas, clearColor: '#cc8844' });
    next.frame();
    return Boolean((canvas.getContext('webgpu') as GPUCanvasContext | null)?.getConfiguration());
  },
};
export type Harness = { gpuDemo: typeof gpuDemo };
Object.assign(window, { gpuDemo } satisfies Harness);
present(document.querySelector('output'), 'output').textContent = requested
  ? (ui.rendererInfo?.backend ?? 'missing')
  : canvas.getContext('webgpu')
    ? 'WebGPU'
    : 'wrong backend';
