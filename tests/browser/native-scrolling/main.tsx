import { Activity, createRef, useLayoutEffect, useState } from 'react';
import {
  createUI,
  useAnimatedValue,
  createTimeline,
  animate,
  type NodeHandle,
  createScrollHandle,
  createVirtualListHandle,
  ScrollArea,
  VirtualList,
  Text,
  View,
  TextInput,
  TextArea,
  Image,
  Line,
} from '../../../src/index.ts';
import { present } from '../../../src/present.ts';

const timelineLine = createRef<NodeHandle>();
const canvas = present(document.querySelector('canvas'), 'canvas');
const scroll = createScrollHandle();
const virtual = createVirtualListHandle();
const errors: string[] = [];
const hoverEvents: boolean[] = [];
const params = new URLSearchParams(location.search);
if (params.get('kind') === 'viewport-resize') canvas.style.height = '600px';
const root = await createUI({
  canvas,
  scrollMode: 'auto',
  autoStart: false,
  maxDpr: 2,
  profile: true,
  reducedMotion: params.has('follow-motion') ? undefined : params.has('reduced'),
  ...(params.has('budget') ? { nativeScrollBudgetBytes: Number(params.get('budget')) } : {}),
  onError: (error) => errors.push(String(error)),
  ...(params.has('shared') ? { context: present(canvas.getContext('webgl'), 'webgl context') } : {}),
});
let change = (_kind: string) => {};
let bump = () => {};
// A live image (kind=live): a canvas redrawn on demand, shown in the first row.
const liveCanvas = document.createElement('canvas');
liveCanvas.width = liveCanvas.height = 32;
let liveColor = 0;
const live = present(root.createLiveImage, 'createLiveImage')(liveCanvas);
const draw = () => {
  const c = present(liveCanvas.getContext('2d'), '2d context');
  c.fillStyle = `hsl(${(liveColor += 40) % 360} 80% 50%)`;
  c.fillRect(0, 0, 32, 32);
};
const redraw = () => {
  draw();
  live.update();
};
redraw();
// A static raster image (kind=image): a 4 x 4 green PNG.
const STATIC_IMAGE =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAYAAACp8Z5+AAAAEklEQVR4nGNg+M+AghEEGBgAAP0GAf8w4XqVAAAAAElFTkSuQmCC';
let committed = 0;
const regionFocus: string[] = [];
let snap = () => {};
let sampleOffset = () => 0;
const marker = <View style={{ height: 32, flexShrink: 0, background: '#ff0000' }} />;
function App() {
  const [kind, setKind] = useState(params.get('kind') ?? 'simple');
  const offset = useAnimatedValue(0);
  const [selected, select] = useState(-1);
  const [draft, setDraft] = useState('keep selection');
  const [outside, setOutside] = useState(0);
  useLayoutEffect(() => {
    change = setKind;
    snap = () => offset.snapTo(-40);
    sampleOffset = () => offset.value;
    bump = () => setOutside((n) => n + 1);
    committed++;
  });
  const light = params.get('light');
  const mode = kind === 'canvas' ? 'canvas' : kind === 'required' ? 'native' : 'auto';
  const rows = Array.from({ length: 200 }, (_, index) => (
    <View
      key={index}
      id={`row-${index}`}
      label={`Row ${index}${selected === index ? ' selected' : ''}`}
      onPress={() => select(index)}
      tooltip={kind === 'hover-button' && index === 0 ? 'Open' : undefined}
      onHover={kind === 'hover-button' && index === 0 ? (hovered) => hoverEvents.push(hovered) : undefined}
      pressStyle={{ opacity: 0.5 }}
      transition={
        kind === 'transition-hidden'
          ? { opacity: 40, background: 175 }
          : kind.startsWith('transition-')
            ? 100
            : undefined
      }
      style={{
        translateY:
          index === 1
            ? kind === 'follow-row'
              ? offset.linear(-1)
              : kind === 'bound-row'
                ? offset
                : undefined
            : undefined,
        height: 40,
        marginBottom: index === 199 && params.has('margin') ? '10%' : undefined,
        flexShrink: 0,
        opacity: kind === 'transition-hidden' ? 0 : 1,
        glow:
          index !== 7
            ? undefined
            : kind === 'pulse'
              ? { color: '#ffffff', spread: 64, pulse: 1 }
              : kind === 'offset-pulse'
                ? { color: '#ffffff', spread: 4, offsetY: -60, pulse: 1 }
                : undefined,
        backdropBlur: kind === 'invalid-blur' ? Infinity : kind === 'blur' && index === 0 ? 4 : undefined,
        innerGlow:
          kind === 'pointer-light' && index === 0 ? { color: '#fff', sigma: 10, followPointer: true } : undefined,
        background: kind.startsWith('transition-')
          ? kind === 'transition-green'
            ? '#00ff00'
            : '#ff0000'
          : index === selected
            ? '#406080'
            : index % 2
              ? '#182838'
              : '#203040',
      }}
    >
      {index === 0 && kind === 'counter' ? <Text>{outside}</Text> : null}
      <Text>{`Row ${index}${selected === index ? ' selected' : ''}`}</Text>
      {index === 0 && kind === 'live' ? <Image src={live.id} style={{ width: 32, height: 32 }} /> : null}
      {index === 0 && kind === 'image' ? <Image src={STATIC_IMAGE} style={{ width: 32, height: 32 }} /> : null}
    </View>
  ));
  if (kind === 'clipped-regions') {
    const region = (label: string, top: number) => (
      <ScrollArea label={label} scrollMode="canvas" style={{ position: 'absolute', width: 100, height: 80, top }}>
        <View style={{ height: 600, flexShrink: 0 }} />
      </ScrollArea>
    );
    return (
      <View style={{ flex: 1 }}>
        <View style={{ height: 100, overflow: 'hidden' }}>
          {region('Partial clip', 80)}
          {region('Hidden by clip', 100)}
        </View>
        {region('Partial viewport', 220)}
        {region('Off screen', 260)}
      </View>
    );
  }
  if (kind.startsWith('visibility-')) {
    const hidden = outside % 2 === 1;
    return (
      <Activity mode={kind === 'visibility-activity' && hidden ? 'hidden' : 'visible'}>
        <View
          style={{
            flex: 1,
            display: kind === 'visibility-display' && hidden ? 'none' : 'flex',
            opacity: kind === 'visibility-opacity' && hidden ? 0 : 1,
          }}
        >
          <ScrollArea
            label="Rows"
            scrollMode={params.has('canvas') ? 'canvas' : 'auto'}
            scrollHandle={scroll}
            style={{ flex: 1 }}
          >
            {rows}
          </ScrollArea>
        </View>
      </Activity>
    );
  }
  return (
    <View
      style={{
        flex: 1,
        innerGlow:
          light === 'pointer'
            ? { color: '#ffffff', sigma: 12, followPointer: true }
            : light === 'fixed'
              ? { color: '#ffffff', sigma: 12, x: 100, y: 80 }
              : undefined,
      }}
      onHover={
        params.has('focus-on-hover')
          ? (hovered) => {
              if (hovered) root.focus('row-4');
            }
          : undefined
      }
      onPointerUp={params.has('focus-on-release') ? () => root.focus('row-4') : undefined}
      onPointerMove={params.has('focus-on-move') ? () => root.focus('row-4') : undefined}
      onPointerDown={
        params.has('focus-on-start') ? () => root.focus('row-4') : kind === 'gesture' ? () => {} : undefined
      }
    >
      {kind === 'outside' ? (
        <View style={{ height: 24, flexShrink: 0 }}>
          <Text>{`Outside ${outside}`}</Text>
        </View>
      ) : null}
      {kind === 'virtual' ? (
        <VirtualList
          label="Native virtual"
          items={Array.from({ length: 40000 }, (_, i) => i)}
          getItemKey={(i) => i}
          getItemLabel={(i) => `Virtual ${i}`}
          itemHeight={Number(params.get('height') ?? 40)}
          handle={virtual}
          renderItem={(i) => <Text>{`Virtual ${i}`}</Text>}
          style={{ flex: 1 }}
        />
      ) : (
        <ScrollArea
          label="Native rows"
          onFocus={params.has('focus-log') ? () => regionFocus.push('focus') : undefined}
          onBlur={params.has('focus-log') ? () => regionFocus.push('blur') : undefined}
          keyboardScroll={params.has('keys') && kind !== 'key-off'}
          onPress={kind === 'key-press' || params.has('press-region') ? () => select(0) : undefined}
          smoothScrollSteps={params.has('steps')}
          scrollAxis={kind === 'turned' ? 'horizontal' : undefined}
          scrollValue={kind === 'follow-row' ? offset : undefined}
          scrollContent={kind === 'logical' ? { height: 880_000_006, origin: 0 } : undefined}
          scrollMode={mode}
          touchMomentum={params.has('coast')}
          scrollHandle={scroll}
          style={{
            flex: kind === 'viewport-resize' ? undefined : 1,
            height: kind === 'viewport-resize' ? '50%' : undefined,
            scale: kind === 'scale' ? 0.9 : 1,
          }}
        >
          {kind === 'loop-clock' ? (
            <View style={{ height: 64, flexShrink: 0, background: '#000000' }}>
              <View style={{ width: 40, height: 32, background: '#ff0000', breathe: 0.7 }} />
              <View
                style={{
                  position: 'absolute',
                  left: 80,
                  top: 4,
                  width: 24,
                  height: 24,
                  glow: { color: '#008000', spread: 8, pulse: 0.8 },
                }}
              />
              <Line from={[150, 18]} to={[305, 18]} width={10} dash={20} speed={-15} color="#0000ff" />
            </View>
          ) : null}
          {kind === 'progress' ? (
            <>
              <View progressBar={{ color: '#ff0000' }} style={{ height: 8, flexShrink: 0 }} />
              <View
                progressRing={{ color: '#00ff00', width: 4, trackColor: 'transparent' }}
                style={{ width: 40, height: 40, flexShrink: 0 }}
              />
            </>
          ) : null}
          {kind === 'jump' ? (
            <View
              enter={{ translateY: 410, duration: 60000 }}
              style={{ height: 40, flexShrink: 0, background: '#ff0000' }}
            />
          ) : null}
          {kind === 'spill' ? (
            <View style={{ height: 40, flexShrink: 0, breathe: 1 }}>
              <View style={{ position: 'absolute', top: 410, width: 40, height: 40, background: '#ff0000' }} />
            </View>
          ) : null}
          {kind === 'activity' ? <Activity mode={outside % 2 ? 'hidden' : 'visible'}>{marker}</Activity> : null}
          {kind === 'glyphs' ? (
            <Text style={{ fontSize: 80, height: 40, flexShrink: 0, breathe: 1 }}>{'A\nB\nC\nD'}</Text>
          ) : null}
          {kind === 'focus-line' ? <Line id="line" label="Path" focusable from={[0, 500]} to={[120, 800]} /> : null}
          {kind === 'timeline' ? <Line ref={timelineLine} from={[0, 20]} to={[120, 25]} /> : null}
          {kind === 'exiting-line' ? (
            <Line
              from={[0, 20]}
              to={[120, 20]}
              width={6}
              exit={{
                translateY: 600,
                animation: { type: 'timing', curve: 'linear', duration: 1000 },
                reducedMotion: 'keep',
              }}
            />
          ) : null}
          {kind === 'distant-flow' ? <Line from={[0, 310]} to={[120, 330]} dash={8} speed={30} /> : null}
          {kind === 'flow' ? <Line from={[0, 0]} to={[120, 450]} dash={8} speed={30} width={6} /> : null}
          {kind === 'hover-only' ? (
            <View
              label="Hover target"
              onHover={(hovered) => hoverEvents.push(hovered)}
              hoverStyle={{ background: '#00ff00' }}
              style={{ height: 40, flexShrink: 0, background: '#ff0000' }}
            >
              <Text>Hover target</Text>
            </View>
          ) : null}
          {kind === 'unlabeled' ? <View onPress={() => {}} style={{ height: 40, flexShrink: 0 }} /> : null}
          {params.has('step-selection') ? (
            <Text style={{ fontSize: 20, height: 40, flexShrink: 0 }}>Selectable first line</Text>
          ) : null}
          {kind === 'editor' && params.has('multiline') ? (
            <TextArea
              label="Notes"
              value={'line\n'.repeat(30)}
              onValueChange={() => {}}
              style={{ height: 60, flexShrink: 0 }}
            />
          ) : kind === 'editor' ? (
            <TextInput label="Editor" value={draft} onValueChange={setDraft} readOnly={!params.has('editable')} />
          ) : null}
          {kind === 'nested' ? (
            <ScrollArea label="Inner" style={{ height: 80, flexShrink: 0 }}>
              <View style={{ height: 400, flexShrink: 0 }} />
            </ScrollArea>
          ) : null}
          {rows}
          {kind === 'block' || kind === 'leaving-block' ? (
            <View
              block
              label="Blocking overlay"
              exit={kind === 'leaving-block' ? { opacity: 0, duration: 500, reducedMotion: 'keep' } : undefined}
              style={{ position: 'absolute', top: 0, left: 0, width: '100%', height: 40, background: '#804020' }}
            />
          ) : null}
          {kind === 'viewport-resize' ? (
            <View
              label="Percent target"
              onPress={() => {}}
              style={{ position: 'absolute', top: 0, left: 0, width: '100%', height: '50%', background: '#ff0000' }}
            />
          ) : null}
        </ScrollArea>
      )}
      {kind === 'border' || kind === 'meter' ? (
        <View
          pointerEvents="none"
          fill={kind === 'meter' ? 0.5 : undefined}
          style={{
            position: 'absolute',
            top: 0,
            left: 0,
            width: 80,
            height: 50,
            borderColor: kind === 'border' ? '#ffffff' : undefined,
          }}
        />
      ) : null}
      {kind === 'overlap-scroll' ? (
        <ScrollArea
          label="Front"
          scrollMode="canvas"
          style={{ position: 'absolute', left: 0, top: 0, width: 160, height: 100 }}
        >
          <View style={{ height: 600, flexShrink: 0 }} />
        </ScrollArea>
      ) : null}
      {kind === 'cursor' || kind === 'pass-cursor' || kind === 'region' ? (
        <View
          label="Overlay target"
          cursor={kind === 'region' ? undefined : 'pointer'}
          role={kind === 'region' ? 'region' : undefined}
          pointerEvents={kind === 'pass-cursor' ? 'none' : 'auto'}
          style={{ position: 'absolute', top: 0, left: 0, width: 160, height: 100 }}
        />
      ) : null}
      {kind.startsWith('overlay-') ? (
        <View
          pointerEvents="none"
          style={{
            position: 'absolute',
            top: 0,
            left: 0,
            width: 200,
            height: kind === 'overlay-clipped' ? 50 : 200,
            overflow: kind === 'overlay-clipped' ? 'hidden' : 'visible',
          }}
        >
          {kind === 'overlay-scaled' ? (
            <View style={{ position: 'absolute', top: 350, width: 0, height: 0, scale: 2 }}>
              <View style={{ width: 0, height: 0 }}>
                <Line label="Overlay stroke" from={[0, -100]} to={[100, -100]} width={4} />
              </View>
            </View>
          ) : kind === 'overlay-blur' ? (
            <View style={{ position: 'absolute', left: 324, top: 20, width: 60, height: 72, backdropBlur: 6 }} />
          ) : kind === 'overlay-flare' ? (
            <View
              style={{
                position: 'absolute',
                left: 324,
                top: 20,
                width: 60,
                height: 72,
                background: '#ff0000',
                edges: { bottom: { start: { shape: 'flare', radius: 24 } } },
              }}
            />
          ) : kind === 'overlay-offset' ? (
            <View
              style={{
                position: 'absolute',
                top: 300,
                width: 40,
                height: 20,
                glow: { color: '#fff', spread: 4, offsetY: -100 },
              }}
            />
          ) : kind === 'overlay-glow' ? (
            <View
              style={{ position: 'absolute', top: 250, width: 40, height: 20, glow: { color: '#fff', spread: 48 } }}
            />
          ) : kind === 'overlay-glyphs' ? (
            <Text style={{ position: 'absolute', top: -55, height: 20, fontSize: 48 }}>{'A\nB'}</Text>
          ) : (
            <Line label="Overlay stroke" from={[0, 100]} to={[200, 100]} width={4} />
          )}
        </View>
      ) : null}
      {kind.startsWith('retire-') ? (
        <View
          style={{ position: 'absolute', top: 0, left: 0, width: 160, height: 100 }}
          exit={{ opacity: 0, duration: 500, reducedMotion: 'keep' }}
        >
          <View
            label="Retiring overlay"
            onPress={() => {}}
            style={{
              width: 160,
              height: 100,
              background: kind === 'retire-fill' ? '#ff0000' : undefined,
              backdropBlur: kind === 'retire-blur' ? 6 : undefined,
            }}
          />
        </View>
      ) : null}
      {kind === 'key-modal' ? (
        <View modal style={{ position: 'absolute', top: 0, left: 0, width: 200, height: 100 }}>
          <View label="Close dialog" onPress={() => setKind('auto')} style={{ height: 40 }} />
        </View>
      ) : null}
      {kind === 'veil' ? (
        <View
          pointerEvents="box-none"
          style={{ position: 'absolute', top: 0, left: 0, width: '100%', height: '100%' }}
        />
      ) : null}
      {kind === 'overlap' ? (
        <View
          label="Overlay"
          onPress={() => {}}
          style={{ position: 'absolute', top: 0, left: 0, width: 160, height: 100, background: '#ff0000' }}
        />
      ) : null}
    </View>
  );
}
root.render(<App />);
const frame = () => {
  const result = root.frame();
  present(document.querySelector('output'), 'output').textContent = JSON.stringify({
    committed,
    scroll: scroll.getSnapshot(),
    virtual: virtual.scroll.getSnapshot(),
    errors,
    hoverEvents,
  });
  return result;
};
let raf = 0;
const destroy = () => {
  cancelAnimationFrame(raf);
  root.destroy();
};
const nativeScrolling = {
  root,
  get committed() {
    return committed;
  },
  scroll,
  virtual,
  errors,
  hoverEvents,
  snap: () => snap(),
  sampleOffset: () => sampleOffset(),
  frame,
  lineMotion: () =>
    createTimeline(
      animate(
        timelineLine,
        { translateY: [0, 600] },
        { type: 'timing', duration: 100, curve: 'linear', reducedMotion: 'keep' },
      ),
    ),
  pause: () => cancelAnimationFrame(raf),
  contextLoss: present(
    present(canvas.getContext('webgl'), 'webgl context').getExtension('WEBGL_lose_context'),
    'WEBGL_lose_context',
  ),
  destroy,
  regionFocus,
  change: (kind: string) => change(kind),
  bump: () => bump(),
  redraw,
  invalidateLive() {
    draw();
    root.invalidateImages([live.id]);
  },
  second: async () => {
    const surface = document.createElement('canvas');
    surface.style.cssText = 'display:block;width:240px;height:160px';
    document.body.append(surface);
    const handle = createScrollHandle();
    const ui = await createUI({ canvas: surface, scrollMode: 'auto', autoStart: false, maxDpr: 1 });
    let ready = () => {};
    const committed = new Promise<void>((resolve) => {
      ready = resolve;
    });
    function Second() {
      useLayoutEffect(ready, []);
      return (
        <ScrollArea label="Second rows" scrollHandle={handle} style={{ flex: 1 }}>
          <View style={{ height: 4000, flexShrink: 0, background: '#405060' }} />
        </ScrollArea>
      );
    }
    ui.render(<Second />);
    await committed;
    ui.frame();
    return { root: ui, scroll: handle };
  },
};
export type Harness = { nativeScrolling: typeof nativeScrolling };
Object.assign(window, { nativeScrolling } satisfies Harness);
raf = requestAnimationFrame(function tick() {
  try {
    frame();
    raf = requestAnimationFrame(tick);
  } catch (error) {
    errors.push(String(error));
    present(document.querySelector('output'), 'output').textContent = JSON.stringify({ errors });
  }
});
