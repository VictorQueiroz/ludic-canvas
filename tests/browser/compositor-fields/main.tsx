import { useState } from 'react';
import { createUI, TextInput, View, type UIOptions, type UIRoot } from '../../../src/index.ts';
import { present } from '../../../src/present.ts';

// A panel that moves with its text fields, each with a mark beside it, so a picture shows whether they stay together.
const canvas = present(document.querySelector('canvas'), 'canvas');
const spring = { type: 'spring', response: 500, dampingFraction: 1 } as const;
const slow = { type: 'timing', duration: 3000, curve: 'linear' } as const;
const quick = { type: 'timing', duration: 1000, curve: 'linear' } as const;
const log: string[] = [];
const actions: Record<string, () => void> = {};
let root: UIRoot | undefined;

interface Pose {
  translateX?: number;
  translateY?: number;
  scale?: number;
  rotate?: number;
  opacity?: number;
}
function Field({ name, start, bare }: { name: string; start: string; bare: boolean }) {
  const [value, setValue] = useState(start);
  return (
    <View style={{ flexDirection: 'row' }}>
      <View style={{ width: 20, height: 30, ...(!bare && { background: '#ff00ff' }) }} />
      <TextInput
        label={name}
        value={value}
        onValueChange={(next) => {
          log.push(`${name}=${next}`);
          setValue(next);
        }}
        style={{ width: 120, height: 30, background: '#00ff00' }}
        textStyle={{ fontSize: 16, padding: 4, color: '#000000' }}
      />
    </View>
  );
}
function Scene() {
  const [pose, move] = useState<Pose>({ translateX: 0, translateY: 0, scale: 1, rotate: 0, opacity: 1 });
  const [pace, setPace] = useState<'spring' | 'slow'>('spring');
  const [inner, nudge] = useState(0);
  const [cover, setCover] = useState(false);
  const [shown, show] = useState(true);
  const [glass, blur] = useState(false);
  const [alone, leave] = useState(false);
  const [bare, strip] = useState(false);
  const [drift, setDrift] = useState(0);
  Object.assign(actions, {
    slow: () => setPace('slow'),
    right: () => move((was) => ({ ...was, translateX: 200 })),
    left: () => move((was) => ({ ...was, translateX: 0 })),
    grow: () => move((was) => ({ ...was, translateX: 100, translateY: 60, scale: 1.25 })),
    fade: () => move((was) => ({ ...was, translateX: 200, opacity: 0.5 })),
    quarter: () => move((was) => ({ ...was, translateX: 100, translateY: 50, rotate: Math.PI / 2 })),
    edge: () => move((was) => ({ ...was, translateX: 100, translateY: 100, rotate: Math.PI / 2 })),
    half: () => move((was) => ({ ...was, translateX: 100, translateY: 50, rotate: Math.PI })),
    nudge: () => nudge(20),
    cover: () => setCover(true),
    hide: () => show(false),
    glass: () => blur(true),
    alone: () => leave(true),
    together: () => leave(false),
    bare: () => strip(true),
    drawn: () => strip(false),
    drift: () => setDrift(180),
  });
  const transition = pace === 'slow' ? slow : spring;
  return (
    <View style={{ width: '100%', height: '100%', padding: 10 }}>
      <View style={{ width: 400, height: 200, overflow: 'hidden' }}>
        {shown && (
          <View
            transition={transition}
            style={{
              width: 160,
              padding: 10,
              gap: 10,
              alignSelf: 'flex-start',
              ...(!bare && { background: '#2040c0' }),
              ...pose,
              ...(glass && { backdropBlur: 6 }),
            }}
          >
            <View style={{ display: alone ? 'none' : 'flex' }}>
              <Field name="First" start="one" bare={bare} />
            </View>
            <View transition={transition} style={{ translateX: inner }}>
              <Field name="Second" start="two" bare={bare} />
            </View>
            {!bare && (
              <View
                transition={quick}
                style={{
                  ...{ position: 'absolute', left: 0, bottom: 0, width: 10, height: 8 },
                  ...{ background: '#ffff00', translateX: drift },
                }}
              />
            )}
          </View>
        )}
      </View>
      {cover && (
        <View
          onPress={() => log.push('cover')}
          style={{ position: 'absolute', left: 300, top: 0, width: 40, height: 200, background: '#ffffff' }}
        />
      )}
    </View>
  );
}

const scene = {
  log,
  async open(options: Partial<UIOptions> = {}) {
    root = await createUI({
      canvas,
      clearColor: '#101010',
      scrollMode: 'canvas',
      reducedMotion: false,
      compositor: { software: true },
      onContextLost: () => log.push('lost'),
      onContextRestored: () => log.push('restored'),
      onError: (error) => log.push(String(error)),
      ...options,
    });
    root.render(<Scene />);
    return root.rendererInfo;
  },
  act: (...names: string[]) => names.forEach((name) => present(actions[name], name)()),
  destroy: () => root?.destroy(),
  /** Canvases with the pixels of one layer, which fields that the canvas draws do not need. */
  surfaces: () => document.querySelectorAll('[data-ludic-canvas="layer"]').length,
  block(ms: number) {
    const end = performance.now() + ms;
    while (performance.now() < end);
  },
};
declare global {
  interface Window {
    fields: typeof scene;
  }
}
window.fields = scene;
