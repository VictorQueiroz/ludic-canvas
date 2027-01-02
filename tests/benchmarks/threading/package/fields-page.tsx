// A half transparent panel springs across the screen with a text field. Beside the field is a square that
// the canvas draws, and the field itself has a color that only the browser draws.
import { useState } from 'react';
import { createUI, TextInput, View } from '../../../../src/index.ts';
import { present } from '../../../../src/present.ts';

let go: (x: number) => void = () => {};
function Scene() {
  const [x, move] = useState(0);
  go = move;
  return (
    <View style={{ width: '100%', height: '100%', padding: 40 }}>
      <View
        transition={{ type: 'spring', response: 700, dampingFraction: 0.8 }}
        style={{ width: 300, padding: 40, background: 'rgba(0, 0, 255, 0.5)', flexDirection: 'row', translateX: x }}
      >
        <View style={{ width: 40, height: 40, background: '#ff00ff' }} />
        <TextInput
          label="Name"
          value=""
          onValueChange={() => {}}
          style={{ width: 40, height: 40, background: '#00ff00' }}
        />
      </View>
    </View>
  );
}
const root = await createUI({
  canvas: present(document.querySelector('canvas'), 'canvas'),
  clearColor: '#000000',
  scrollMode: 'canvas',
  reducedMotion: false,
  compositor: { software: location.search.includes('software') },
});
root.render(<Scene />);
const motion = {
  info: root.rendererInfo,
  go: (x: number) => go(x),
  block(after: number, ms: number) {
    setTimeout(() => {
      const end = performance.now() + ms;
      while (performance.now() < end);
    }, after);
  },
  /** Recordings have images only of what changed, so something small always does. */
  tick() {
    const dot = document.createElement('div');
    dot.style.cssText = 'position:fixed;right:0;bottom:0;width:4px;height:4px;background:#333';
    document.body.append(dot);
    dot.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 100, iterations: Infinity });
  },
};
declare global {
  interface Window {
    motion: typeof motion;
  }
}
window.motion = motion;
