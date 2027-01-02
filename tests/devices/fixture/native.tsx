import { createNativeUI } from 'ludic-canvas/native';
import { First, Second, state } from './App.tsx';

// The same two roots in two windows of the macOS host. It prints its state whenever that changes.
const window = { width: 420, height: 440, reducedMotion: true };
const first = createNativeUI({ ...window, title: 'First camp' });
first.render(<First />);
const second = createNativeUI({ ...window, title: 'Second camp' });
let destroyed = false;
// Late enough to put an input method in the middle of a word first.
const breakCamp = () =>
  setTimeout(() => {
    first.destroy();
    destroyed = true;
  }, 6000);
second.render(<Second onBreakCamp={breakCamp} />);

let printed = '';
const print = () => {
  const text = JSON.stringify({ ...state, destroyed });
  if (text !== printed) console.log((printed = text));
  setTimeout(print, 50);
};
print();
