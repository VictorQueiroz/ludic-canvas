import { createUI } from '../../src/index.ts';
import { App } from './App.tsx';

const canvas = document.querySelector('canvas');
if (!canvas) throw new Error('Missing canvas');
const ui = await createUI({ canvas, reducedMotion: true });
ui.render(<App />);
ui.start();
export type Harness = { portableUI: typeof ui };
Object.assign(window, { portableUI: ui } satisfies Harness);
