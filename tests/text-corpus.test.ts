import { it, expect } from 'vitest';
import { atlasProbe } from './support/text-corpus.ts';
import { nth } from './support/narrow.ts';
import { defaultMetrics } from './support/json.ts';
it('maps atlas glyphs to the UTF-16 corpus and scaled selection geometry', () => {
  const results = atlasProbe(defaultMetrics());
  expect(results[1]?.cells).toBe(6);
  expect(results[2]?.copy).toBe('A\0B');
  expect(results[3]?.cells).toBe(3);
  expect(results[4]?.cells).toBe(3);
  expect(results[7]?.lines).toBe(3);
  expect(nth(results, 8).lines).toBeGreaterThan(1);
});
