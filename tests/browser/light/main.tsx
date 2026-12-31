import { useLayoutEffect } from 'react';
import { createUI, Text, TextInput, TextArea, View } from '../../../src/index.ts';
import { present } from '../../../src/present.ts';

const canvas = present(document.querySelector('canvas'), 'canvas');
const query = new URLSearchParams(location.search);
const renderer = query.get('backend') as 'webgl1' | 'webgl2' | 'webgpu';
const ui = await createUI({ canvas, renderer, autoStart: false, scrollMode: 'canvas', clearColor: '#000000' });
const editors = query.has('editors');
const selectable = query.has('selectable');
let canvasMoves = 0;
const harness = {
  paintLight: () => ui.frame(),
  canvasMoves: () => canvasMoves,
  selected: () => ui.selection?.text(),
};
export type Harness = {
  paintLight: typeof harness.paintLight;
  canvasMoves: typeof harness.canvasMoves;
  selected: typeof harness.selected;
};
Object.assign(window, harness satisfies Harness);
function Scene() {
  useLayoutEffect(() => {
    const id = requestAnimationFrame(() => {
      ui.frame();
      present(document.querySelector('output'), 'output').textContent = renderer;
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
          onPointerMove={editors || selectable ? () => canvasMoves++ : undefined}
          style={{
            width: 110,
            height: 100,
            innerGlow: { color: '#ffffff', sigma: 12, followPointer: true, floor: 0.1 },
          }}
        >
          {selectable && (
            <Text userSelect="text" style={{ fontSize: 16 }}>
              Select me
            </Text>
          )}
          {editors && (
            <>
              <TextInput label="Name" value="ABC" onValueChange={() => {}} style={{ height: 50, width: 90 }} />
              <TextArea label="Notes" value="ABC" onValueChange={() => {}} style={{ height: 50, width: 90 }} />
            </>
          )}
        </View>
      </View>
      <View
        style={{
          position: 'absolute',
          left: 10,
          top: 118,
          width: 80,
          height: 40,
          glow: { color: '#ffffff', profile: 'linear', spread: 0 },
        }}
      />
    </View>
  );
}
ui.render(<Scene />);
