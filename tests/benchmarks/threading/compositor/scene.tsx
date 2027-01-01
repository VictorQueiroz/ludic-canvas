import { useSyncExternalStore } from 'react';
import { ScrollArea, Text, View, createScrollHandle } from 'ludic-canvas/core';

export const list = { x: 20, y: 60, width: 460, height: 600, row: 44, rows: 300, contentWidth: 459 };
export const field = { width: 300, height: 44, x: 520, y: 60, travelX: 150, travelY: 380 };
export const spring = { type: 'spring', response: 600, dampingFraction: 0.7 } as const;
const contentHeight = list.row * list.rows;
export const scrollLimit = contentHeight - list.height;
/** A field in the list, so that a text field also travels by scrolling. */
export const listFieldRow = 6;

/**
 * A long list, cards that spring, and two text fields. `hosted` puts the list's content in one layer for a
 * compositor to move; otherwise the list is today's ScrollArea.
 */
export function createScene(hosted: boolean) {
  let state = { open: false, count: 0, value: '' };
  const listeners = new Set<() => void>();
  const update = (change: Partial<typeof state>) => {
    state = { ...state, ...change };
    for (const listener of listeners) listener();
  };
  const useScene = <Value,>(read: (from: typeof state) => Value) =>
    useSyncExternalStore(
      (listener) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      () => read(state),
    );
  const handle = createScrollHandle();
  const rows = Array.from({ length: list.rows }, (_, index) => index);
  const cards = Array.from({ length: 24 }, (_, index) => index);

  function Rows() {
    return rows.map((index) => (
      <View
        key={index}
        style={{
          height: list.row,
          flexShrink: 0,
          padding: 12,
          borderWidth: 1,
          borderColor: '#26394e',
          background: index % 2 ? '#101a26' : '#142232',
        }}
      >
        {index === listFieldRow ? (
          <Frame />
        ) : (
          <Text style={{ fontSize: 16, color: '#d5e6f5' }}>{`Row ${index}, a line of ordinary list text`}</Text>
        )}
      </View>
    ));
  }
  /** What the canvas draws of a text field. The marker is what the measurements look for. */
  function Frame() {
    return <View style={{ position: 'absolute', left: 0, top: 0, width: 16, height: 16, background: '#ff00ff' }} />;
  }
  function Card({ index }: { index: number }) {
    const open = useScene((from) => from.open);
    const column = index % 6;
    return (
      <View
        layer
        transition={spring}
        style={{
          position: 'absolute',
          left: 520 + column * 76,
          top: 130 + Math.floor(index / 6) * 76,
          width: 68,
          height: 68,
          borderRadius: 10,
          padding: 8,
          background: '#28405a',
          translateX: open ? 20 : 0,
          translateY: open ? 180 - column * 12 : 0,
          // Today's painter keeps springs on scale for itself, because they can overshoot below zero.
          opacity: open ? 0.8 : 1,
        }}
      >
        <Text style={{ fontSize: 13, color: '#d5e6f5' }}>{`Card ${index}`}</Text>
      </View>
    );
  }
  function Moving() {
    const open = useScene((from) => from.open);
    return (
      <View
        layer
        transition={spring}
        style={{
          position: 'absolute',
          left: field.x,
          top: field.y,
          width: field.width,
          height: field.height,
          borderRadius: 8,
          background: '#1b2c40',
          translateX: open ? field.travelX : 0,
          translateY: open ? field.travelY : 0,
        }}
      >
        <Frame />
      </View>
    );
  }
  function Status() {
    const count = useScene((from) => from.count);
    const length = useScene((from) => from.value.length);
    return <Text style={{ fontSize: 16, color: '#8fb4d6' }}>{`${count} updates, ${length} characters`}</Text>;
  }
  const area = { position: 'absolute', left: list.x, top: list.y, width: list.width, height: list.height } as const;
  function App() {
    return (
      <View
        role="region"
        label="Workspace"
        style={{ width: '100%', height: '100%', padding: 20, background: '#0d141d' }}
      >
        <Status />
        {hosted ? (
          <View role="region" label="Rows" style={{ ...area, overflow: 'hidden' }}>
            {/* A transform of its own keeps rows outside the viewport in the layer. */}
            <View
              layer
              transition={spring}
              style={{ width: list.contentWidth, height: contentHeight, flexShrink: 0, translateY: 0 }}
            >
              <Rows />
            </View>
          </View>
        ) : (
          <ScrollArea id="rows" label="Rows" touchMomentum scrollHandle={handle} style={area}>
            <View style={{ width: list.contentWidth, height: contentHeight, flexShrink: 0 }}>
              <Rows />
            </View>
          </ScrollArea>
        )}
        {cards.map((index) => (
          <Card key={index} index={index} />
        ))}
        <Moving />
      </View>
    );
  }
  return { App, update, read: () => state, handle };
}
