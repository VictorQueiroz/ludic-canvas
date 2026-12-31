import { test, expect } from '@playwright/test';
test('visible placements drive clipped wheel, hover, capture and cancellation', async ({ page }) => {
  await page.goto('/tests/browser/');
  const [a, b] = await page.evaluate(async () => {
    const path = '/tests/support/presented-probe.tsx';
    const { presentedProbe } = (await import(path)) as typeof import('../support/presented-probe.tsx');
    const yoga = new Uint8Array(await (await fetch('/assets/layout.wasm')).arrayBuffer());
    return [await presentedProbe(yoga, false), await presentedProbe(yoga, true)] as const;
  });
  expect(b).toEqual(a);
  expect(a.filter((r) => r[0] === 'hover').map((r) => r[1])).toEqual([true, false, true, false]);
  expect(a.at(-1)?.slice(0, 4)).toEqual(['cancel', 44, 3, true]);
  expect(a.filter((r) => r[0] === 'wheel')).toEqual([['wheel', 4, 3, true, 0]]);
  expect(a.filter((r) => r[0] === 'cancel')).toHaveLength(1);
  expect(a.some((r) => r[0] === 'move' && r[4] !== 0)).toBe(true);
});
