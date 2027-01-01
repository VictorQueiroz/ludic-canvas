// The page's half: React, Yoga, text, input, text fields and accessibility. It sends layer frames and the
// motion that starts with them, and never draws.
import { createElement } from 'react';
import {
  CommandRenderer,
  DRAW_COMMAND_STRIDE as stride,
  DrawOp,
  Font,
  FontBook,
  createHeadlessHost,
  createPortableUI,
} from '../../../../src/core.ts';
import type { DrawFrame, SemanticNode } from '../../../../src/core.ts';
import { defaultAssets } from '../../../../src/defaults.ts';
import { layerTransform, type LayerTransform } from '../../../../src/platform/layer-geometry.ts';
import { YogaLayout } from '../../../../src/wasm/layout.ts';
import { createFrameQueue, createQueueWriter } from '../shared-frames.ts';
import { clock, createDrawing, height, loadFont, scale, width } from '../shared.ts';
import { flingPath, rest, springPath, type Path } from './motion.ts';
import type { FromCompositor, Pace, Region, Report, Spring, ToCompositor } from './protocol.ts';
import { createScene, field, list, listFieldRow, scrollLimit } from './scene.tsx';
import { properties } from './webgl.ts';

export interface Options {
  /** `page` is today's renderer on the page's thread. */
  mode: 'page' | 'compositor';
  transport?: 'transfer' | 'shared';
  /**
   * How the text fields keep up with what the compositor draws under them: positions reported by the
   * compositor, the page's own copy of the motion each frame, or a browser animation made from that copy.
   * With `together` that animation also moves the field's pixels, which get a canvas of their own.
   */
  follow?: 'report' | 'mirror' | 'animation' | 'together';
  lead?: number;
  pace?: Pace;
}

const spin = (ms: number) => {
  const end = performance.now() + ms;
  while (performance.now() < end);
};
const [translateX, translateY] = [properties.indexOf('translateX'), properties.indexOf('translateY')];

/** A DOM text field over the canvas, and the green marker the measurements compare with the canvas's. */
function createEditor(parent: HTMLElement, id: string, x: number, y: number) {
  const box = document.createElement('div');
  box.style.cssText = `position:absolute;left:${x}px;top:${y}px;width:${field.width}px;height:${field.height}px;will-change:transform`;
  const marker = document.createElement('div');
  marker.style.cssText = 'position:absolute;left:16px;top:0;width:16px;height:16px;background:#00ff00';
  const input = document.createElement('input');
  input.id = id;
  input.setAttribute('aria-label', id);
  input.style.cssText =
    'position:absolute;inset:0;box-sizing:border-box;border:0;outline:0;background:transparent;color:#d5e6f5;padding:0 0 0 44px;font:16px system-ui';
  box.append(marker, input);
  parent.append(box);
  let animation: Animation | undefined;
  return {
    box,
    input,
    place(dx: number, dy: number) {
      animation?.cancel();
      animation = undefined;
      box.style.transform = `translate(${dx}px,${dy}px)`;
    },
    /** Hands the rest of the motion to the browser, which can play it without the page. */
    play(horizontal: Path, vertical: Path, from: number) {
      const end = Math.max(horizontal.start + horizontal.duration, vertical.start + vertical.duration);
      const duration = Math.max(1, end - from);
      const count = Math.max(1, Math.ceil(duration / (1000 / 120)));
      const frames = Array.from({ length: count + 1 }, (_, index) => {
        const at = from + (duration * index) / count;
        return { transform: `translate(${horizontal.at(at).value}px,${vertical.at(at).value}px)` };
      });
      const next = box.animate(frames, { duration, fill: 'forwards', easing: 'linear' });
      next.startTime = from - performance.timeOrigin;
      animation?.cancel();
      animation = next;
    },
  };
}

/** Semantics as elements a screen reader can find. Text fields above are already elements. */
function createMirror(parent: HTMLElement) {
  const elements = new Map<number, HTMLElement>();
  return (nodes: readonly SemanticNode[]) => {
    const live = new Set<number>();
    for (const { key, role, label, x, y, width: w, height: h } of nodes) {
      live.add(key);
      let element = elements.get(key);
      if (!element) {
        element = document.createElement('div');
        elements.set(key, element);
        parent.append(element);
      }
      if (role === 'text') element.textContent = label;
      else {
        element.setAttribute('role', role);
        element.setAttribute('aria-label', label);
      }
      element.style.cssText = `position:absolute;opacity:0;pointer-events:none;overflow:hidden;left:${x}px;top:${y}px;width:${w}px;height:${h}px`;
    }
    for (const [key, element] of elements)
      if (!live.has(key)) {
        element.remove();
        elements.delete(key);
      }
  };
}

export async function openPrototype({
  mode,
  transport = 'transfer',
  follow = 'animation',
  lead = 0,
  pace = 'frames',
}: Options) {
  const canvas = document.createElement('canvas');
  canvas.style.cssText = `position:absolute;left:0;top:0;width:${width}px;height:${height}px`;
  const overlay = document.createElement('div');
  overlay.style.cssText = `position:absolute;left:0;top:0;width:${width}px;height:${height}px;overflow:hidden`;
  document.body.replaceChildren(canvas, overlay);
  const startedAt = performance.now();
  const [font, layout, shaders] = await Promise.all([
    loadFont(),
    YogaLayout.load(defaultAssets.layout),
    Promise.all(['vertex.glsl', 'fragment.glsl'].map(async (name) => (await fetch(name)).text())),
  ]);
  const hosted = mode === 'compositor';
  const scene = createScene(hosted);
  const host = createHeadlessHost({ width, height, scale });
  const reports: Report[] = [];
  const pageFrames: { at: number; ms: number; position: number }[] = [];
  const commits: { id: number; at: number; ms: number; bytes: number }[] = [];
  /** When each edit's key was pressed and when its field had the new value. */
  const edits: { pressed: number; edited: number }[] = [];

  // The page's picture of the presentation: each layer's geometry, and the paths its properties follow.
  const paths = new Map<string, Path>();
  const layers = new Map<number, { parent?: number; record: Float32Array }>();
  const ids = { list: 0, field: 0 };
  let offset = rest(0);
  const pose = (layer: number, property: number) => paths.get(`${layer}:${property}`);
  const placed = new Map<number, LayerTransform>();
  function transforms(now: number): Record<number, LayerTransform> {
    placed.clear();
    for (const [id, { parent, record }] of layers) {
      const at = (index: number) => record[index] ?? 0;
      const value = (property: number) =>
        id === ids.list && property === translateY
          ? -offset.at(now).value * scale
          : (pose(id, property)?.at(now).value ?? at(8 + property));
      const layer = {
        ...{ x: at(2), y: at(3), w: at(4), h: at(5), anchorX: at(6), anchorY: at(7), cornerRadius: 0, clip: false },
        ...{ opacity: value(0), translateX: value(1), translateY: value(2) },
        ...{ scaleX: value(3), scaleY: value(4), rotation: value(5) },
      };
      placed.set(id, layerTransform(layer, scale, parent === undefined ? undefined : placed.get(parent)));
    }
    return Object.fromEntries(placed);
  }

  const fields = document.createElement('div');
  const viewport = document.createElement('div');
  viewport.style.cssText = `position:absolute;left:${list.x}px;top:${list.y}px;width:${list.width}px;height:${list.height}px;overflow:hidden`;
  const semantics = document.createElement('div');
  overlay.append(semantics, fields, viewport);
  const moving = createEditor(fields, 'Name', field.x, field.y);
  const inList = createEditor(viewport, 'Filter', 0, listFieldRow * list.row);
  for (const { input } of [moving, inList])
    input.addEventListener('input', (event) => {
      edits.push({ pressed: performance.timeOrigin + event.timeStamp, edited: clock() });
      scene.update({ value: input.value });
      requestFrame();
    });
  host.syncSemantics = createMirror(semantics);

  let commit: (frame: DrawFrame) => void = () => {};
  let begin = 0;
  const drawing = hosted ? undefined : await createDrawing(canvas, font);
  const renderer = drawing?.batch ?? new CommandRenderer((frame) => commit(frame), { version: 2, motion: true });
  const face =
    drawing?.face ??
    new Font('default', 0, font.json, {
      handle: {},
      width: font.json.atlas.width,
      height: font.json.atlas.height,
      bytes: 0,
    });
  const fonts = new FontBook();
  fonts.add(face);
  if (hosted) host.presentedTransforms = () => transforms(clock());
  const root = createPortableUI({
    host,
    renderer,
    layout,
    fonts,
    onError: (error) => {
      throw error;
    },
  });

  let worker: Worker | undefined;
  let post = (_message: ToCompositor, _transfer?: Transferable[]) => {};
  let captured: ((pixels: Uint8Array) => void) | undefined;
  let adopted: (() => void) | undefined;
  let publish: ReturnType<typeof createQueueWriter> | undefined;
  if (hosted) {
    const remote = (worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' }));
    post = (message, transfer = []) => remote.postMessage(message, transfer);
    const ready = new Promise<void>((done, fail) => {
      remote.onerror = (event) => fail(new Error(event.message));
      remote.onmessage = ({ data }: MessageEvent<FromCompositor>) => {
        if (data.type === 'ready') done();
        else if (data.type === 'adopted') adopted?.();
        else if (data.type === 'pixels') captured?.(data.pixels);
        else {
          reports.push(data);
          if (follow !== 'report') return;
          const [x = 0, y = 0, scrolled = 0] = data.values;
          moving.place(x / scale, y / scale);
          inList.place(0, scrolled / scale);
        }
      };
    });
    const surface = canvas.transferControlToOffscreen();
    const [vertex = '', fragment = ''] = shaders;
    post(
      {
        type: 'start',
        canvas: surface,
        width: width * scale,
        height: height * scale,
        wasm: new URL('compositor.wasm', location.href).href,
        shaders: { vertex, fragment },
        atlas: font.blob,
        watch: [],
        lead,
        pace,
      },
      [surface],
    );
    await ready;
    if (transport === 'shared') {
      const buffer = createFrameQueue();
      publish = createQueueWriter(buffer);
      post({ type: 'follow', buffer });
    }
  }

  let lastSprings: Spring[] = [];
  let springsAt = 0;
  let commitId = 0;
  /** Commits the shared queue had no room for, oldest first. */
  const waiting: { id: number; commands: Float32Array }[] = [];
  function flush() {
    for (let next; (next = waiting[0]) && publish?.(next.id, next.commands);) waiting.shift();
    if (waiting.length) setTimeout(flush, 4);
  }
  let full = new Float32Array(0);
  commit = ({ commands, animations = [] }) => {
    // The first frame has no earlier one to refer to, so it stands alone.
    if (commands.length && !full.length) full = commands.slice();
    const at = clock();
    const regions: Region[] = [];
    const stack: number[] = [];
    layers.clear();
    for (let index = 0; index < commands.length; index += stride) {
      const op = commands[index];
      if (op === DrawOp.LayerClose) stack.pop();
      if (op !== DrawOp.LayerOpen && op !== DrawOp.LayerReuse) continue;
      const record = commands.slice(index, index + stride);
      const id = record[1] ?? 0;
      layers.set(id, { ...(stack.length ? { parent: stack.at(-1) ?? 0 } : {}), record });
      if (op === DrawOp.LayerOpen) stack.push(id);
      if (record[4] === list.contentWidth * scale) {
        ids.list = id;
        regions.push({ layer: id, limit: scrollLimit * scale });
      }
      if (record[4] === field.width * scale) ids.field = id;
    }
    const springs = animations.map(({ layer, property, from, target, spec }): Spring => {
      const index = properties.findIndex((name) => name === property);
      if (index < 0 || typeof target !== 'number') throw new Error(`Unexpected motion of ${property}`);
      const spring = spec?.type === 'spring' && 'response' in spec ? spec : undefined;
      const { response, dampingFraction: damping = 1 } = spring ?? {};
      const key = `${layer}:${index}`;
      const previous = paths.get(key) ?? rest(typeof from === 'number' ? from : target);
      paths.set(key, response === undefined ? rest(target) : springPath(previous, target, response, damping, at));
      return {
        ...{ layer, property: index, target, damping },
        from: typeof from === 'number' ? from : target,
        ...(response === undefined ? {} : { response }),
      };
    });
    if (springs.length) [lastSprings, springsAt] = [springs, at];
    // Borrowed until the next frame, so the compositor gets a copy.
    const id = ++commitId;
    if (publish) {
      if (waiting.length || !publish(id, commands)) {
        waiting.push({ id, commands: commands.slice() });
        if (waiting.length === 1) flush();
      }
      if (springs.length || regions.length) post({ type: 'motion', id, springs, regions, at });
    } else {
      const copy = commands.slice();
      post({ type: 'commit', id, commands: copy, springs, regions, at }, [copy.buffer]);
    }
    if (springs.some(({ layer }) => layer === ids.field)) followField(at);
    commits.push({ id, at, ms: performance.now() - begin, bytes: commands.byteLength });
  };
  const deviceless = (path: Path): Path => ({
    ...path,
    at(time) {
      const { value, velocity } = path.at(time);
      return { value: value / scale, velocity: velocity / scale };
    },
  });
  function followField(at: number) {
    if (follow !== 'animation' && follow !== 'together') return;
    const [x, y] = [translateX, translateY].map((property) => deviceless(pose(ids.field, property) ?? rest(0)));
    if (x && y) moving.play(x, y, at);
  }

  let scheduled = false;
  let animateUntil = 0;
  function requestFrame() {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(tick);
  }
  function tick(time: number) {
    scheduled = false;
    begin = performance.now();
    if (drawing) {
      // Today's canvas scrolling: the same path, sampled by the page's own frame.
      if (offset.duration) scene.handle.scrollTo(offset.at(performance.timeOrigin + time).value);
      drawing.clear();
    }
    root.frame(time);
    if (!hosted)
      pageFrames.push({
        at: clock(),
        ms: performance.now() - begin,
        position: offset.at(performance.timeOrigin + time).value,
      });
    if (follow === 'mirror' && hosted) {
      const at = performance.timeOrigin + time + lead;
      moving.place(
        (pose(ids.field, translateX)?.at(at).value ?? 0) / scale,
        (pose(ids.field, translateY)?.at(at).value ?? 0) / scale,
      );
      inList.place(0, -offset.at(at).value);
    }
    if (clock() >= animateUntil) return;
    if (hosted && follow !== 'mirror') setTimeout(requestFrame, 100);
    else requestFrame();
  }
  /** Motion needs no page frames, so the page draws none. It only refreshes accessibility bounds now and then. */
  const keepDrawing = (ms: number) => {
    animateUntil = Math.max(animateUntil, clock() + ms);
    requestFrame();
  };

  root.render(createElement(scene.App));
  // React commits in its own task. Draw once there is an interface to draw.
  while (!semantics.childElementCount) {
    await new Promise((done) => setTimeout(done, 0));
    tick(performance.now());
  }
  if (hosted) {
    post({
      type: 'watch',
      watch: [
        { layer: ids.field, property: translateX },
        { layer: ids.field, property: translateY },
        { layer: ids.list, property: translateY },
      ],
    });
    while (!reports.length) await new Promise((done) => setTimeout(done, 1));
  }
  if (follow === 'together') {
    const pixels = document.createElement('canvas');
    pixels.width = field.width * scale;
    pixels.height = field.height * scale;
    pixels.style.cssText = `position:absolute;left:0;top:0;width:${field.width}px;height:${field.height}px`;
    moving.box.prepend(pixels);
    const surface = pixels.transferControlToOffscreen();
    const done = new Promise<void>((resolve) => (adopted = resolve));
    post({ type: 'adopt', layer: ids.field, canvas: surface, x: field.x * scale, y: field.y * scale }, [surface]);
    await done;
  }
  const startup = performance.now() - startedAt;
  return {
    startup,
    ids,
    editors: { moving, inList },
    /** Springs every card and the first field to its other place. */
    toggle() {
      scene.update({ open: !scene.read().open });
      keepDrawing(3000);
    },
    count() {
      scene.update({ count: scene.read().count + 1 });
      requestFrame();
    },
    fling(velocity: number) {
      const at = clock();
      offset = flingPath(offset, velocity, scrollLimit, at);
      post({ type: 'fling', layer: ids.list, velocity: velocity * scale, at });
      if (hosted && (follow === 'animation' || follow === 'together')) {
        const { start, duration, at: read } = offset;
        inList.play(rest(0), { start, duration, at: (time) => ({ value: -read(time).value, velocity: 0 }) }, at);
      }
      keepDrawing(offset.duration);
    },
    logs: () => ({ reports, pageFrames, commits, edits }),
    clear() {
      reports.length = pageFrames.length = commits.length = edits.length = 0;
    },
    semantics: () => semantics.childElementCount,
    /** Keeps the page busy for `ms` of every `every`, or once if there is no `every`, from `after` on. */
    load(after: number, ms: number, every?: number) {
      const until = clock() + 2500;
      const next = () => {
        spin(ms);
        if (every !== undefined && clock() < until) setTimeout(next, every - ms);
      };
      setTimeout(next, after);
    },
    /** The committed frame and the motion a native host needs to draw the same thing. */
    springs: () => lastSprings,
    /** When the last spring and the last coast began. */
    started: () => [springsAt, offset.start] as const,
    record: () => ({ commands: full, ...ids, limit: scrollLimit * scale }),
    async capture(at: number) {
      if (drawing) {
        const { gl } = drawing;
        drawing.clear();
        root.frame(performance.now());
        const pixels = new Uint8Array(width * height * scale * scale * 4);
        gl.readPixels(0, 0, width * scale, height * scale, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        return pixels;
      }
      const result = new Promise<Uint8Array>((done) => (captured = done));
      post({ type: 'capture', at });
      return result;
    },
    close() {
      worker?.terminate();
      root.destroy();
    },
  };
}
export type Prototype = Awaited<ReturnType<typeof openPrototype>>;
Object.assign(window, { openPrototype });
