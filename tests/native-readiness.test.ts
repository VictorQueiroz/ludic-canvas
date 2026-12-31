import { readFile } from 'node:fs/promises';
import { expect, it, vi } from 'vitest';
import { run } from './native/wasm.ts';

vi.mock('../examples/portable/App.tsx', () => ({
  App() {
    throw new Error('initial contract render failed');
  },
}));

it('propagates an initial render error instead of hanging in contract readiness', async () => {
  const bytes = await readFile(new URL('../assets/layout.wasm', import.meta.url));
  await expect(run(bytes)).rejects.toThrow('initial contract render failed');
});
