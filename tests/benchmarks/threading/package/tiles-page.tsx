// A long list that the browser scrolls, over tiles that the worker draws. Where no tile is ready the red
// background shows. Every row has a magenta square on a tile, and a field that only the browser colors green.
import { createUI, ScrollArea, Text, TextInput, View } from '../../../../src/index.ts';
import { present } from '../../../../src/present.ts';

const canvas = present(document.querySelector('canvas'), 'canvas');
const query = new URLSearchParams(location.search);
const [width, height, budget] = ['width', 'height', 'budget'].map((name) => Number(query.get(name)));

canvas.style.cssText = `width:${width}px;height:${height}px`;

function Scene() {
  return (
    <ScrollArea label="List" style={{ width, height, background: '#ff0000' }}>
      {Array.from({ length: 100 }, (_, index) => (
        <View key={index} style={{ height: 80, flexDirection: 'row', alignItems: 'center', background: '#2040c0' }}>
          <View style={{ width: 40, height: 40, background: '#ff00ff' }} />
          <TextInput
            label={`Field ${index}`}
            value=""
            onValueChange={() => {}}
            style={{ width: 40, height: 40, background: '#00ff00' }}
          />
          <Text style={{ fontSize: 16, color: '#ffffff' }}>{`Row ${index} of a list with some text in it`}</Text>
        </View>
      ))}
    </ScrollArea>
  );
}
const root = await createUI({
  canvas,
  clearColor: '#000000',
  scrollMode: 'native',
  reducedMotion: false,
  maxDpr: 3,
  nativeScrollBudgetBytes: budget,
  compositor: { software: query.has('software') },
  onError(error) {
    throw error;
  },
});
root.render(<Scene />);
const region = () => present(document.querySelector('[data-ludic-scroll]'), 'region');
const listing = {
  info: root.rendererInfo,
  tiles: () => root.scrollDiagnostics?.()[0],
  at: () => region().scrollTop,
  /** What is recorded after this counts. */
  start() {
    const sign = document.createElement('div');
    sign.style.cssText = 'position:fixed;right:0;top:0;width:40px;height:40px;background:#fff';
    document.body.append(sign);
  },
  /** A smooth scroll just before the page is blocked. */
  go(top: number, block: number) {
    region().scrollTo({ top, behavior: 'smooth' });
    setTimeout(() => {
      const end = performance.now() + block;
      while (performance.now() < end);
    }, 50);
  },
  tick() {
    const dot = document.createElement('div');
    dot.style.cssText = 'position:fixed;right:0;bottom:0;width:4px;height:4px;background:#333';
    document.body.append(dot);
    dot.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 100, iterations: Infinity });
  },
};
declare global {
  interface Window {
    listing: typeof listing;
  }
}
window.listing = listing;
