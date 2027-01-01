import { useState } from 'react';
import {
  createUI,
  createUIHost,
  Image,
  ScrollArea,
  Text,
  TextInput,
  View,
  type UIHost,
  type UIHostOptions,
  type UIOptions,
  type UIRoot,
} from '../../../src/index.ts';
import { present } from '../../../src/present.ts';

// Counts what reaches the graphics card, across every context of the page.
const counts = { contexts: 0, programs: 0, fonts: 0, copies: 0, layouts: 0 };
const surfaces: WebGLRenderingContext[] = [];
const { getContext } = HTMLCanvasElement.prototype;
HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, ...args: [string]) {
  const context: unknown = Reflect.apply(getContext, this, args);
  for (const Kind of [WebGLRenderingContext, WebGL2RenderingContext])
    if (context instanceof Kind && !surfaces.some((known) => known === context)) {
      counts.contexts++;
      surfaces.push(context);
    }
  return context;
} as typeof getContext;
for (const { prototype } of [WebGLRenderingContext, WebGL2RenderingContext]) {
  const { linkProgram, texImage2D } = prototype;
  prototype.linkProgram = function (program) {
    counts.programs++;
    linkProgram.call(this, program);
  };
  prototype.texImage2D = function (this: WebGLRenderingContext, ...args: unknown[]) {
    const source = args.at(-1);
    if (source instanceof ImageBitmap && source.width >= 512) counts.fonts++;
    Reflect.apply(texImage2D, this, args);
  } as typeof texImage2D;
}
const { drawImage } = CanvasRenderingContext2D.prototype;
CanvasRenderingContext2D.prototype.drawImage = function (this: CanvasRenderingContext2D, ...args: unknown[]) {
  if (args[0] instanceof HTMLCanvasElement && surfaces.some(({ canvas }) => canvas === args[0])) counts.copies++;
  Reflect.apply(drawImage, this, args);
} as typeof drawImage;
const { compile } = WebAssembly;
WebAssembly.compile = (source) => {
  counts.layouts++;
  return compile(source);
};

const log: string[] = [];
const paints = new Map<string, () => void>();
const hosts: UIHost[] = [];
const roots = new Map<string, UIRoot>();
const acts = new Map<string, Record<string, () => void>>();
const stage = present(document.querySelector<HTMLElement>('#stage'), 'stage');
const colors = ['#ff0000', '#00ff00', '#0000ff', '#ffff00', '#ff00ff'] as const;

function Scene({ name, color }: { name: string; color: string }) {
  const [count, setCount] = useState(0);
  const [failing, fail] = useState(false);
  const [text, setText] = useState('');
  const [size, resize] = useState(20);
  acts.set(name, {
    fail: () => fail(true),
    count: () => setCount((count) => count + 1),
    grow: () => resize(40),
  });
  if (failing) throw new Error(`${name} failed`);
  return (
    <View style={{ width: '100%', height: '100%', background: color }}>
      <View style={{ width: size, height: 20, background: '#ffffff' }} />
      <Image src="hook" style={{ position: 'absolute', width: 1, height: 1 }} />
      <View
        focusable
        label={`Press ${name}`}
        onPress={() => {
          setCount(count + 1);
          log.push(`press ${name}`);
        }}
        style={{ width: size + 40, height: 20, background: '#000000' }}
      >
        <Text style={{ fontSize: 12, color: '#ffffff' }}>{`${name} ${count}`}</Text>
      </View>
      <TextInput label={`Field ${name}`} value={text} onValueChange={setText} style={{ width: 100, height: 20 }} />
    </View>
  );
}
function Region({ color }: { color: string }) {
  return (
    <ScrollArea label="Region" style={{ width: '100%', height: '100%' }}>
      {Array.from({ length: 10 }, (_, i) => (
        <View key={i} style={{ height: 40, flexShrink: 0, background: i % 2 ? '#ffffff' : color }} />
      ))}
    </ScrollArea>
  );
}
const picture = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="#00ffff"/></svg>')}`;

const page = {
  counts,
  log,
  async host(options: Omit<UIHostOptions, 'onSlowFrame'> = {}) {
    const host = await createUIHost({
      ...options,
      onContextLost: () => log.push('host lost'),
      onContextRestored: () => log.push('host restored'),
      onError: (error) => log.push(`host ${String(error)}`),
      onSlowFrame: ({ root, ms }) => {
        if (ms > 50) log.push(`slow ${root}`);
      },
    });
    hosts.push(host);
    return hosts.length - 1;
  },
  /** Opens a root on a canvas of its own. Without a host it has its own context. */
  async open(
    name: string,
    host?: number,
    { scene = 'plain', color = '#ff0000', css = '' } = {},
    options: Partial<UIOptions> = {},
  ) {
    const box = document.createElement('div');
    box.style.cssText = css;
    const canvas = document.createElement('canvas');
    canvas.ariaLabel = name;
    box.append(canvas);
    stage.append(box);
    const root = await createUI({
      canvas,
      ...(host === undefined ? {} : { host: present(hosts[host], 'host'), name }),
      reducedMotion: true,
      assets: (id) => {
        if (id === 'picture') return { url: picture, kind: 'vector', width: 40, height: 40 };
        paints.get(name)?.();
        return undefined;
      },
      onError: (error) => log.push(`${name}: ${error instanceof Error ? error.message : String(error)}`),
      onContextLost: () => log.push(`${name} lost`),
      onContextRestored: () => log.push(`${name} restored`),
      ...options,
    });
    roots.set(name, root);
    root.render(
      scene === 'region' ? (
        <Region color={color} />
      ) : scene === 'image' ? (
        <Image src="picture" style={{ width: '100%', height: '100%' }} />
      ) : (
        <Scene name={name} color={color} />
      ),
    );
    return root.rendererInfo;
  },
  async many(count: number, host?: number) {
    await Promise.all(
      Array.from({ length: count }, (_, i) => page.open(`R${i}`, host, { color: colors[i % colors.length] ?? '' })),
    );
  },
  act: (name: string, action: string) => present(present(acts.get(name), name)[action], action)(),
  frame: (name: string) => present(roots.get(name), name).frame(),
  stop: (name: string) => present(roots.get(name), name).stop(),
  start: (name: string) => present(roots.get(name), name).start(),
  destroy: (name: string) => present(roots.get(name), name).destroy(),
  destroyHost: (host = 0) => present(hosts[host], 'host').destroy(),
  /** Runs the application's image resolver, which a root calls while it paints. */
  during(name: string, action: 'fail' | 'wait' | { frame: string }) {
    paints.set(name, () => {
      if (action === 'fail') throw new Error(`${name} cannot draw`);
      if (action === 'wait') {
        const end = performance.now() + 60;
        while (performance.now() < end);
      } else {
        try {
          page.frame(action.frame);
        } catch (error) {
          log.push(String(error));
        }
      }
    });
    page.act(name, 'count');
  },
  refuse: (options: Record<string, unknown>, host = 0) =>
    createUI({ canvas: document.createElement('canvas'), host: present(hosts[host], 'host'), ...options }).then(
      () => 'accepted',
      (error: unknown) => (error instanceof Error ? error.message : String(error)),
    ),
  /** Calls the browser's own way to lose and restore the first context. */
  lose: () => present(extension(), 'extension').loseContext(),
  restore: () => present(extension(), 'extension').restoreContext(),
  contextLost: (index = 0) => surfaces[index]?.isContextLost(),
};
let found: WEBGL_lose_context | null | undefined;
const extension = () => (found ??= surfaces[0]?.getExtension('WEBGL_lose_context'));
declare global {
  interface Window {
    hosting: typeof page;
  }
}
window.hosting = page;
