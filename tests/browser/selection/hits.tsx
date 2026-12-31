import { TextSelectionManager } from '../../../src/browser/text-selection.ts';
import { HostNode } from '../../../src/runtime/nodes.ts';
import { LightingPointers } from '../../../src/runtime/lighting-pointers.ts';
import {
  createScrollHandle,
  ScrollArea,
  Button,
  Image,
  View,
  Text,
  type ScrollHandle,
  type UIRoot,
} from 'ludic-canvas';
import { present } from '../../../src/present.ts';

const source = document.createElement('canvas');
source.width = source.height = 4;
present(source.getContext('2d'), '2d context').fillRect(0, 0, 4, 4);
const opaque = source.toDataURL();

const actions = {
  renderHint(root: UIRoot, ancestor: boolean) {
    const gestures: string[] = [];
    Object.assign(window, { hintGestures: gestures });
    root.render(
      <View
        tooltip={ancestor ? 'Container' : undefined}
        style={{ width: 240, height: 60 }}
        onPointerDown={() => gestures.push('down')}
        onPointerMove={(event) => {
          if (event.buttons) gestures.push('drag');
        }}
        onPointerUp={() => gestures.push('up')}
      >
        <Text
          tooltip={ancestor ? undefined : 'Text'}
          style={{ width: 220, fontSize: 20 }}
          userSelect="text"
          onLayout={() => Object.assign(window, { hintReady: true })}
        >
          Select this label
        </Text>
      </View>,
    );
  },
  renderTrack(root: UIRoot, passThrough: boolean) {
    const scroll = createScrollHandle();
    root.stop();
    root.render(
      <ScrollArea
        label="Selectable rows"
        scrollMode="canvas"
        scrollHandle={scroll}
        pointerEvents={passThrough ? 'box-none' : 'auto'}
        style={{ width: 200, height: 100 }}
      >
        <View style={{ width: 400, height: 400, flexShrink: 0 }} block>
          <Text style={{ fontSize: 20 }}>A long line of selectable text across the track.</Text>
        </View>
      </ScrollArea>,
    );
    Object.assign(window, { trackScroll: scroll });
  },
  renderHits(root: UIRoot, append = false) {
    const style = { position: 'absolute', left: 0, top: 0, fontSize: 40 } as const;
    root.render(
      <View style={{ width: 400, height: 250 }}>
        <View block style={{ position: 'absolute', left: 0, top: 0, width: 200, height: 50, background: '#fff' }} />
        <Text style={style} zIndex={2}>
          Front
        </Text>
        <Text style={style}>Behind</Text>
        <Text style={{ ...style, top: 100 }} onLayout={() => Object.assign(window, { hitsReady: true })}>
          {append ? 'Changed' : 'W next\nBravo'}
        </Text>
        <Text style={{ ...style, top: 250, height: 10, overflow: 'hidden' }}>Clipped</Text>
        <Text style={{ ...style, top: 320 }}>OriginalLettersWWWW</Text>
        <View pointerEvents="none" style={{ position: 'absolute', top: 320, width: 200, height: 50 }}>
          <View style={{ width: 60, height: 50, background: '#fff' }} />
        </View>
        <View
          pointerEvents="box-none"
          style={{ position: 'absolute', top: 320, left: 60, width: 60, height: 50, background: '#fff' }}
        />
        <Image src={opaque} style={{ position: 'absolute', top: 320, left: 120, width: 50, height: 50 }} />
        <Text userSelect="none" style={{ ...style, top: 320, left: 180, width: 200 }}>
          W
        </Text>
        {append ? (
          <Text style={{ ...style, top: 160 }} onLayout={() => Object.assign(window, { appended: true })}>
            Update
          </Text>
        ) : null}
      </View>,
    );
  },

  renderParagraph(root: UIRoot, text = 'words here\n'.repeat(45), fontSize = 12) {
    const ref = {
      ref: (node: unknown) => {
        if (node instanceof HostNode) window.paragraph = node;
      },
    };
    root.render(
      <Text
        {...ref}
        style={{ width: 260, height: 700, fontSize }}
        onLayout={() => Object.assign(window, { paragraphReady: true })}
      >
        {text}
      </Text>,
    );
  },

  nativeEdges(root: UIRoot) {
    const scroll = createScrollHandle();
    root.render(
      <ScrollArea
        label="Edge labels"
        scrollHandle={scroll}
        scrollMode="native"
        style={{ marginTop: 80, width: 240, height: 100 }}
      >
        <View style={{ height: 300, flexShrink: 0, justifyContent: 'space-between' }}>
          <Text style={{ fontSize: 20 }}>I</Text>
          <Text style={{ fontSize: 20, textAlign: 'right' }}>Evening</Text>
        </View>
      </ScrollArea>,
    );
    Object.assign(window, { edgeScroll: scroll });
  },
  nativeLabels(root: UIRoot, mode: 'native' | 'canvas' = 'native') {
    const press = () => {
      window.presses = (window.presses ?? 0) + 1;
    };
    root.render(
      <ScrollArea label="Labels" tooltip="Labels" scrollMode={mode} style={{ height: 150, width: 300 }}>
        <Button label="Selectable" onPress={press} style={{ height: 50, flexShrink: 0 }}>
          <Text userSelect="text" style={{ fontSize: 20 }}>
            Target
          </Text>
        </Button>
        <Button label="Default" onPress={press} style={{ height: 50, flexShrink: 0 }}>
          <Text>Normal</Text>
        </Button>
        <View style={{ height: 500, flexShrink: 0 }} />
      </ScrollArea>,
    );
  },

  selectionProbes() {
    const node = present(window.paragraph, 'paragraph');
    let calls = 0;
    const noop = () => {};
    const manager = new TextSelectionManager(
      document.createElement('canvas'),
      document.createElement('div'),
      { visible: [node] } as import('../../../src/runtime/paint.ts').Painter,
      noop,
      () => {
        calls++;
        return true;
      },
      noop,
      new LightingPointers(),
    );
    try {
      manager.sync(true, undefined);
      manager.hover(240, 6);
      const miss = calls;
      manager.hover(4, 6);
      return { miss, hit: calls - miss };
    } finally {
      manager.destroy();
    }
  },
};
type Actions = typeof actions;
export type Harness = {
  renderHint: Actions['renderHint'];
  renderTrack: Actions['renderTrack'];
  renderHits: Actions['renderHits'];
  renderParagraph: Actions['renderParagraph'];
  nativeEdges: Actions['nativeEdges'];
  nativeLabels: Actions['nativeLabels'];
  selectionProbes: Actions['selectionProbes'];
  // Written by the actions as their scenes commit.
  hintGestures: string[];
  hintReady?: boolean;
  trackScroll: ScrollHandle;
  hitsReady?: boolean;
  appended?: boolean;
  paragraph?: HostNode;
  paragraphReady?: boolean;
  edgeScroll: ScrollHandle;
  presses?: number;
};
Object.assign(window, actions satisfies Partial<Harness>);
