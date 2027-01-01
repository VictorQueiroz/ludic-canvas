import { globSync } from 'node:fs';
import { expect, test } from 'vitest';
import { matrix } from './browser/graphics-matrix.ts';

test('each graphics cell has an executable spec and pixel limit or an unsupported reason', () => {
  const specs = globSync('*.spec.ts', { cwd: new URL('./browser/', import.meta.url) });
  for (const scene of ['text', 'clipping', 'scrolling', 'live resources', 'recovery'] as const) {
    for (const renderer of ['webgl1', 'webgl2', 'webgpu', 'canvas2d'] as const) {
      for (const thread of ['local', 'worker'] as const) {
        const cell = matrix[scene][renderer][thread];
        expect(cell, [scene, renderer, thread].join('/')).toBeDefined();
        if ('unsupported' in cell) expect(cell.unsupported.trim()).not.toBe('');
        else {
          expect(specs).toContain(cell.spec);
          expect(cell.maxChannelDelta).toBe(renderer === 'canvas2d' ? 0 : 3);
        }
      }
    }
  }
});
