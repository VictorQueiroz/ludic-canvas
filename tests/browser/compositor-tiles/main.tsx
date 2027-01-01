import { useState } from 'react';
import { createUI, ScrollArea, Text, TextInput, View, type UIOptions, type UIRoot } from '../../../src/index.ts';
import { present } from '../../../src/present.ts';

// A region that the browser scrolls. Its rows are drawn in the worker, with text fields between them. The mark
// beside each field is on a tile, and the field itself is colored by the browser.
const canvas = present(document.querySelector('canvas'), 'canvas');
const slow = { type: 'timing', duration: 3000, curve: 'linear' } as const;
const log: string[] = [];
const actions: Record<string, () => void> = {};
let root: UIRoot | undefined;

const style = document.createElement('style');
style.textContent = '[data-ludic-editor] { background: #00ff00 !important }';
document.head.append(style);

function Row({ index, mark }: { index: number; mark: string }) {
  const [value, setValue] = useState(`row ${index}`);
  return (
    <View style={{ height: 50, flexDirection: 'row', alignItems: 'center', background: '#2040c0' }}>
      <View style={{ width: 20, height: 30, background: mark }} />
      <TextInput
        label={`Field ${index}`}
        value={value}
        onValueChange={(next) => {
          log.push(`${index}=${next}`);
          setValue(next);
        }}
        style={{ width: 120, height: 30 }}
        textStyle={{ fontSize: 16, padding: 4, color: '#000000' }}
      />
      <View
        label={`Press ${index}`}
        onPress={() => log.push(`press ${index}`)}
        style={{ width: 80, height: 30, marginLeft: 20, background: '#00ffff' }}
      >
        <Text style={{ fontSize: 14, color: '#000000' }}>Press</Text>
      </View>
    </View>
  );
}
function Scene({ rows }: { rows: number }) {
  const [x, move] = useState(0);
  const [mark, setMark] = useState('#ff00ff');
  const [cover, setCover] = useState(false);
  const [sheet, slide] = useState(0);
  const [shown, show] = useState(true);
  Object.assign(actions, {
    right: () => move(60),
    mark: () => setMark('#ff8800'),
    cover: () => setCover(true),
    uncover: () => setCover(false),
    slide: () => slide(-320),
    hide: () => show(false),
  });
  return (
    <View style={{ width: '100%', height: '100%', padding: 10 }}>
      <View transition={slow} style={{ width: 340, translateX: x }}>
        {shown && (
          <ScrollArea label="Rows" style={{ height: 300, background: '#804000' }}>
            {Array.from({ length: rows }, (_, index) => (
              <Row key={index} index={index} mark={mark} />
            ))}
          </ScrollArea>
        )}
      </View>
      <View
        transition={slow}
        style={{
          ...{ position: 'absolute', left: 0, top: 0, width: 420, height: 320, background: '#ffffff' },
          translateY: sheet - (cover ? 0 : 320),
        }}
      />
    </View>
  );
}

const scene = {
  log,
  async open(options: Partial<UIOptions> = {}, rows = 60) {
    root = await createUI({
      canvas,
      clearColor: '#101010',
      scrollMode: 'native',
      reducedMotion: false,
      compositor: { software: true },
      onContextLost: () => log.push('lost'),
      onContextRestored: () => log.push('restored'),
      onError: (error) => log.push(String(error)),
      ...options,
    });
    root.render(<Scene rows={rows} />);
    return root.rendererInfo;
  },
  act: (...names: string[]) => names.forEach((name) => present(actions[name], name)()),
  destroy: () => root?.destroy(),
  scrolls: () => root?.scrollDiagnostics?.() ?? [],
  info: () => root?.rendererInfo,
  tiles: () => [...document.querySelectorAll<HTMLElement>('[data-ludic-scroll-tile]')],
};
declare global {
  interface Window {
    tiling: typeof scene;
  }
}
window.tiling = scene;
