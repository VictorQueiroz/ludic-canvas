import { readFileSync } from 'node:fs';
import { it, expect } from 'vitest';
import { windowProbe } from './support/window-probe.tsx';
import { nth } from './support/narrow.ts';

it('settles a distant reveal, anchor insertion, second command, shrink and empty in the requesting frames', async () => {
  const { trace, batches } = await windowProbe(readFileSync('assets/layout.wasm'));
  expect(trace[1]?.focus).toBe('item 1500');
  expect(trace[1]?.visible).toContain('item 1500');
  expect(trace[2]?.focus).toBe('item 1500');
  expect(trace[2]?.offset).toBe(nth(trace, 1).offset + 20);
  expect(trace[3]?.offset).toBe(400);
  expect(trace[3]?.visible).toContain('item 20');
  expect(trace[4]?.offset).toBe(0);
  expect(trace[5]?.visible).toEqual([]);
  expect(trace.every((step) => step.passes <= 3)).toBe(true);
  expect(batches.length).toBeGreaterThan(5);
});
