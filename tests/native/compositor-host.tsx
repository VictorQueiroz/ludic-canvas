// Runs inside the macOS host of native/compositor, with its test functions. See tools/native/test-compositor.mjs.
import { useState } from 'react';
import { Button, createScrollHandle, ScrollArea, Text, TextInput, View } from 'ludic-canvas';
import { createNativeUI } from 'ludic-canvas/native';

interface TestHost {
  /** An action of the user at a point: wheel, press, drag or release. False for a wheel that the window does
   * not take. */
  testInput(surface: number, name: string, x: number, y: number, value: number): boolean;
  /** Where the text field shows, in points. */
  testField(surface: number): [x: number, y: number];
}
declare const __ludicNative: TestHost;

const surface = 1;
const handle = createScrollHandle();
let presses = 0;
let turn: (count: number) => void = () => undefined;

function App() {
  const [count, setCount] = useState(0);
  turn = setCount;
  return (
    <View style={{ width: '100%', height: '100%' }}>
      <ScrollArea label="Rows" scrollHandle={handle} style={{ height: 200, width: 300 }}>
        {Array.from({ length: 50 }, (_, row) => (
          <View key={row} style={{ height: 40, flexShrink: 0 }}>
            {row === 3 ? (
              <TextInput id="field" label="Field" value="text" onValueChange={() => undefined} style={{ height: 40 }} />
            ) : (
              <Text>{`Row ${row} of turn ${count}`}</Text>
            )}
          </View>
        ))}
      </ScrollArea>
      <Button label="Press" style={{ height: 40, width: 100 }} onPress={() => presses++}>
        <Text>Press</Text>
      </Button>
    </View>
  );
}

const pause = (time: number) => new Promise((resolve) => setTimeout(() => resolve(undefined), time));
/** Waits for a state that the other threads reach by themselves. The limit is only for a failing host. */
async function until(what: string, done: () => boolean) {
  for (let wait = 0; wait < 300; wait++) {
    if (done()) return;
    await pause(10);
  }
  throw new Error(`Never saw ${what}: field at ${__ludicNative.testField(surface).join(', ')}`);
}
const input = (name: string, x: number, y: number, value = 0) => __ludicNative.testInput(surface, name, x, y, value);
const fieldAt = (y: number) => () => Math.abs(__ludicNative.testField(surface)[1] - y) < 0.01;

const ui = createNativeUI({ title: 'Ludic compositor contract', width: 320, height: 260 });
ui.render(<App />);

async function contract() {
  await until('the first layout', () => handle.getSnapshot().maxOffset === 1800);
  await until('a region for the wheel', () => input('wheel', 50, 50));
  const [, start] = __ludicNative.testField(surface);
  const scrolledTo = async (offset: number) => {
    await until(`an offset of ${offset}`, () => handle.getSnapshot().offset === offset);
    await until(`the field at ${offset}`, fieldAt(start - offset));
  };
  // The window scrolls, and the application hears of it.
  input('wheel', 50, 50, 70);
  await scrolledTo(70);
  // Another picture keeps what the window has scrolled.
  turn(1);
  await pause(200);
  await scrolledTo(70);
  input('wheel', 50, 50, 20);
  await scrolledTo(90);
  // The application scrolls too.
  handle.scrollTo(10);
  await scrolledTo(10);
  input('wheel', 50, 50, -500);
  await scrolledTo(0);
  // The scrollbar that has just appeared can be dragged to the end.
  input('wheel', 50, 50, 1);
  await scrolledTo(1);
  input('press', 293, 5);
  input('drag', 293, 1000);
  input('release', 293, 1000);
  await scrolledTo(1800);
  // Other presses still reach the application.
  input('press', 50, 220);
  input('release', 50, 220);
  await until('a press', () => presses === 1);
}

contract()
  .then(() => console.log('Compositor host contract passed.'))
  .catch((error: unknown) => console.error(`Compositor host contract failed: ${String(error)}`))
  .finally(() => ui.destroy());
