import { useLayoutEffect } from 'react';
import { createUI, View } from '../../../src/index.ts';
import { present } from '../../../src/present.ts';

const canvas = present(document.querySelector('canvas'), 'canvas');
const renderer = new URLSearchParams(location.search).get('backend') as 'webgl1' | 'webgl2' | 'webgpu';
const ui = await createUI({ canvas, renderer, autoStart: false, scrollMode: 'canvas', clearColor: '#000000' });
const style = { width: 32, height: 32 };
const arc = { width: 4, trackColor: 'transparent', color: '#ff0000' };
function Scene() {
  useLayoutEffect(() => {
    const id = requestAnimationFrame(() => {
      ui.frame(900);
      present(document.querySelector('output'), 'output').textContent = renderer;
    });
    return () => cancelAnimationFrame(id);
  }, []);
  if (new URLSearchParams(location.search).has('thin'))
    return (
      <View style={{ width: 160, height: 32, flexDirection: 'row' }}>
        <View style={style} progressRing={{ ...arc, width: 0.25, value: 0.75 }} />
        <View style={style} progressRing={{ ...arc, width: 0.25, value: 1 }} />
        <View style={style} progressRing={{ ...arc, width: 0.01, value: 0.75 }} />
        <View style={style} progressRing={{ ...arc, width: 0.01, value: 1 }} />
        <View style={{ ...style, scale: 0.5 }} progressRing={{ ...arc, width: 0.5, value: 0.75 }} />
      </View>
    );
  return (
    <View style={{ width: 160, height: 32, flexDirection: 'row' }}>
      <View style={style} progressRing={{ width: 4, color: '#ff0000', value: 0 }} />
      <View style={{ ...style, opacity: 0.5 }} progressRing={{ ...arc, value: 0.25 }} />
      <View style={style} progressRing={{ ...arc, color: '#ff000080', value: 0.75 }} />
      <View style={{ ...style, opacity: 0.5 }} progressRing={arc} />
      <View style={{ ...style, opacity: 0.5 }} progressRing={{ ...arc, value: 1 }} />
    </View>
  );
}
ui.render(<Scene />);
