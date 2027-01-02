// Runs inside each host of native/compositor, with its test functions. See tools/native/test-compositor.mjs and
// tools/native/test-desktop.mjs.
import { useState } from 'react';
import { Button, createScrollHandle, ScrollArea, Text, TextInput, View } from 'ludic-canvas';
import { createNativeUI } from 'ludic-canvas/native';

interface TestHost {
  /** Only a host that shapes text itself has one. */
  textVersion?: number;
  /** An action of the user at a point: wheel, press, drag, release, activate through
   * accessibility, or `type` with the character `value`. False
   * for a wheel that the window does not take. With a delay in milliseconds, this thread does not wait. */
  testInput(surface: number, name: string, x: number, y: number, value: number, delay: number): boolean;
  /** Where the text field shows, in points, and what it holds. Some hosts count the pictures that the window has shown. */
  testField(surface: number): { x: number; y: number; text: string; pictures?: number };
  /** What the menu does. */
  testQuit(): void;
}
declare const __ludicNative: TestHost;

const surface = 1;
const handle = createScrollHandle();
let presses = 0;
let turn: (count: number) => void = () => undefined;
let text = '';

function App() {
  const [count, setCount] = useState(0);
  const [value, setValue] = useState('');
  turn = setCount;
  text = value;
  // Everything but a digit.
  const change = (next: string) => {
    if (!/[0-9]/.test(next)) setValue(next);
  };
  return (
    <View style={{ width: '100%', height: '100%' }}>
      <ScrollArea label="Rows" scrollHandle={handle} style={{ height: 200, width: 300 }}>
        {Array.from({ length: 50 }, (_, row) => (
          <View key={row} style={{ height: 40, flexShrink: 0 }}>
            {row === 3 ? (
              <TextInput id="field" label="Field" value={value} onValueChange={change} style={{ height: 40 }} />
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
  throw new Error(`Never saw ${what}: field is ${JSON.stringify(field())}`);
}
const input = (name: string, x: number, y: number, value = 0, delay = 0) =>
  __ludicNative.testInput(surface, name, x, y, value, delay);
const type = (letters: string, delay = 0) => {
  for (const letter of letters) input('type', 0, 0, letter.charCodeAt(0), delay);
};
const field = () => __ludicNative.testField(surface);
const fieldAt = (y: number) => () => Math.abs(field().y - y) < 0.01;
function check(passed: boolean, what: string) {
  if (!passed) throw new Error(`Expected that ${what}: field is ${JSON.stringify(field())}`);
}
/** Keeps this thread from doing anything else. */
function busy(time: number) {
  const end = performance.now() + time;
  while (performance.now() < end);
}

const ui = createNativeUI({ title: 'Ludic compositor contract', width: 320, height: 260 });
ui.render(<App />);

async function contract() {
  await until('the first layout', () => handle.getSnapshot().maxOffset === 1800);
  await until('a region for the wheel', () => input('wheel', 50, 50));
  const start = field().y;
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
  handle.scrollTo(0);
  await scrolledTo(0);
  // Typing is in the field at once, and the application can refuse it.
  ui.focus('field');
  type('ab');
  check(field().text === 'ab', 'a field shows what is typed');
  await until('the text', () => text === 'ab');
  type('7');
  await until('a refused letter to go', () => field().text === 'ab');
  check(text === 'ab', 'the application keeps its value');
  // While the application is busy, the window scrolls and the field takes text.
  input('wheel', 50, 50, 30, 50);
  type('cd', 100);
  input('activate', 0, 0, 0, 150);
  busy(400);
  check(fieldAt(start - 30)(), 'the window scrolls while the application is busy');
  check(field().text === 'abcd', 'a field takes text while the application is busy');
  check(text === 'ab' && handle.getSnapshot().offset === 0, 'the application has seen none of it');
  // An answer to the first letter does not take back the second.
  type('ef');
  turn(2);
  for (let wait = 0; wait < 20; wait++) {
    check(field().text === 'abcdef', 'an old value does not replace new text');
    await pause(10);
  }
  await until('a press through accessibility', () => presses === 2);
  await until('all of the text', () => text === 'abcdef');
  await scrolledTo(30);
  const before = field().pictures;
  if (before !== undefined) {
    // Something changes all the time, and comes back to where it was. A window that does not hear from its display
    // shows four pictures in a second.
    for (let time = 10; time <= 800; time += 10) input('wheel', 50, 50, time <= 400 ? 1 : -1, time);
    busy(1000);
    const shown = (field().pictures ?? 0) - before;
    console.log(`Pictures in 0.8 s of scrolling: ${shown}`);
    check(shown >= 12, `the window follows its display, and not that it shows ${shown} pictures`);
    await scrolledTo(30);
  }
  if (__ludicNative.textVersion) await nativeText();
}

/** A frame with text that the host has shaped. The window only scrolls what it shows. */
async function nativeText() {
  const rows = createScrollHandle();
  const native = createNativeUI({ title: 'Native text', width: 200, height: 120, nativeText: true });
  native.render(
    <ScrollArea label="Text" scrollHandle={rows} style={{ height: 100, width: 200 }}>
      {Array.from({ length: 20 }, (_, row) => (
        <Text key={row} style={{ fontFamily: 'Helvetica', height: 20, flexShrink: 0 }}>{`Ünïcödé 🙂 ${row}`}</Text>
      ))}
    </ScrollArea>,
  );
  await until('a picture with native text', () => __ludicNative.testInput(surface + 1, 'wheel', 50, 50, 40, 0));
  await until('native text to scroll', () => rows.getSnapshot().offset === 40);
  native.destroy();
}

contract()
  .then(() => console.log('Compositor host contract passed.'))
  .catch((error: unknown) => console.error(`Compositor host contract failed: ${String(error)}`))
  // As a user does it, with the window still open.
  .finally(() => __ludicNative.testQuit());
