import { StrictMode, useEffect } from 'react';
import { createUI, createVirtualFlowHandle, VirtualFlow, Text, View } from '../../../src/index.ts';
import { present } from '../../../src/present.ts';
const canvas = present(document.querySelector('canvas'));
const handle = createVirtualFlowHandle();
const errors: string[] = [];
const root = await createUI({
  canvas,
  autoStart: false,
  scrollMode: location.search === '?native' ? 'native' : 'canvas',
  maxDpr: 1,
  profile: true,
  onError: (e) => errors.push(String(e)),
});
const items = Array.from({ length: 100000 }, (_, i) => i);
function App() {
  useEffect(() => {
    const id = requestAnimationFrame(() => {
      const first = root.frame();
      Object.assign(window, { flow: { root, handle, first, errors } } satisfies Harness);
    });
    return () => cancelAnimationFrame(id);
  }, []);
  return (
    <VirtualFlow
      label="Reading"
      items={items}
      getItemKey={(n) => n}
      handle={handle}
      initialIndex={50000}
      initialAlignment="center"
      estimateItemHeight={(n) => (n % 2 ? 62 : 70)}
      style={{ flex: 1 }}
      gap={4}
      contentPadding={8}
      renderItem={(n) => (
        <>
          <View
            label={'Visit ' + n}
            id={'visit' + n}
            onPress={() => {}}
            style={{ height: n % 2 ? 36 : 40, background: '#123456' }}
          />
          {n % 2 === 1 && <Text>{'Entry ' + n + ': ' + 'Words that wrap. '.repeat(4)}</Text>}
        </>
      )}
    />
  );
}
export type Harness = {
  flow: { root: typeof root; handle: typeof handle; first: ReturnType<typeof root.frame>; errors: string[] };
};
root.render(
  <StrictMode>
    <App />
  </StrictMode>,
);
