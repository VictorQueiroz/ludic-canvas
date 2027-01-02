import { useState } from 'react';
import { createUI, Image, Text, TextInput, View, type UIOptions, type UIRoot } from '../../../src/index.ts';
import { present } from '../../../src/present.ts';

// The same interface with and without the compositor, for comparing what they show and how they answer.
const canvas = present(document.querySelector('canvas'), 'canvas');
const spring = { type: 'spring', response: 500, dampingFraction: 1 } as const;
const slow = { type: 'timing', duration: 4000, curve: 'linear' } as const;
const log: string[] = [];
const messages: string[] = [];
const actions: Record<string, () => void> = {};
let root: UIRoot | undefined;

const { postMessage } = Worker.prototype;
Worker.prototype.postMessage = function (
  message: { type: string },
  options?: Transferable[] | StructuredSerializeOptions,
) {
  messages.push(message.type);
  postMessage.call(this, message, Array.isArray(options) ? { transfer: options } : options);
};

const drawing = document.createElement('canvas');
drawing.width = drawing.height = 20;
const fill = (color: string) => {
  const context = present(drawing.getContext('2d'), '2D context');
  context.clearRect(0, 0, 20, 20);
  context.fillStyle = color;
  context.fillRect(0, 0, 20, 20);
};
const picture = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><circle cx="20" cy="20" r="16" fill="#0f0"/></svg>')}`;

fill('rgba(0, 200, 255, 0.5)');
const photo = drawing.toDataURL();

function Scene({ live }: { live: string }) {
  const [x, move] = useState(0);
  const [pace, setPace] = useState<'spring' | 'slow'>('spring');
  const [warm, heat] = useState(false);
  const [shown, show] = useState(true);
  const [named, name] = useState(false);
  Object.assign(actions, {
    right: () => move(200),
    back: () => move(40),
    slow: () => setPace('slow'),
    heat: () => heat(true),
    hide: () => show(false),
    name: () => name(true),
  });
  return (
    <View style={{ width: '100%', height: '100%', gap: 10, padding: 10 }}>
      {shown && (
        <View
          label="Mover"
          onPress={() => log.push('press')}
          hoverStyle={{ borderColor: '#ffffff' }}
          transition={{ translateX: pace === 'slow' ? slow : spring, background: 300 }}
          style={{
            ...{ width: 100, height: 40, translateX: x, justifyContent: 'center', alignItems: 'center' },
            ...{ background: warm ? '#00ffff' : '#ff0000' },
          }}
        >
          <View pointerEvents="none" style={{ width: 20, height: 20, background: '#0000ff' }} />
          {named && (
            <TextInput
              label="Name"
              value="Camp"
              onValueChange={(value) => log.push(value)}
              style={{ position: 'absolute', left: 0, top: 10, width: 30, height: 30 }}
            />
          )}
        </View>
      )}
      <View style={{ flexDirection: 'row', gap: 10, alignItems: 'center' }}>
        <Image src={live} style={{ width: 40, height: 40 }} />
        <Image src="picture" style={{ width: 40, height: 40 }} />
        <View style={{ width: 60, height: 40, borderRadius: 12, borderWidth: 2, borderColor: '#ffcc00' }} />
        <Image src="photo" style={{ width: 40, height: 40 }} />
        <View style={{ width: 40, height: 20, background: '#33cc88', opacity: 0.5, scale: 1.5 }} />
      </View>
      <Text style={{ fontSize: 24, color: '#ffffff' }}>Drawn elsewhere</Text>
      <Text style={{ fontSize: 14, color: '#90b4ff' }}>12:45 small print</Text>
    </View>
  );
}

const scene = {
  log,
  messages,
  async open(options: Partial<UIOptions> = {}) {
    root = await createUI({
      canvas,
      clearColor: '#101010',
      scrollMode: 'canvas',
      reducedMotion: false,
      compositor: { software: true },
      assets: { picture: { url: picture, kind: 'vector', width: 40, height: 40 }, photo: { url: photo } },
      onContextLost: () => log.push('lost'),
      onContextRestored: () => log.push('restored'),
      onError: (error) => log.push(String(error)),
      ...options,
    });
    fill('rgba(255, 0, 255, 0.5)');
    const live = present(root.createLiveImage, 'live images')(drawing);
    actions.live = () => {
      fill('#ff8800');
      live.update();
    };
    root.render(<Scene live={live.id} />);
    await root.preloadImages?.(['picture', 'photo']);
    return root.rendererInfo;
  },
  /** The message of what opening it throws. */
  refuse: async (options: 'context' | 'native') => {
    const spare = document.createElement('canvas');
    document.body.append(spare);
    const context = options === 'context' ? present(spare.getContext('webgl'), 'context') : undefined;
    return createUI({ canvas: spare, compositor: true, ...(context ? { context } : { scrollMode: 'native' }) }).then(
      () => undefined,
      (error: unknown) => String(error),
    );
  },
  act: (...names: string[]) => names.forEach((name) => present(actions[name], name)()),
  info: () => root?.rendererInfo,
  destroy: () => root?.destroy(),
  block(ms: number) {
    const end = performance.now() + ms;
    while (performance.now() < end);
  },
};
declare global {
  interface Window {
    scene: typeof scene;
  }
}
window.scene = scene;
