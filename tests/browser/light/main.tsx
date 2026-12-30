import { useLayoutEffect } from 'react';
import { createUI, TextInput, TextArea, View } from '../../../src/index.ts';

const canvas = document.querySelector('canvas')!;
const renderer = new URLSearchParams(location.search).get('backend') as 'webgl1' | 'webgl2' | 'webgpu';
const ui = await createUI({ canvas, renderer, autoStart: false, scrollMode: 'canvas', clearColor: '#000000' });
const editors = new URLSearchParams(location.search).has('editors');
let canvasMoves = 0;
Object.assign(window, { paintLight: () => ui.frame(), canvasMoves: () => canvasMoves });
function Scene() {
  useLayoutEffect(() => {
    const id = requestAnimationFrame(() => {
      ui.frame();
      document.querySelector('output')!.textContent = renderer;
    });
    return () => cancelAnimationFrame(id);
  }, []);
  return (
    <View style={{ width: 340, height: 160 }}>
      <View
        style={{
          position: 'absolute',
          left: 10,
          top: 16,
          width: 100,
          height: 100,
          background: '#0000ff',
          borderColor: '#00ff00',
          borderWidth: 4,
          borderRadius: 16,
          innerGlow: { color: '#ff0000', sigma: 10, x: 40, y: 30, floor: 0.4, edgeFade: 20 },
        }}
      />
      <View
        style={{
          position: 'absolute',
          left: 124,
          top: 16,
          width: 100,
          height: 100,
          corners: { topLeft: { shape: 'scoop', radius: 32 } },
          innerGlow: { color: '#00ff00', sigma: 16, x: 30, y: 30, floor: 0.5 },
        }}
      />
      <View style={{ position: 'absolute', left: 234, top: 16, width: 94, height: 100, overflow: 'hidden' }}>
        <View
          onPointerMove={editors ? () => canvasMoves++ : undefined}
          style={{
            width: 110,
            height: 100,
            innerGlow: { color: '#ffffff', sigma: 12, followPointer: true, floor: 0.1 },
          }}
        >
          {editors && (
            <>
              <TextInput label="Name" value="ABC" onValueChange={() => {}} style={{ height: 50, width: 90 }} />
              <TextArea label="Notes" value="ABC" onValueChange={() => {}} style={{ height: 50, width: 90 }} />
            </>
          )}
        </View>
      </View>
    </View>
  );
}
ui.render(<Scene />);
