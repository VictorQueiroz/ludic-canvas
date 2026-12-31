import { useLayoutEffect } from 'react';
import { createUI, View, type ViewStyle, type EdgeEnd } from '../../../src/index.ts';
import { present } from '../../../src/present.ts';

const canvas = present(document.querySelector('canvas'), 'canvas');
const renderer = new URLSearchParams(location.search).get('backend') as 'webgl1' | 'webgl2' | 'webgpu';
const ui = await createUI({ canvas, renderer, autoStart: false, scrollMode: 'canvas', clearColor: '#000000' });
const flare = (radius: number): EdgeEnd => ({ shape: 'flare', radius });
const tab: ViewStyle = {
  position: 'absolute',
  left: 56,
  top: 32,
  width: 120,
  height: 48,
  background: '#005500',
  borderColor: '#ffffff',
  borderWidth: 2,
  corners: { topLeft: { shape: 'round', radius: 16 }, topRight: { shape: 'scoop', radius: 16 } },
  edges: { bottom: { start: flare(16), end: flare(24), border: false } },
};
function Scene({ trimmed = false }: { trimmed?: boolean }) {
  useLayoutEffect(() => {
    const id = requestAnimationFrame(() => {
      ui.frame();
      present(document.querySelector('output'), 'output').textContent = trimmed ? 'Updated' : renderer;
    });
    return () => cancelAnimationFrame(id);
  }, [trimmed]);
  return (
    <View style={{ width: 340, height: 160 }}>
      <View style={trimmed ? { ...tab, edges: { bottom: { start: flare(16), border: false } } } : tab} />
      <View
        style={{
          position: 'absolute',
          left: 212,
          translateX: 4,
          top: 40,
          width: 80,
          height: 76,
          background: ['#ff0000', '#0000ff'],
          borderColor: '#ffffff',
          borderWidth: 2,
          borderRadius: 12,
          edges: { right: { start: flare(20), end: flare(16), border: false } },
        }}
      />
      <View
        style={{
          ...tab,
          left: 100,
          top: 108,
          width: 80,
          corners: undefined,
          edges: {
            left: { border: false },
            top: { border: false },
            bottom: { start: flare(20) },
            right: { start: flare(20) },
          },
        }}
      />
      <View style={{ position: 'absolute', top: 92, width: 52, height: 60, overflow: 'hidden' }}>
        <View style={{ ...tab, top: 0 }} />
      </View>
    </View>
  );
}
ui.render(<Scene />);
present(document.querySelector('button'), 'button').onclick = () => ui.render(<Scene trimmed />);
