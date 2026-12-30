import { expect, test } from 'vitest';
import type { UIRoot } from '../src/core.ts';
import { createMotionHarness } from './support/motion-harness.ts';

test('deviceScale follows host resize before painting and while suspended', ({ onTestFinished }) => {
  const ui = createMotionHarness({ scale: 1.25 });
  onTestFinished(() => ui.destroy());
  const scale = (root: UIRoot): number => root.deviceScale;
  expect(scale(ui.root)).toBe(1.25);
  ui.host.resize(0, 0, 2);
  expect(scale(ui.root)).toBe(2);
  ui.host.resize(240, 120, 1.5);
  expect(scale(ui.root)).toBe(1.5);
  expect(ui.root.frame().dpr).toBe(scale(ui.root));
});
