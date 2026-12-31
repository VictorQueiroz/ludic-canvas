import { StrictMode, useLayoutEffect, useState } from 'react';
import { createUI, createVirtualListHandle, VirtualList, Text, View, Dialog } from '../../../src/index.ts';
import { present } from '../../../src/present.ts';
const canvas = present(document.querySelector('canvas'), 'canvas');
const handle = createVirtualListHandle();
const errors: string[] = [];
let renders = 0;
let commits = 0;
let paused = false;
let changeCount: (count: number) => void = () => {};
let reverse = () => {};
let remove = (_key: number) => {};
let modal = (_open: boolean) => {};
let rowHeight = (_height: number) => {};
const multi = new URLSearchParams(location.search).has('multi');
const pressed: number[] = [];
const isItemDisabled = (value: number) => value === 7;
const root = await createUI({
  canvas,
  // Preserve the historical canvas contract; native presentation has dedicated tests.
  scrollMode: new URLSearchParams(location.search).has('native') ? 'native' : 'canvas',
  autoStart: false,
  maxDpr: 1,
  profile: true,
  reducedMotion: true,
  onError: (error) => errors.push(String(error)),
});
const outside = document.createElement('button');
outside.textContent = 'Outside action';
document.body.appendChild(outside);
let reads = 0;
const lazy = new URLSearchParams(location.search).has('lazy');
const getItemKey = (value: number) => {
  reads++;
  return value;
};
function App() {
  const [items, setItems] = useState(() => Array.from({ length: 40000 }, (_, i) => i));
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<number>();
  const [height, setHeight] = useState(40);
  const [replaced, setReplaced] = useState(false);
  useLayoutEffect(() => {
    commits++;
  });
  useLayoutEffect(() => {
    changeCount = (count) => setItems(Array.from({ length: count }, (_, i) => i));
    reverse = () => setItems((items) => [...items].reverse());
    remove = (key) => setItems((items) => items.filter((item) => item !== key));
    modal = setOpen;
    rowHeight = setHeight;
  }, []);
  return (
    <View style={{ flex: 1 }}>
      <VirtualList
        items={items}
        getItemKey={getItemKey}
        getItemLabel={(value) => `Row ${value}`}
        isItemDisabled={isItemDisabled}
        selectedKey={multi ? 1 : selected}
        isItemSelected={multi ? (value) => value === 0 || value === 2 : undefined}
        onItemKeyDown={
          multi ? (event, value, index) => event.key === 'ArrowDown' && value === 1 && index === 1 : undefined
        }
        onItemPress={(value) => {
          pressed.push(value);
          setSelected(value);
        }}
        itemHeight={height}
        overscan={new URLSearchParams(location.search).has('wide') ? 80 : 2}
        keyLookup={lazy ? 'lazy' : 'validated'}
        retainWindow={lazy}
        handle={handle}
        label="Inventory"
        style={{ flex: 1 }}
        rowStyle={{
          background: '#204060',
          ...(new URLSearchParams(location.search).has('conflict') ? { minHeight: 80, marginTop: 20 } : {}),
        }}
        renderItem={(value, _index, state) => {
          renders++;
          return <Text>{multi && state.selected ? `Picked ${value}` : `Row ${value}`}</Text>;
        }}
      />
      <Dialog
        open={open}
        onOpenChange={setOpen}
        label="Inventory dialog"
        style={{ padding: 20, background: '#102030' }}
      >
        <View label="Close dialog" onPress={() => setOpen(false)} style={{ height: 40 }}>
          <Text>Close</Text>
        </View>
        {!replaced && (
          <View label="Replace modal contents" onPress={() => setReplaced(true)} style={{ height: 40 }}>
            <Text>Replace contents</Text>
          </View>
        )}
        {replaced && (
          <View label="Replacement action" onPress={() => {}} style={{ height: 40 }}>
            <Text>Replacement</Text>
          </View>
        )}
      </Dialog>
    </View>
  );
}
root.render(
  new URLSearchParams(location.search).has('strict') ? (
    <StrictMode>
      <App />
    </StrictMode>
  ) : (
    <App />
  ),
);
const frame = () => {
  const info = root.frame();
  present(document.querySelector('output'), 'output').textContent = JSON.stringify(info);
  return info;
};
const virtual = {
  root,
  handle,
  frame,
  errors,
  get reads() {
    return reads;
  },
  get renders() {
    return renders;
  },
  get commits() {
    return commits;
  },
  pause: (value: boolean) => {
    paused = value;
  },
  changeCount: (count: number) => changeCount(count),
  reverse: () => reverse(),
  remove: (key: number) => remove(key),
  modal: (open: boolean) => modal(open),
  rowHeight: (height: number) => rowHeight(height),
  pressed,
};
export type Harness = { virtual: typeof virtual };
Object.assign(window, { virtual } satisfies Harness);
function tick() {
  try {
    if (!paused) frame();
    requestAnimationFrame(tick);
  } catch {}
}
requestAnimationFrame(tick);
