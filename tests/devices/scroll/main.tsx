// A list that fills the page. The color of a row tells its number, so a picture of the screen tells how far
// the list has scrolled. The fields are colored by the browser, and yellow shows where no tile is ready.
import { createUI, ScrollArea, TextInput, View } from '../../../src/index.ts';
import { present } from '../../../src/present.ts';
import { rowColor, ROW_HEIGHT, ROWS } from './rows.ts';

const options = new URLSearchParams(location.search);
const scrollMode = options.get('mode') === 'canvas' ? 'canvas' : 'native';
const page = Number(options.get('page'));
const errors: string[] = [];
const report = (more: object) =>
  navigator.sendBeacon('/scroll-report', JSON.stringify({ page, errors, userAgent: navigator.userAgent, ...more }));
const root = await createUI({
  canvas: present(document.querySelector('canvas'), 'canvas'),
  clearColor: '#ffff00',
  scrollMode,
  maxDpr: 3,
  compositor: { software: true },
  onError: (error) => errors.push(String(error)),
});
root.render(
  <ScrollArea label="List" style={{ width: '100%', height: '100%', background: '#ffff00' }}>
    {Array.from({ length: ROWS }, (_, index) => (
      <View key={index} style={{ height: ROW_HEIGHT, justifyContent: 'center', background: rowColor(index) }}>
        <TextInput
          label={`Field ${index}`}
          value=""
          onValueChange={() => {}}
          style={{ marginLeft: 80, width: 80, height: 40 }}
        />
      </View>
    ))}
  </ScrollArea>,
);
const scrolled = () => root.scrollDiagnostics?.()[0];
// A blocked page hears of a touch only afterwards, but the event says when it was.
const input: string[] = [];
let moves = 0;
addEventListener('pointermove', () => moves++, { capture: true, passive: true });
for (const type of ['pointerdown', 'pointercancel', 'pointerup', 'wheel'])
  addEventListener(type, (event) => input.push(`${type} ${Math.round(event.timeStamp)}`), {
    capture: true,
    passive: true,
  });
/** The page does nothing for `ms`, and says so just before and just after. */
function block(ms: number) {
  input.length = moves = 0;
  report({ state: 'blocked' });
  // Lets the message leave.
  setTimeout(() => {
    const end = performance.now() + ms;
    while (performance.now() < end);
    report({ state: 'free' });
    setTimeout(() => report({ state: 'heard', input, moves }), 300);
  }, 100);
}
// An emulator can take seconds until it has drawn the first tiles.
for (const limit = performance.now() + 20_000; scrollMode === 'native' && !scrolled()?.tiles;) {
  if (performance.now() > limit) break;
  await new Promise((done) => setTimeout(done, 100));
}
setTimeout(() => {
  report({
    state: 'ready',
    backend: root.rendererInfo?.backend,
    presentation: scrolled()?.presentation,
    tiles: scrolled()?.tiles,
    scale: devicePixelRatio,
    viewport: [innerWidth, innerHeight],
  });
  const obey = async () => {
    for (;;) {
      const order: unknown = await (await fetch(`/scroll-order?page=${page}`)).json();
      if (typeof order === 'number' && order > 0) block(order);
      await new Promise((done) => setTimeout(done, 200));
    }
  };
  obey().catch((error: unknown) => errors.push(String(error)));
}, 2000);
