import { spawn } from '../../src/wasm/lanes/browser.ts';
import { exercise } from './scenarios.ts';
const mode = location.search.slice(1);
try {
  const response = await fetch('/lanes.wasm');
  const module = await WebAssembly.compile(await response.arrayBuffer());
  await exercise(module, mode === 'inline' ? undefined : spawn, mode === 'blocked');
  document.body.textContent = 'passed';
} catch (error) {
  document.body.textContent = String(error);
}
document.body.dataset.done = 'true';
