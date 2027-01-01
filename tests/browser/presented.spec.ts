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
  const down = (id: string) => ['down', id, 4, 3, true, false, true, false, 0, 0];
  const cancel = (id: string) => ['cancel', ...down(id).slice(1)];
  expect(a.removal).toEqual([down('b'), ['release', 'b'], cancel('b'), ['hover', 'a', true]]);
  expect(a.destroyed).toEqual([down('a'), ['release', 'a'], ['hover', 'c', true]]);
  expect(a.modal).toEqual([
    down('a'),
    ['release', 'a'],
    cancel('a'),
    ['hover', 'a', false],
    ['hover', 'modal', true],
    ['wheel', 'modal', 4, 3, true, false, true, false, 0, 0],
    ['hover', 'a', true],
  ]);
  expect(a.motion).toEqual([
    ['hover', 'a', true],
    down('a'),
    ['move', 'a', 12, 7, false, true, true, false, 1024, 512],
    ['up', 'a', 20, 11, true, true, false, true, 1024, 512],
    ['release', 'a'],
    down('a'),
    ['up', 'a', 4, 3, true, false, true, false, 0, 0],
    ['release', 'a'],
  ]);
  expect(a.overlap).toEqual([
    ['hover', 'a', false],
    ['hover', 'b', true],
    ['wheel', 'b', 4, 3, true, false, true, false, 0, 0],
  ]);
  expect(a.placement.filter((r) => r[0] === 'hover')).toEqual([true, false, true, false].map((v) => ['hover', 'a', v]));
  expect(a.placement.at(-1)?.slice(0, 6)).toEqual(['cancel', 'a', 44, 3, true, false]);
  expect(a.placement.filter((r) => r[0] === 'wheel')).toEqual([['wheel', 'a', 4, 3, true, false, true, false, 0, 0]]);
  expect(a.placement.filter((r) => r[0] === 'cancel')).toHaveLength(1);
  expect(a.placement.some((r) => r[0] === 'move' && r[8] !== 0)).toBe(true);
});
