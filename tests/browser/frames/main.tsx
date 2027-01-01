import { useState } from 'react';
import { createScrollHandle, createUI, Image, Text, TextInput, useAnimatedValue, View } from '../../../src/index.ts';
import { present } from '../../../src/present.ts';

const query = new URLSearchParams(location.search);
const mode = query.get('scroll') === 'native' ? 'native' : 'canvas';
const automatic = query.has('automatic');
const canvas = present(document.querySelector('canvas'), 'canvas');
const output = present(document.querySelector('output'), 'output');
const picture = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="#f0f"/></svg>')}`;
const ui = await createUI({
  canvas,
  autoStart: false,
  clearColor: '#101010',
  scrollMode: mode,
  assets: { picture: { url: picture, kind: 'vector', width: 40, height: 40 } },
});
const drawing = document.createElement('canvas');
drawing.width = drawing.height = 20;
const paint = (color: string) => {
  const context = present(drawing.getContext('2d'), '2D context');
  context.fillStyle = color;
  context.fillRect(0, 0, 20, 20);
};
paint('#ff0');
const live = present(ui.createLiveImage, 'live images')(drawing);
const scroll = createScrollHandle();
const rows = Array.from({ length: 20 }, (_, row) => row);

const actions: Record<string, () => void> = {
  live() {
    paint('#0ff');
    live.update();
  },
  theme: () => ui.setTheme({ textColor: '#ff8800' }),
  scale: () => ui.setTextScale(1.5),
  scroll: () => scroll.scrollTo(130),
  focus: () => ui.focus('target'),
  move() {
    canvas.style.cssText += 'position: absolute; left: 30px; top: 50px';
  },
  resize() {
    canvas.style.width = '320px';
  },
};
function Scene() {
  const [moved, move] = useState(false);
  const [shown, show] = useState(true);
  const [loaded, load] = useState(false);
  const x = useAnimatedValue(0);
  Object.assign(actions, {
    update: () => move(true),
    exit: () => show(false),
    image: () => load(true),
    value: () => x.animateTo(80, { type: 'timing', duration: 120 }),
    snap: () => x.snapTo(40),
  });
  return (
    <View style={{ width: '100%', height: '100%', gap: 8 }}>
      <View
        id="target"
        label="Target"
        onPress={() => {}}
        transition={{ background: 120 }}
        hoverStyle={{ background: '#00ff00' }}
        style={{ width: 100, height: 30, background: '#ff0000' }}
      />
      <View transition={120} style={{ width: 30, height: 20, background: '#0000ff', translateX: moved ? 100 : 0 }} />
      <View style={{ width: 30, height: 20, background: '#ffffff', translateX: x }} />
      {shown && <View exit={{ opacity: 0, duration: 120 }} style={{ width: 30, height: 20, background: '#888888' }} />}
      <View style={{ flexDirection: 'row', gap: 8, height: 20 }}>
        <Image src={live.id} style={{ width: 20, height: 20 }} />
        {loaded && <Image src="picture" style={{ width: 20, height: 20 }} />}
        <Text style={{ fontSize: 14 }}>Label</Text>
      </View>
      <TextInput label="Field" value="Text" onValueChange={() => {}} style={{ width: 100, height: 24 }} />
      <View
        label="Rows"
        scrollHandle={scroll}
        style={{ width: 200, height: 80, overflow: 'scroll', background: '#202020' }}
      >
        {rows.map((row) => (
          <View key={row} style={{ height: 20, flexShrink: 0, background: row % 2 ? '#303030' : '#504030' }} />
        ))}
      </View>
    </View>
  );
}
ui.render(<Scene />);

let queued = 0;
let drawn = 0;
const frames = present(ui.frames, 'frame requests');
const frame = ui.frame.bind(ui);
ui.frame = (now) => {
  drawn++;
  return frame(now);
};
if (automatic) ui.start();
else
  frames.subscribe(() => {
    queued ||= requestAnimationFrame((now) => {
      queued = 0;
      ui.frame(now);
    });
  });
for (const name of [...Object.keys(actions), 'update', 'exit', 'image', 'value', 'snap']) {
  const button = document.createElement('button');
  button.textContent = name;
  button.onclick = () => present(actions[name], name)();
  document.body.append(button);
}
const force = document.createElement('button');
force.textContent = 'force';
force.onclick = () => ui.frame();
document.body.append(force);
// What the page last drew, for a test that cannot run code here.
const report = () => {
  output.textContent = `${drawn} ${frames.needed() ? 'needed' : 'idle'}`;
  requestAnimationFrame(report);
};
report();
