import { useLayoutEffect } from 'react';
import { createUI, View } from '../../../src/index.ts';
import { present } from '../../../src/present.ts';
const canvas = present(document.querySelector('canvas'), 'canvas');
const params = new URLSearchParams(location.search);
const renderer = params.get('backend') as 'webgl1' | 'webgl2' | 'webgpu';
const context = params.has('shared') ? present(canvas.getContext('webgl'), 'webgl context') : undefined;
const ui = await createUI({
  canvas,
  renderer,
  context,
  manageCanvasSize: true,
  autoStart: false,
  clearColor: '#000000',
  onError(e) {
    throw e;
  },
});
function Scene({ invert }: { invert: boolean }) {
  useLayoutEffect(() => {
    const id = requestAnimationFrame(() => {
      ui.frame();
      present(document.querySelector('output'), 'output').textContent = invert ? 'Updated' : renderer;
    });
    return () => cancelAnimationFrame(id);
  }, [invert]);
  return (
    <View style={{ width: 340, height: 160 }}>
      <View
        style={{
          position: 'absolute',
          top: 0,
          left: invert ? 0 : 72,
          width: invert ? 72 : 88,
          height: 160,
          background: '#ffffff',
        }}
      />
      <View
        style={{
          position: 'absolute',
          left: 40,
          top: 25,
          width: 64,
          height: 70,
          backdropBlur: 8,
          innerGlow: { color: '#00ff00', x: 32, y: 14, sigma: 3 },
          borderRadius: 12,
          borderWidth: 2,
          borderColor: '#ff0000',
        }}
      />
      <View
        style={{ position: 'absolute', left: 112, top: 28, width: 32, height: 32 }}
        progressRing={{ value: 0.5, color: '#ff0000', width: 4, trackColor: 'transparent' }}
      />
      <View style={{ position: 'absolute', left: 156, top: 70, width: 174, height: 90, background: '#0000ff' }} />
      <View style={{ position: 'absolute', left: 200, top: 40, width: 85, height: 62, overflow: 'hidden' }}>
        <View
          style={{
            width: 118,
            height: 60,
            backdropBlur: 10,
            background: '#ff000040',
            corners: { topLeft: { shape: 'scoop', radius: 24 } },
          }}
        />
      </View>
    </View>
  );
}
ui.render(<Scene invert={false} />);
const updateScene = () => {
  canvas.style.width = '360px';
  ui.render(<Scene invert />);
};
export type Harness = { updateScene: typeof updateScene };
Object.assign(window, { updateScene } satisfies Harness);
