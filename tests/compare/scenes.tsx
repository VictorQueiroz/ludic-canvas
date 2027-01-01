import { useLayoutEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { ScrollArea, Text, View, type ScrollHandle } from 'ludic-canvas';
import type { Scene } from './names.ts';

/** Each scene is written once for the DOM and once for the canvas, with the same boxes, text and updates. */
export const cards = 96;
export const rows = 400;

const signal = (i: number, step: number) => (i * 73 + step * 17) % 1000;
const level = (i: number, step: number) => ((i * 37 + step) % 100) / 100;

/** Hands the scene's own setState to the driver, so both sides update the way an application would. */
function useStep(connect: (set: (step: number) => void) => void) {
  const [step, setStep] = useState(0);
  useLayoutEffect(() => connect(setStep), [connect]);
  return step;
}
type Connect = { connect: (set: (step: number) => void) => void };

function CanvasCards({ connect }: Connect) {
  const step = useStep(connect);
  return (
    <View style={{ flex: 1, padding: 16, gap: 8, background: '#111c29' }}>
      <Text style={{ fontSize: 26 }}>Survey station</Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {Array.from({ length: cards }, (_, i) => (
          <View
            key={i}
            label={`Sector ${i + 1}`}
            onPress={() => {}}
            style={{ width: 88, padding: 6, gap: 4, background: '#203347', borderRadius: 4 }}
          >
            <Text style={{ fontSize: 14 }}>{`Sector ${i + 1}`}</Text>
            <Text style={{ fontSize: 16 }}>{`Signal ${signal(i, step)}`}</Text>
            <View fill={level(i, step)} fillColor="#a6d8c7" style={{ height: 3, background: '#344c60' }} />
          </View>
        ))}
      </View>
    </View>
  );
}

function CanvasRows({ handle }: { handle: ScrollHandle }) {
  return (
    <ScrollArea scrollHandle={handle} label="Supplies" style={{ flex: 1, padding: 12, gap: 4, background: '#111c29' }}>
      {Array.from({ length: rows }, (_, i) => (
        <View
          key={i}
          label={`Item ${i + 1}`}
          onPress={() => {}}
          style={{
            height: 36,
            flexShrink: 0,
            flexDirection: 'row',
            gap: 12,
            alignItems: 'center',
            paddingX: 8,
            background: '#203347',
          }}
        >
          <Text style={{ fontSize: 16, width: 80 }}>{`#${i + 1}`}</Text>
          <Text style={{ fontSize: 16, flex: 1 }}>{`Supplies ${(i * 73) % 1000}`}</Text>
        </View>
      ))}
    </ScrollArea>
  );
}

const reset: CSSProperties = { border: 0, margin: 0, font: 'inherit', color: 'inherit', textAlign: 'left' };
const page: CSSProperties = {
  boxSizing: 'border-box',
  height: '100%',
  background: '#111c29',
  color: '#fff',
  fontFamily: "'Barlow Condensed'",
  lineHeight: 1.2,
};

function DomCards({ connect }: Connect) {
  const step = useStep(connect);
  return (
    <div style={{ ...page, padding: 16, display: 'flex', flexDirection: 'column', gap: 8, overflow: 'hidden' }}>
      <div style={{ fontSize: 26 }}>Survey station</div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
        {Array.from({ length: cards }, (_, i) => (
          <button
            key={i}
            style={{
              ...reset,
              boxSizing: 'border-box',
              width: 88,
              padding: 6,
              display: 'flex',
              flexDirection: 'column',
              gap: 4,
              background: '#203347',
              borderRadius: 4,
            }}
          >
            <span style={{ fontSize: 14 }}>{`Sector ${i + 1}`}</span>
            <span style={{ fontSize: 16 }}>{`Signal ${signal(i, step)}`}</span>
            <span style={{ height: 3, alignSelf: 'stretch', background: '#344c60' }}>
              <span style={{ display: 'block', height: 3, width: `${level(i, step) * 100}%`, background: '#a6d8c7' }} />
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}

function DomRows() {
  return (
    <div
      id="scroller"
      style={{ ...page, padding: 12, display: 'flex', flexDirection: 'column', gap: 4, overflowY: 'auto' }}
    >
      {Array.from({ length: rows }, (_, i) => (
        <button
          key={i}
          style={{
            ...reset,
            height: 36,
            flexShrink: 0,
            display: 'flex',
            gap: 12,
            alignItems: 'center',
            padding: '0 8px',
            background: '#203347',
          }}
        >
          <span style={{ fontSize: 16, width: 80 }}>{`#${i + 1}`}</span>
          <span style={{ fontSize: 16, flex: 1 }}>{`Supplies ${(i * 73) % 1000}`}</span>
        </button>
      ))}
    </div>
  );
}

const lists = (scene: Scene) => scene === 'scroll' || scene === 'mount';
export const canvasScene = (scene: Scene, connect: Connect['connect'], handle: ScrollHandle): ReactNode =>
  lists(scene) ? <CanvasRows handle={handle} /> : <CanvasCards connect={connect} />;
export const domScene = (scene: Scene, connect: Connect['connect']): ReactNode =>
  lists(scene) ? <DomRows /> : <DomCards connect={connect} />;
